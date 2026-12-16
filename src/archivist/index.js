import events from 'events';
import { createRequire } from 'module';

import async from 'async';

import { InaccessibleContentError } from './errors.js';
import extract, { ExtractDocumentError } from './extract/index.js';
import fetch, { launchHeadlessBrowser, stopHeadlessBrowser, FetchDocumentError } from './fetcher/index.js';
import Recorder from './recorder/index.js';
import Snapshot from './recorder/snapshot.js';
import Version from './recorder/version.js';
import * as services from './services/index.js';
import Service from './services/service.js';
import TrackingResults, { MissingCollectionIdError, RUN_ID_TRAILER_KEY } from './tracking-results/index.js';

const require = createRequire(import.meta.url);
const { version: PACKAGE_VERSION } = require('../../package.json');

// The parallel handling feature is currently set to a parallelism of 1 on terms tracking
// because when it's higher there are two issues:
// - too many requests on the same endpoint yield 403
// - sometimes when creating a commit no SHA are returned for unknown reasons
const MAX_PARALLEL_TRACKING = 1;
const MAX_PARALLEL_TECHNICAL_UPGRADES = 10;

export const EVENTS = [
  'snapshotRecorded',
  'firstSnapshotRecorded',
  'snapshotNotChanged',
  'versionRecorded',
  'firstVersionRecorded',
  'versionNotChanged',
  'trackingStarted',
  'trackingCompleted',
  'inaccessibleContent',
  'info',
  'warn',
  'error',
  'pluginError',
];

export default class Archivist extends events.EventEmitter {
  get servicesIds() {
    return Object.keys(this.services).sort((a, b) => a.localeCompare(b)); // Sort service IDs by lowercase name to have more intuitive logs;
  }

  constructor({ recorderConfig, fetcherConfig, trackingResultsConfig }) {
    super();
    this.fetcherConfig = fetcherConfig;
    this.recorder = new Recorder(recorderConfig);
    this.fetch = params => fetch({ ...params, config: fetcherConfig });
    this.extract = extract;
    this.trackingResultsConfig = trackingResultsConfig; // Stored for use in initialize, where the tracking-results module is created asynchronously
  }

  async initialize() {
    this.emit('info', 'Initializing engine…');
    if (this.services) {
      return;
    }

    await this.recorder.initialize();

    if (this.trackingResultsConfig) {
      try {
        this.trackingResults = await TrackingResults.create(this.trackingResultsConfig);
      } catch (error) {
        if (!(error instanceof MissingCollectionIdError)) {
          throw error;
        }

        this.emit('warn', { message: `${error.message} Tracking-results is disabled.` }); // An auxiliary audit trail must not prevent tracking itself
      }

      if (this.trackingResults) {
        this.trackingResults.on('warn', (...args) => this.emit('warn', ...args)); // Relay the module's warnings onto the engine's public event surface
        await this.trackingResults.initialize();
      }
    }

    this.initQueue();
    this.declarationsCommit = await this.trackingResults?.getDeclarationsCommit(); // Captured right before loading the declarations, so that it identifies the declarations applied by every run of this process, even if their repository is updated in the meantime
    this.services = await services.load();

    this.on('error', () => this.shutdownOnFatalError());

    this.emit('info', 'Initialization completed');

    return this;
  }

  initQueue() {
    this.trackingQueue = async.queue(async item => {
      try {
        await this.trackTermsChanges(item);
      } catch (error) {
        await this.handleTrackingError(error, item); // Handled inside the worker so drain() also waits for the failure handling, including the tracking-results write; async.queue's error callback is fire-and-forget and would let completeRun race the recording
      }
    }, MAX_PARALLEL_TRACKING);
  }

  fatalShutdownPromise = null;

  shutdownOnFatalError() {
    this.fatalShutdownPromise ||= (async () => { // Memoised so a second fatal error while the sequence is in flight awaits the same promise, instead of running a concurrent cleanup that would race the finalize pushes and process.exit
      console.log('Abort and clean up operations before exiting…');

      const forceExitTimeout = setTimeout(() => {
        console.log('Cleaning timed out, force process to exit');
        process.exit(2);
      }, 60 * 1000);

      this.trackingQueue.kill();
      await stopHeadlessBrowser().then(() => console.log('Headless browser stopped'));
      await this.recorder.finalize().then(() => console.log('Recorder finalized'));

      if (this.trackingResults) {
        await this.trackingResults.finalize().then(() => console.log('Tracking-results finalized'));
      }

      clearTimeout(forceExitTimeout); // The guard is only needed while the cleanup above may hang; leaving it armed would fire a stray forced exit when process.exit is stubbed in tests

      process.exit(1);
    })();

    return this.fatalShutdownPromise;
  }

  async handleTrackingError(error, { terms, isRetry, technicalUpgradeOnly }) {
    if (!(error instanceof InaccessibleContentError)) {
      try {
        await this.trackingResults?.recordFailure(terms, [error]); // Recorded before emitting the fatal error: the shutdown sequence finalizes the repositories and nothing may write to them once it started
      } catch (recordError) {
        this.emit('warn', { message: `Could not record the tracking outcome before shutdown: ${recordError.message}`, serviceId: terms.service.id, termsType: terms.type });
      }

      this.emit('error', {
        message: error.stack,
        serviceId: terms.service.id,
        termsType: terms.type,
      });

      return;
    }

    const isErrorLikelyTransient = error.errors.some(err => err instanceof FetchDocumentError && err.mayBeTransient);

    if (isErrorLikelyTransient && !isRetry) {
      this.emit('warn', {
        message: `The documents cannot be accessed due to the following likely transient errors:\n- ${error.errors.map(err => err.message).join('\n- ')}\nA new attempt will be made once the current tracking is complete`,
        serviceId: terms.service.id,
        termsType: terms.type,
      });

      this.trackingQueue.push({ terms, isRetry: true, technicalUpgradeOnly, transientErrors: error.errors }); // Propagate the transient errors across the retry boundary so a successful retry can persist them on the tracking-result

      return;
    }

    this.emit('inaccessibleContent', error, terms);

    try {
      await this.trackingResults?.recordFailure(terms, error.errors);
    } catch (recordError) {
      this.emit('error', { message: recordError.stack, serviceId: terms.service.id, termsType: terms.type });
    }
  }

  attach(listener) {
    EVENTS.forEach(event => {
      const handlerName = `on${event[0].toUpperCase()}${event.substring(1)}`;

      if (listener[handlerName]) {
        this.on(event, async (...params) => {
          try {
            await listener[handlerName](...params); // Prefer try...catch over .catch() for handling errors to account for both synchronous and asynchronous functions, as .catch() cannot be applied to synchronous functions
          } catch (error) {
            this.emit('pluginError', error, listener.constructor.name);
          }
        });
      }
    });
  }

  async track({ services: servicesIds = this.servicesIds, types: termsTypes = [] } = {}) {
    await this.processTerms({
      servicesIds,
      termsTypes,
      technicalUpgradeOnly: false,
      concurrency: MAX_PARALLEL_TRACKING,
    });
  }

  async applyTechnicalUpgrades({ services: servicesIds = this.servicesIds, types: termsTypes = [] } = {}) {
    await this.processTerms({
      servicesIds,
      termsTypes,
      technicalUpgradeOnly: true,
      concurrency: MAX_PARALLEL_TECHNICAL_UPGRADES,
    });
  }

  async processTerms({ servicesIds, termsTypes, technicalUpgradeOnly, concurrency }) {
    const numberOfTerms = Service.getNumberOfTerms(this.services, servicesIds, termsTypes);

    this.emit('trackingStarted', servicesIds.length, numberOfTerms, technicalUpgradeOnly);

    await Promise.all([ launchHeadlessBrowser(this.fetcherConfig.language), this.recorder.initialize() ]);

    if (!technicalUpgradeOnly) { // Technical upgrades intentionally skip the tracking-results lifecycle: they reprocess existing snapshots and do not represent a substantive tracking attempt. As no run is started for them, the recordings below have no effect
      await this.trackingResults?.startRun({ services: this.services, declarationsCommit: this.declarationsCommit, selectedServicesIds: servicesIds, selectedTermsTypes: termsTypes });
    }

    this.trackingQueue.concurrency = concurrency;

    servicesIds.forEach(serviceId => {
      this.services[serviceId].getTermsTypes().forEach(termsType => {
        if (termsTypes.length && !termsTypes.includes(termsType)) {
          return;
        }

        this.trackingQueue.push({ terms: this.services[serviceId].getTerms({ type: termsType }), technicalUpgradeOnly });
      });
    });

    if (this.trackingQueue.length()) {
      await this.trackingQueue.drain();
    }

    if (this.trackingResults?.hasRunInProgress) {
      try {
        await this.trackingResults.completeRun();
      } catch (error) {
        this.emit('error', { message: `Failed to complete tracking-results run: ${error.stack}` }); // Fatal: the idempotent shutdown stops the browser, finalizes and pushes both recorders, then exits

        return this.fatalShutdownPromise; // Prevent the finalizations below from racing the shutdown sequence, and keep the tracking pending until the process exits so that the scheduler does not start a new run in the meantime; run.json stays in_progress and the next boot closes the run additively, as after a crash
      }
    }

    await Promise.all([ stopHeadlessBrowser(), this.recorder.finalize(), this.trackingResults?.finalize() ]);

    this.emit('trackingCompleted', servicesIds.length, numberOfTerms, technicalUpgradeOnly);
  }

  async trackTermsChanges({ terms, technicalUpgradeOnly = false, transientErrors }) {
    let previousVersion;

    if (technicalUpgradeOnly) {
      previousVersion = await this.recorder.versionsRepository.findLatest(terms.service.id, terms.type);

      if (previousVersion && terms.hasMultipleSourceDocuments) {
        await this.fetchAndRecordNewSourceDocuments(terms);
      }
    } else {
      await this.fetchAndRecordSnapshots(terms);
    }

    const contents = await this.extractContentsFromSnapshots(terms);

    if (contents.filter(Boolean).length !== terms.sourceDocuments.length) { // If there is not content for all source documents, it is not possible to generate a fully valid version
      return;
    }

    const content = contents.join(Version.SOURCE_DOCUMENTS_SEPARATOR);
    const baseline = previousVersion && await this.reExtractPreviousVersion(terms, contents, previousVersion);

    if (baseline && baseline.content !== content && baseline.content !== previousVersion.content) {
      await this.recordVersion(baseline.terms, baseline.content, true);
    }

    await this.recordVersion(terms, content, baseline?.content === content);

    try {
      await this.trackingResults?.recordSuccess(terms, { transientErrors });
    } catch (error) {
      this.emit('error', { message: `Could not record the tracking-results outcome: ${error.stack}`, serviceId: terms.service.id, termsType: terms.type }); // Emitted here rather than thrown to the tracking error handling, which would record as failed a terms that was successfully tracked, in contradiction with its snapshots and version
    }
  }

  async reExtractPreviousVersion(terms, contents, previousVersion) {
    // A failed run can save snapshots without saving a version. Compare both sets under today's rules.
    if (!previousVersion.snapshotIds?.length) {
      return null; // A version without snapshot references cannot establish that this is only a technical upgrade
    }

    const currentIds = new Set(terms.sourceDocuments.map(document => document.snapshotId));
    const replacedIds = previousVersion.snapshotIds.filter(id => !currentIds.has(id));

    if (!replacedIds.length) {
      return { terms, content: contents.join(Version.SOURCE_DOCUMENTS_SEPARATOR) };
    }

    const previousContents = [...contents];
    const previousDocuments = [...terms.sourceDocuments];

    for (const id of replacedIds) {
      const snapshot = await this.recorder.snapshotsRepository.findById(id);

      if (!snapshot || snapshot.serviceId !== terms.service.id || snapshot.termsType !== terms.type) {
        return null; // Never rebuild a version with a snapshot belonging to other terms
      }

      // Match by source identity, since declaration order and membership can change.
      const index = terms.sourceDocuments.findIndex(document => (terms.hasMultipleSourceDocuments ? document.id === snapshot.documentId : !snapshot.documentId));

      if (index === -1) { // This source was removed from the declaration
        continue;
      }

      const document = { ...terms.sourceDocuments[index], snapshotId: snapshot.id };

      try {
        previousContents[index] = await this.extract({ ...document, content: snapshot.content, mimeType: snapshot.mimeType });
      } catch (error) {
        if (error instanceof ExtractDocumentError) {
          return null; // A new selector may only work on the new snapshot
        }

        throw error;
      }

      previousDocuments[index] = document;
    }

    // An added source belongs to the new declaration and cannot be backdated to the previous version.
    const addedSource = previousDocuments.some(document => !previousVersion.snapshotIds.includes(document.snapshotId));
    const fetchDate = addedSource ? terms.fetchDate : previousVersion.fetchDate;

    return {
      terms: { ...terms, sourceDocuments: previousDocuments, fetchDate },
      content: previousContents.join(Version.SOURCE_DOCUMENTS_SEPARATOR),
    };
  }

  async fetchAndRecordSnapshots(terms) {
    terms.fetchDate = new Date();
    const fetchDocumentErrors = [];

    for (const sourceDocument of terms.sourceDocuments) {
      const error = await this.fetchSourceDocument(sourceDocument);

      if (error) {
        fetchDocumentErrors.push(error);
      } else {
        await this.recordSnapshot(terms, sourceDocument);
        sourceDocument.clearContent(); // Reduce memory usage by clearing no longer needed large content strings
      }
    }

    if (fetchDocumentErrors.length) {
      throw new InaccessibleContentError(fetchDocumentErrors);
    }
  }

  async fetchAndRecordNewSourceDocuments(terms) {
    const missingSourceDocuments = [];

    for (const sourceDocument of terms.sourceDocuments) {
      const snapshot = await this.recorder.getLatestSnapshot(terms, sourceDocument.id);

      if (!snapshot) {
        missingSourceDocuments.push(sourceDocument);
      }
    }

    if (!missingSourceDocuments.length) {
      return;
    }

    terms.fetchDate = new Date();
    const fetchDocumentErrors = [];

    for (const sourceDocument of missingSourceDocuments) {
      const error = await this.fetchSourceDocument(sourceDocument);

      if (error) {
        fetchDocumentErrors.push(error);
      } else {
        await this.recordSnapshot(terms, sourceDocument);
        sourceDocument.clearContent(); // Reduce memory usage by clearing no longer needed large content strings
      }
    }

    if (fetchDocumentErrors.length) {
      throw new InaccessibleContentError(fetchDocumentErrors);
    }
  }

  async fetchSourceDocument(sourceDocument) {
    const { location: url, executeClientScripts, cssSelectors } = sourceDocument;

    sourceDocument.resetObservations(); // A failed fetch must be recorded with the observations of this attempt, not with the previous run's values

    try {
      const { mimeType, content, fetcher } = await this.fetch({ url, executeClientScripts, cssSelectors });

      sourceDocument.content = content;
      sourceDocument.mimeType = mimeType;
      sourceDocument.fetcher = fetcher;
    } catch (error) {
      if (!(error instanceof FetchDocumentError)) {
        throw error;
      }

      return error;
    }
  }

  async extractContentsFromSnapshots(terms) {
    // Each callback returns { content } or { error } instead of pushing into a shared array: Promise.all preserves input order while side-effect pushes from concurrent callbacks would order errors by completion time, making event.reasons non-deterministic and triggering spurious "Update failure reasons" tracking-results commits
    const results = await Promise.all(terms.sourceDocuments.map(async sourceDocument => {
      const snapshot = await this.recorder.getLatestSnapshot(terms, sourceDocument.id);

      try {
        if (!snapshot) { // This can happen if one of the source documents for a terms has not yet been fetched
          return {};
        }

        sourceDocument.content = snapshot.content;
        sourceDocument.mimeType = snapshot.mimeType;
        sourceDocument.snapshotId = snapshot.id;

        if (!sourceDocument.content) {
          throw new ExtractDocumentError(`Empty content for source document ${sourceDocument.location} in snapshot ${snapshot.id}`);
        }

        const content = await this.extract(sourceDocument);

        sourceDocument.clearContent(); // Reduce memory usage by clearing no longer needed large content strings

        return { content, fetchDate: snapshot.fetchDate };
      } catch (error) {
        if (!(error instanceof ExtractDocumentError)) {
          throw error;
        }

        return { error };
      }
    }));

    const extractDocumentErrors = results.map(({ error }) => error).filter(Boolean);

    if (extractDocumentErrors.length) {
      throw new InaccessibleContentError(extractDocumentErrors);
    }

    // An unchanged source may finish loading last. It must not backdate a recovered change.
    const dates = results.map(result => result.fetchDate).filter(Boolean);

    if (dates.length) {
      terms.fetchDate = new Date(Math.max(...dates));
    }

    return results.map(({ content }) => content);
  }

  get runIdMetadata() { // Ties snapshots and versions to the tracking-results run that records them; empty outside an active run (module disabled, failed run start, technical upgrades) so the trailer is simply absent
    const runId = this.trackingResults?.currentRunId;

    return runId ? { [RUN_ID_TRAILER_KEY]: runId } : {};
  }

  async recordVersion(terms, content, isTechnicalUpgrade) {
    const record = new Version({
      content,
      snapshotIds: terms.sourceDocuments.map(sourceDocuments => sourceDocuments.snapshotId),
      serviceId: terms.service.id,
      termsType: terms.type,
      fetchDate: terms.fetchDate,
      isTechnicalUpgrade,
      metadata: { 'x-engine-version': PACKAGE_VERSION, ...this.runIdMetadata },
    });

    await this.recorder.record(record);

    if (!record.id) {
      this.emit('versionNotChanged', record);

      return record;
    }

    this.emit(record.isFirstRecord ? 'firstVersionRecorded' : 'versionRecorded', record);

    return record;
  }

  async recordSnapshot(terms, sourceDocument) {
    const record = new Snapshot({
      serviceId: terms.service.id,
      termsType: terms.type,
      documentId: terms.hasMultipleSourceDocuments && sourceDocument.id,
      fetchDate: terms.fetchDate,
      content: sourceDocument.content,
      mimeType: sourceDocument.mimeType,
      metadata: {
        'x-engine-version': PACKAGE_VERSION,
        'x-fetcher': sourceDocument.fetcher,
        'x-source-document-location': sourceDocument.location,
        ...this.runIdMetadata,
      },
    });

    await this.recorder.record(record);

    if (!record.id) {
      this.emit('snapshotNotChanged', record);

      return record;
    }

    sourceDocument.snapshotId = record.id;

    this.emit(record.isFirstRecord ? 'firstSnapshotRecorded' : 'snapshotRecorded', record);

    return record;
  }
}
