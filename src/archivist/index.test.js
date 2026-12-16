import fsApi from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { expect, use } from 'chai';
import config from 'config';
import nock from 'nock';
import sinon from 'sinon';
import sinonChai from 'sinon-chai';

import Git from '../git/index.js';

import { InaccessibleContentError } from './errors.js';
import { ExtractDocumentError } from './extract/index.js';
import { FetchDocumentError } from './fetcher/index.js';
import SourceDocument from './services/sourceDocument.js';
import TrackingResults, { MissingCollectionIdError, RUN_ID_TRAILER_KEY } from './tracking-results/index.js';

import Archivist, { EVENTS } from './index.js';

const fs = fsApi.promises;

use(sinonChai);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROOT_PATH = path.resolve(__dirname, '../../');
const SNAPSHOTS_PATH = path.resolve(ROOT_PATH, config.get('@opentermsarchive/engine.recorder.snapshots.storage.git.path'));
const VERSIONS_PATH = path.resolve(ROOT_PATH, config.get('@opentermsarchive/engine.recorder.versions.storage.git.path'));

const MIME_TYPE = 'text/html';
const FETCH_DATE = new Date('2000-01-02T12:00:00.000Z');
let gitVersion;
let app;

function resetGitRepositories() {
  return Promise.all([ app.recorder.snapshotsRepository.removeAll(), app.recorder.versionsRepository.removeAll() ]);
}

describe('Archivist', function () {
  this.timeout(30000);

  const SERVICE_A_ID = 'service·A';
  const SERVICE_A_TYPE = 'Terms of Service';
  const SERVICE_A_EXPECTED_SNAPSHOT_FILE_PATH = `${SNAPSHOTS_PATH}/${SERVICE_A_ID}/${SERVICE_A_TYPE}.html`;
  const SERVICE_A_EXPECTED_VERSION_FILE_PATH = `${VERSIONS_PATH}/${SERVICE_A_ID}/${SERVICE_A_TYPE}.md`;
  let serviceASnapshotExpectedContent;
  let serviceAVersionExpectedContent;

  const SERVICE_B_ID = 'Service B!';
  const SERVICE_B_TYPE = 'Privacy Policy';
  const SERVICE_B_EXPECTED_SNAPSHOT_FILE_PATH = `${SNAPSHOTS_PATH}/${SERVICE_B_ID}/${SERVICE_B_TYPE}.pdf`;
  const SERVICE_B_EXPECTED_VERSION_FILE_PATH = `${VERSIONS_PATH}/${SERVICE_B_ID}/${SERVICE_B_TYPE}.md`;
  let serviceBSnapshotExpectedContent;
  let serviceBVersionExpectedContent;

  const services = [ 'service·A', 'Service B!' ];

  function setupNockForServices({ serviceA = true, serviceB = true } = {}) {
    nock.cleanAll();
    if (serviceA) {
      nock('https://www.servicea.example')
        .get('/tos')
        .reply(200, serviceASnapshotExpectedContent, { 'Content-Type': 'text/html' });
    }
    if (serviceB) {
      nock('https://www.serviceb.example')
        .get('/privacy')
        .reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'application/pdf' });
    }
  }

  async function createAndInitializeArchivist() {
    const archivist = new Archivist({
      recorderConfig: config.get('@opentermsarchive/engine.recorder'),
      fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
    });

    await archivist.initialize();

    return archivist;
  }

  before(async () => {
    gitVersion = new Git({
      path: VERSIONS_PATH,
      author: {
        name: config.get('@opentermsarchive/engine.recorder.versions.storage.git.author.name'),
        email: config.get('@opentermsarchive/engine.recorder.versions.storage.git.author.email'),
      },
    });
    await gitVersion.initialize();

    serviceASnapshotExpectedContent = await fs.readFile(path.resolve(ROOT_PATH, 'test/fixtures/service·A_terms_snapshot.html'), { encoding: 'utf8' });
    serviceAVersionExpectedContent = await fs.readFile(path.resolve(ROOT_PATH, 'test/fixtures/service·A_terms.md'), { encoding: 'utf8' });
    serviceBSnapshotExpectedContent = await fs.readFile(path.resolve(ROOT_PATH, 'test/fixtures/terms.pdf'));
    serviceBVersionExpectedContent = await fs.readFile(path.resolve(ROOT_PATH, 'test/fixtures/termsFromPDF.md'), { encoding: 'utf8' });
  });

  describe('#track', () => {
    before(async () => {
      setupNockForServices();
      app = await createAndInitializeArchivist();
    });

    context('when everything works fine', () => {
      before(() => app.track({ services }));

      after(resetGitRepositories);

      it('records snapshot for service A', async () => {
        const resultingSnapshotTerms = await fs.readFile(path.resolve(__dirname, SERVICE_A_EXPECTED_SNAPSHOT_FILE_PATH), { encoding: 'utf8' });

        expect(resultingSnapshotTerms).to.equal(serviceASnapshotExpectedContent);
      });

      it('records version for service A', async () => {
        const resultingTerms = await fs.readFile(path.resolve(__dirname, SERVICE_A_EXPECTED_VERSION_FILE_PATH), { encoding: 'utf8' });

        expect(resultingTerms).to.equal(serviceAVersionExpectedContent);
      });

      it('records snapshot for service B', async () => {
        const resultingSnapshotTerms = await fs.readFile(path.resolve(__dirname, SERVICE_B_EXPECTED_SNAPSHOT_FILE_PATH));

        expect(resultingSnapshotTerms.equals(serviceBSnapshotExpectedContent)).to.be.true;
      });

      it('records version for service B', async () => {
        const resultingTerms = await fs.readFile(path.resolve(__dirname, SERVICE_B_EXPECTED_VERSION_FILE_PATH), { encoding: 'utf8' });

        expect(resultingTerms).to.equal(serviceBVersionExpectedContent);
      });
    });

    context('when there is an operational error with service A', () => {
      before(async () => {
        // as there is no more HTTP request mocks for service A, it should throw an `ENOTFOUND` error which is considered as an expected error in our workflow
        setupNockForServices({ serviceA: false, serviceB: true });
        await app.track({ services });
      });

      after(resetGitRepositories);

      it('records no snapshot for service A', () => {
        expect(fsApi.existsSync(path.resolve(__dirname, SERVICE_A_EXPECTED_SNAPSHOT_FILE_PATH))).to.be.false;
      });

      it('records no version for service A', () => {
        expect(fsApi.existsSync(path.resolve(__dirname, SERVICE_A_EXPECTED_VERSION_FILE_PATH))).to.be.false;
      });

      it('still records snapshot for service B', async () => {
        const resultingSnapshotTerms = await fs.readFile(path.resolve(__dirname, SERVICE_B_EXPECTED_SNAPSHOT_FILE_PATH));

        expect(resultingSnapshotTerms.equals(serviceBSnapshotExpectedContent)).to.be.true;
      });

      it('still records version for service B', async () => {
        const resultingTerms = await fs.readFile(path.resolve(__dirname, SERVICE_B_EXPECTED_VERSION_FILE_PATH), { encoding: 'utf8' });

        expect(resultingTerms).to.equal(serviceBVersionExpectedContent);
      });
    });

    context('with tracking-results enabled', () => { // Relies on the test declarations being versioned, which holds as they live inside the engine repository
      let archivist;
      let repository;
      let run;
      let subjects;

      async function trackAndReadResults() {
        await archivist.track({ services });

        run = await repository.findLatestRun();
        subjects = (await repository.git.listCommits()).map(commit => commit.message);
      }

      before(async () => {
        setupNockForServices();
        archivist = new Archivist({
          recorderConfig: config.get('@opentermsarchive/engine.recorder'),
          fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
          trackingResultsConfig: config.get('@opentermsarchive/engine.tracking-results'),
        });
        await archivist.initialize();
        ({ repository } = archivist.trackingResults.recorder);

        await trackAndReadResults();
      });

      after(() => Promise.all([
        repository.removeAll(),
        archivist.recorder.snapshotsRepository.removeAll(),
        archivist.recorder.versionsRepository.removeAll(),
      ]));

      it('records the run lifecycle around the tracking of each terms', () => {
        expect(subjects).to.deep.equal([
          `Start run ${run.shortRunId}`,
          `Record first tracking of ${SERVICE_A_ID} ${SERVICE_A_TYPE}`,
          `Record first tracking of ${SERVICE_B_ID} ${SERVICE_B_TYPE}`,
          `Complete run ${run.shortRunId} (2 ok, 0 failed)`,
        ]);
      });

      it('references the commit of the declarations', () => {
        expect(run.declarations.commit).to.match(/^[0-9a-f]{40}$/);
      });

      it('accounts for every declared terms', () => {
        expect(run.coverage.processed + run.coverage.skipped.length).to.equal(run.declarations.terms);
      });

      it('records the MIME type of the source documents', async () => {
        const { event } = await repository.findLatestTermsResult(SERVICE_B_ID, SERVICE_B_TYPE);

        expect(event.sourceDocuments.map(({ mimeType }) => mimeType)).to.deep.equal(['application/pdf']);
      });

      it('ties the versions to the run', async () => {
        const commit = await gitVersion.getCommit([ '--', SERVICE_A_EXPECTED_VERSION_FILE_PATH ]);

        expect(commit.trailers[RUN_ID_TRAILER_KEY]).to.equal(run.runId);
      });

      it('keeps the snapshot IDs of the versions readable', async () => {
        const version = await archivist.recorder.versionsRepository.findLatest(SERVICE_A_ID, SERVICE_A_TYPE);
        const snapshot = await archivist.recorder.snapshotsRepository.findLatest(SERVICE_A_ID, SERVICE_A_TYPE);

        expect(version.snapshotIds).to.deep.equal([snapshot.id]);
      });

      context('when tracking again without any change', () => {
        before(async () => {
          setupNockForServices();
          await trackAndReadResults();
        });

        it('only records the run lifecycle', () => {
          expect(subjects.slice(4)).to.deep.equal([ `Start run ${run.shortRunId}`, `Complete run ${run.shortRunId} (2 ok, 0 failed)` ]);
        });
      });

      context('when a terms is tracked after a likely transient error', () => {
        before(async () => {
          setupNockForServices({ serviceA: false, serviceB: true });
          nock('https://www.servicea.example')
            .get('/tos')
            .reply(503)
            .get('/tos')
            .reply(200, serviceASnapshotExpectedContent, { 'Content-Type': 'text/html' });

          await trackAndReadResults();
        });

        it('records the transient error with the success', () => {
          expect(subjects.slice(6)).to.deep.equal([ `Start run ${run.shortRunId}`, `Record transient error of ${SERVICE_A_ID} ${SERVICE_A_TYPE}`, `Complete run ${run.shortRunId} (2 ok, 0 failed)` ]);
        });

        it('counts the transient error in the run', () => {
          expect(run.transientErrors).to.equal(1);
        });
      });
    });

    context('when completing the tracking-results run fails', () => {
      let errorSpy;
      let trackingCompletedSpy;
      let exitStub;
      let completeRunStub;
      let finalizeStub;

      before(async () => {
        setupNockForServices();
        app = await createAndInitializeArchivist();

        errorSpy = sinon.spy();
        trackingCompletedSpy = sinon.spy();
        exitStub = sinon.stub(process, 'exit');
        completeRunStub = sinon.stub().rejects(new Error('tracking-results commit failed'));
        finalizeStub = sinon.stub().resolves();

        app.on('error', errorSpy);
        app.on('trackingCompleted', trackingCompletedSpy);
        app.trackingResults = { // Faked at the boundary so completeRun can be made to fail without corrupting a real repository
          hasRunInProgress: true,
          startRun: sinon.stub().resolves(),
          recordSuccess: sinon.stub().resolves(),
          recordFailure: sinon.stub().resolves(),
          completeRun: completeRunStub,
          finalize: finalizeStub,
        };

        await app.track({ services }); // Stays pending until the fatal shutdown sequence reaches its process.exit call
      });

      after(async () => {
        exitStub.restore();
        delete app.trackingResults;
        await resetGitRepositories();
      });

      it('emits a fatal error', () => {
        expect(errorSpy).to.have.been.calledOnce;
        expect(errorSpy.firstCall.args[0].message).to.match(/Failed to complete tracking-results run/);
      });

      it('does not emit trackingCompleted', () => {
        expect(trackingCompletedSpy).to.not.have.been.called;
      });

      it('triggers the fatal shutdown', () => {
        expect(exitStub).to.have.been.calledOnceWith(1);
      });

      it('finalizes tracking-results before exiting', () => {
        expect(finalizeStub).to.have.been.calledOnce;
        expect(finalizeStub).to.have.been.calledBefore(exitStub);
      });
    });

    context('when tracking a subset of services', () => {
      const DECLARATIONS_COMMIT = 'c0ffee1234567890c0ffee1234567890c0ffee12';
      let startRunStub;

      before(async () => {
        setupNockForServices({ serviceA: true, serviceB: false });
        app = await createAndInitializeArchivist();

        startRunStub = sinon.stub().resolves();
        app.declarationsCommit = DECLARATIONS_COMMIT;
        app.trackingResults = {
          hasRunInProgress: false,
          startRun: startRunStub,
          recordSuccess: sinon.stub().resolves(),
          recordFailure: sinon.stub().resolves(),
          completeRun: sinon.stub().resolves(),
          finalize: sinon.stub().resolves(),
        };

        await app.track({ services: ['service·A'] });
      });

      after(async () => {
        delete app.trackingResults;
        delete app.declarationsCommit;
        await resetGitRepositories();
      });

      it('starts the tracking-results run with the full services, their declarations commit and the selection', () => {
        expect(startRunStub).to.have.been.calledOnceWith({
          services: app.services,
          declarationsCommit: DECLARATIONS_COMMIT,
          selectedServicesIds: ['service·A'],
          selectedTermsTypes: [],
        });
      });
    });
  });

  describe('#applyTechnicalUpgrades', () => {
    context('when a service’s filter declaration changes', () => {
      context('when everything works fine', () => {
        let originalSnapshotId;
        let firstVersionId;
        let reExtractedVersionId;
        let reExtractedVersionMessageBody;
        let serviceBCommits;

        before(async () => {
          setupNockForServices();
          app = await createAndInitializeArchivist();
          await app.track({ services });

          ({ id: originalSnapshotId } = await app.recorder.snapshotsRepository.findLatest(SERVICE_A_ID, SERVICE_A_TYPE));
          ({ id: firstVersionId } = await app.recorder.versionsRepository.findLatest(SERVICE_A_ID, SERVICE_A_TYPE));

          serviceBCommits = await gitVersion.log({ file: SERVICE_B_EXPECTED_VERSION_FILE_PATH });

          app.services[SERVICE_A_ID].getTerms({ type: SERVICE_A_TYPE }).sourceDocuments[0].contentSelectors = 'h1';

          await app.applyTechnicalUpgrades({ services: [ 'service·A', 'Service B!' ] });

          const [reExtractedVersionCommit] = await gitVersion.log({ file: SERVICE_A_EXPECTED_VERSION_FILE_PATH });

          reExtractedVersionId = reExtractedVersionCommit.hash;
          reExtractedVersionMessageBody = reExtractedVersionCommit.body;
        });

        after(resetGitRepositories);

        it('updates the version of the changed service', async () => {
          const serviceAContent = await fs.readFile(path.resolve(__dirname, SERVICE_A_EXPECTED_VERSION_FILE_PATH), { encoding: 'utf8' });

          expect(serviceAContent).to.equal('Terms of service with UTF-8 \'çhãràčtęrs"\n========================================');
        });

        it('generates a new version id', () => {
          expect(reExtractedVersionId).to.not.equal(firstVersionId);
        });

        it('mentions the snapshot id in the changelog', () => {
          expect(reExtractedVersionMessageBody).to.include(originalSnapshotId);
        });

        it('does not change other services', async () => {
          const serviceBVersion = await fs.readFile(path.resolve(__dirname, SERVICE_B_EXPECTED_VERSION_FILE_PATH), { encoding: 'utf8' });

          expect(serviceBVersion).to.equal(serviceBVersionExpectedContent);
        });

        it('does not generate a new id for other services', async () => {
          const serviceBCommitsAfterExtraction = await gitVersion.log({ file: SERVICE_B_EXPECTED_VERSION_FILE_PATH });

          expect(serviceBCommitsAfterExtraction.map(commit => commit.hash)).to.deep.equal(serviceBCommits.map(commit => commit.hash));
        });
      });

      context('when tracking-results is enabled', () => {
        let trackingResults;

        before(async () => {
          setupNockForServices();
          app = await createAndInitializeArchivist();
          await app.track({ services });

          trackingResults = { // Faked at the boundary: only the calls made to the module matter here
            hasRunInProgress: false,
            startRun: sinon.stub().resolves(),
            recordSuccess: sinon.stub().resolves(),
            recordFailure: sinon.stub().resolves(),
            completeRun: sinon.stub().resolves(),
            finalize: sinon.stub().resolves(),
          };
          app.trackingResults = trackingResults;

          await app.applyTechnicalUpgrades({ services });
        });

        after(async () => {
          delete app.trackingResults;
          await resetGitRepositories();
        });

        it('does not start a tracking-results run', () => {
          expect(trackingResults.startRun).to.not.have.been.called;
        });

        it('does not complete a tracking-results run', () => {
          expect(trackingResults.completeRun).to.not.have.been.called;
        });
      });

      context('when there is an operational error with service A', () => {
        let inaccessibleContentSpy;
        let versionNotChangedSpy;
        let versionB;

        before(async () => {
          setupNockForServices();
          app = await createAndInitializeArchivist();
          await app.track({ services });
          app.services[SERVICE_A_ID].getTerms({ type: SERVICE_A_TYPE }).sourceDocuments[0].contentSelectors = 'inexistant-selector';
          inaccessibleContentSpy = sinon.spy();
          versionNotChangedSpy = sinon.spy();
          app.on('inaccessibleContent', inaccessibleContentSpy);
          app.on('versionNotChanged', record => {
            if (record.serviceId == 'Service B!') {
              versionB = record;
            }
            versionNotChangedSpy(record);
          });
          await app.applyTechnicalUpgrades({ services });
        });

        after(resetGitRepositories);

        it('emits an inaccessibleContent event', () => {
          expect(inaccessibleContentSpy).to.have.been.called;
        });

        it('still extracts the terms of other services', () => {
          expect(versionNotChangedSpy).to.have.been.calledWith(versionB);
        });
      });

      describe('with combined source documents', () => {
        const MULTI_SOURCE_DOCS = {
          SERVICE_ID: 'service_with_multiple_source_documents_terms',
          TERMS_TYPE: 'Community Guidelines',
          BASE_URL: 'https://www.service-with-multiple-source-documents-terms.example',
          CONTENT: {
            COMMUNITY_STANDARDS: '<html><body id="main"><h1>Community Standards</h1><p>Community Standards content</p></body></html>',
            HATE_SPEECH: '<html><body><p>Hate speech content</p><div id="footer">Footer</div></body></html>',
            VIOLENCE_INCITEMENT: '<html><body><p>Violence incitement content</p><button class="share">Share</button><button class="print">Print</button></body></html>',
            NEW_POLICY: '<html><body><p>New additional policy</p></body></html>',
          },
          PATHS: {
            COMMUNITY_STANDARDS: '/community-standards',
            HATE_SPEECH: '/community-standards/hate-speech/',
            VIOLENCE_INCITEMENT: '/community-standards/violence-incitement/',
            NEW_POLICY: '/community-standards/new-policy/',
          },
          EXPECTED_TEXTS: {
            COMMUNITY_STANDARDS: 'Community Standards',
            HATE_SPEECH: 'Hate speech content',
            VIOLENCE_INCITEMENT: 'Violence incitement content',
            NEW_POLICY: 'New additional policy',
          },
        };

        const { SERVICE_ID, TERMS_TYPE } = MULTI_SOURCE_DOCS;

        function setupNockForMultiSourceDocs(pathKeys) {
          pathKeys.forEach(pathKey => {
            nock(MULTI_SOURCE_DOCS.BASE_URL)
              .persist()
              .get(MULTI_SOURCE_DOCS.PATHS[pathKey])
              .reply(200, MULTI_SOURCE_DOCS.CONTENT[pathKey], { 'Content-Type': 'text/html' });
          });
        }

        function disableClientScriptsForTerms(terms) {
          terms.sourceDocuments.forEach(doc => {
            doc.executeClientScripts = false;
          });
        }

        context('when a source document is added to existing combined terms', () => {
          let initialVersion;
          let upgradeVersion;

          before(async () => {
            setupNockForMultiSourceDocs([ 'COMMUNITY_STANDARDS', 'HATE_SPEECH', 'VIOLENCE_INCITEMENT', 'NEW_POLICY' ]);

            app = await createAndInitializeArchivist();

            let terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            disableClientScriptsForTerms(terms);

            // First, track the terms normally to create initial version
            await app.track({ services: [SERVICE_ID], types: [TERMS_TYPE] });
            initialVersion = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);

            // Modify the declaration to add a new source document
            terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            terms.sourceDocuments.push(new SourceDocument({
              id: 'new-policy',
              location: `${MULTI_SOURCE_DOCS.BASE_URL}${MULTI_SOURCE_DOCS.PATHS.NEW_POLICY}`,
              contentSelectors: 'body',
              executeClientScripts: false,
              filters: [],
            }));

            // Apply technical upgrades
            await app.applyTechnicalUpgrades({ services: [SERVICE_ID], types: [TERMS_TYPE] });
            upgradeVersion = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);
          });

          after(async () => {
            await resetGitRepositories();
            nock.cleanAll();
          });

          it('creates a new version', () => {
            expect(upgradeVersion.id).to.not.equal(initialVersion.id);
          });

          it('marks the new version as technical upgrade', () => {
            expect(upgradeVersion.isTechnicalUpgrade).to.be.true;
          });

          it('fetches and includes the new source document in the version', async () => {
            const versionContent = await upgradeVersion.content;

            expect(versionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.NEW_POLICY);
          });

          it('includes all source documents in version', async () => {
            const versionContent = await upgradeVersion.content;

            expect(versionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.COMMUNITY_STANDARDS);
            expect(versionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.HATE_SPEECH);
            expect(versionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.VIOLENCE_INCITEMENT);
            expect(versionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.NEW_POLICY);
          });
        });

        context('when a source document location is modified in combined terms', () => {
          let initialVersion;
          let latestVersion;
          let newLocationScope;

          before(async () => {
            setupNockForMultiSourceDocs([ 'COMMUNITY_STANDARDS', 'HATE_SPEECH', 'VIOLENCE_INCITEMENT' ]);

            app = await createAndInitializeArchivist();

            let terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            disableClientScriptsForTerms(terms);

            // First, track the terms normally
            await app.track({ services: [SERVICE_ID], types: [TERMS_TYPE] });
            initialVersion = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);

            // Mock new location (but it won't be fetched during technical upgrade)
            newLocationScope = nock(MULTI_SOURCE_DOCS.BASE_URL)
              .persist()
              .get('/community-standards/hate-speech-updated/')
              .reply(200, '<html><body><p>Updated hate speech policy</p></body></html>', { 'Content-Type': 'text/html' });

            // Modify the declaration to change location
            terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            terms.sourceDocuments[1].location = `${MULTI_SOURCE_DOCS.BASE_URL}/community-standards/hate-speech-updated/`;

            // Apply technical upgrades
            await app.applyTechnicalUpgrades({ services: [SERVICE_ID], types: [TERMS_TYPE] });
            latestVersion = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);
          });

          after(async () => {
            await resetGitRepositories();
            nock.cleanAll();
          });

          it('does not create a new version', () => {
            expect(latestVersion.id).to.equal(initialVersion.id);
          });

          it('does not fetch from new location', () => {
            expect(newLocationScope.isDone()).to.be.false;
          });

          it('does not include content from the new location', async () => {
            const versionContent = await latestVersion.content;

            expect(versionContent).to.not.include('Updated hate speech policy');
          });
        });

        context('when a source document selector is modified in combined terms', () => {
          let initialVersion;
          let latestVersion;
          let initialVersionContent;
          let upgradeVersionContent;

          before(async () => {
            setupNockForMultiSourceDocs([ 'COMMUNITY_STANDARDS', 'HATE_SPEECH', 'VIOLENCE_INCITEMENT' ]);

            app = await createAndInitializeArchivist();

            let terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            disableClientScriptsForTerms(terms);

            // First, track the terms normally
            await app.track({ services: [SERVICE_ID], types: [TERMS_TYPE] });
            initialVersion = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);
            initialVersionContent = await initialVersion.content;

            // Modify the declaration to change selector
            terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            // Change from 'body' to 'h1' for the first source document
            terms.sourceDocuments[0].contentSelectors = 'h1';

            // Apply technical upgrades
            await app.applyTechnicalUpgrades({ services: [SERVICE_ID], types: [TERMS_TYPE] });
            latestVersion = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);
            upgradeVersionContent = await latestVersion.content;
          });

          after(async () => {
            await resetGitRepositories();
            nock.cleanAll();
          });

          it('creates a new version', () => {
            expect(latestVersion.id).to.not.equal(initialVersion.id);
          });

          it('marks the new version as technical upgrade', () => {
            expect(latestVersion.isTechnicalUpgrade).to.be.true;
          });

          it('extracts content with the new selector from existing snapshot', () => {
            // With new selector 'h1', should only extract the heading
            expect(upgradeVersionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.COMMUNITY_STANDARDS);
            // The rest should be from other source documents
            expect(upgradeVersionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.HATE_SPEECH);
            expect(upgradeVersionContent).to.include(MULTI_SOURCE_DOCS.EXPECTED_TEXTS.VIOLENCE_INCITEMENT);
          });

          it('regenerates version with updated extraction logic', () => {
            expect(upgradeVersionContent).to.not.equal(initialVersionContent);
          });
        });

        context('when adding source document but no version exists yet', () => {
          let newSourceScope;

          before(async () => {
            newSourceScope = nock(MULTI_SOURCE_DOCS.BASE_URL)
              .get(MULTI_SOURCE_DOCS.PATHS.NEW_POLICY)
              .reply(200, MULTI_SOURCE_DOCS.CONTENT.NEW_POLICY, { 'Content-Type': 'text/html' });

            app = await createAndInitializeArchivist();

            // Modify declaration before any tracking
            const terms = app.services[SERVICE_ID].getTerms({ type: TERMS_TYPE });

            terms.sourceDocuments.push({
              id: 'new-policy',
              location: `${MULTI_SOURCE_DOCS.BASE_URL}${MULTI_SOURCE_DOCS.PATHS.NEW_POLICY}`,
              contentSelectors: 'body',
              executeClientScripts: false,
              filters: [],
            });

            // Apply technical upgrades (should skip because no version exists)
            await app.applyTechnicalUpgrades({ services: [SERVICE_ID], types: [TERMS_TYPE] });
          });

          after(async () => {
            await resetGitRepositories();
            nock.cleanAll();
          });

          it('does not create a version when none existed before', async () => {
            const version = await app.recorder.versionsRepository.findLatest(SERVICE_ID, TERMS_TYPE);

            expect(version).to.be.null;
          });

          it('does not fetch the new source document', () => {
            expect(newSourceScope.isDone()).to.be.false;
          });
        });
      });
    });
  });

  describe('#trackTermsChanges', () => {
    context('when a snapshot was saved without a corresponding version', () => {
      let terms;
      let recorded;
      let previousIds;
      let pendingId;
      const sandbox = sinon.createSandbox();

      beforeEach(async () => {
        app = await createAndInitializeArchivist();
        terms = app.services[SERVICE_A_ID].getTerms({ type: SERVICE_A_TYPE });
        terms.sourceDocuments = [ 'policy', 'appendix' ].map(name => new SourceDocument({ location: `https://example.com/${name}` }));
        app.extract = ({ content }) => content;
        app.fetch = ({ url }) => ({ content: url.endsWith('/policy') ? 'Old policy' : 'Appendix', mimeType: MIME_TYPE, fetcher: 'http' });
        await app.trackTermsChanges({ terms });
        previousIds = terms.sourceDocuments.map(document => document.snapshotId);
        recorded = [];
        app.on('versionRecorded', version => recorded.push(version));
      });

      afterEach(async () => {
        sandbox.restore();
        await resetGitRepositories();
      });

      async function savePendingSnapshot(content) {
        const [policy] = terms.sourceDocuments;

        terms.fetchDate = new Date(terms.fetchDate.getTime() + 60000);
        policy.content = content;
        await app.recordSnapshot(terms, policy);
        policy.clearContent();
        ({ id: pendingId } = await app.recorder.getLatestSnapshot(terms, policy.id));
      }

      it('records a change even when the other source still has its old snapshot', async () => {
        await savePendingSnapshot('New policy');

        const pendingDate = terms.fetchDate;

        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded).to.have.length(1);
        expect(recorded[0].isTechnicalUpgrade).to.be.false;
        expect(recorded[0].snapshotIds).to.deep.equal([ pendingId, previousIds[1] ]);
        expect(recorded[0].fetchDate).to.deep.equal(pendingDate);
      });

      it('separates a filter change from a provider change and does not replay either on restart', async () => {
        await savePendingSnapshot('New policy');
        app.extract = ({ content }) => content.toUpperCase();

        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });
        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded.map(version => version.isTechnicalUpgrade)).to.deep.equal([ true, false ]);
        expect(recorded[0].snapshotIds).to.deep.equal(previousIds);
        expect(recorded[0].content).to.equal('OLD POLICY\n\n- - -\n\nAPPENDIX');
        expect(recorded[1].snapshotIds).to.deep.equal([ pendingId, previousIds[1] ]);
        expect(recorded[1].content).to.equal('NEW POLICY\n\n- - -\n\nAPPENDIX');
      });

      it('matches the original snapshots by source after the declaration is reordered', async () => {
        await savePendingSnapshot('New policy');
        terms.sourceDocuments.reverse();
        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded.map(version => version.isTechnicalUpgrade)).to.deep.equal([ true, false ]);
        expect(recorded[0].snapshotIds).to.deep.equal([ previousIds[1], previousIds[0] ]);
        expect(recorded[1].snapshotIds).to.deep.equal([ previousIds[1], pendingId ]);
      });

      it('does not report a provider change when the new filter removes the only difference', async () => {
        await savePendingSnapshot('OLD POLICY');
        app.extract = ({ content }) => content.toUpperCase();

        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded).to.have.length(1);
        expect(recorded[0].isTechnicalUpgrade).to.be.true;
      });

      it('keeps a change visible when the previous version has no snapshot references', async () => {
        await savePendingSnapshot('New policy');

        const previous = await app.recorder.versionsRepository.findLatest(terms.service.id, terms.type);

        previous.snapshotIds = null;
        sandbox.stub(app.recorder.versionsRepository, 'findLatest').resolves(previous);
        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded).to.have.length(1);
        expect(recorded[0].isTechnicalUpgrade).to.be.false;
      });

      it('never records a snapshot from another service as the technical baseline', async () => {
        await savePendingSnapshot('New policy');
        sandbox.stub(app.recorder.snapshotsRepository, 'findById').resolves({
          id: previousIds[0],
          serviceId: SERVICE_B_ID,
          termsType: terms.type,
          documentId: terms.sourceDocuments[0].id,
          content: 'Unrelated policy',
          mimeType: MIME_TYPE,
        });
        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded).to.have.length(1);
        expect(recorded[0].isTechnicalUpgrade).to.be.false;
        expect(recorded[0].snapshotIds).to.deep.equal([ pendingId, previousIds[1] ]);
      });

      it('keeps the new content visible when the old snapshot no longer matches the selector', async () => {
        await savePendingSnapshot('New policy');
        app.extract = ({ content }) => {
          if (content === 'Old policy') {
            throw new ExtractDocumentError('No matching element');
          }

          return content;
        };

        await app.trackTermsChanges({ terms, technicalUpgradeOnly: true });

        expect(recorded).to.have.length(1);
        expect(recorded[0].isTechnicalUpgrade).to.be.false;
      });
    });

    context('when the tracking-results success cannot be recorded', () => {
      let app;
      let errorSpy;
      let recordFailureStub;

      before(async () => {
        app = await createAndInitializeArchivist();
        app.removeAllListeners('error'); // Detach the fatal shutdown listener registered at initialize, as this context deliberately emits the fatal error event
        errorSpy = sinon.spy();
        app.on('error', errorSpy);
        recordFailureStub = sinon.stub().resolves();
        app.trackingResults = { recordSuccess: sinon.stub().rejects(new Error('Could not commit')), recordFailure: recordFailureStub };
        sinon.stub(app, 'fetchAndRecordSnapshots').resolves();
        sinon.stub(app, 'extractContentsFromSnapshots').resolves(['content']);
        sinon.stub(app, 'recordVersion').resolves();

        await app.trackTermsChanges({ terms: { service: { id: 'test-service' }, type: 'test-type', sourceDocuments: [{}] } });
      });

      it('emits a fatal error', () => {
        expect(errorSpy).to.have.been.calledOnce;
        expect(errorSpy.firstCall.args[0].message).to.match(/Could not record the tracking-results outcome/);
      });

      it('does not record the successfully tracked terms as failed', () => {
        expect(recordFailureStub).to.not.have.been.called;
      });
    });
  });

  describe('#handleTrackingError', () => {
    let errorSpy;
    let warnSpy;
    let inaccessibleContentSpy;
    let pushSpy;
    let terms;
    let app;
    const retryableError = new FetchDocumentError(FetchDocumentError.LIKELY_TRANSIENT_ERRORS[0]);

    before(async () => {
      app = await createAndInitializeArchivist();
      app.trackingQueue.pause(); // These tests assert what gets pushed onto the queue, not its processing: a live worker would fetch the plain-object fixtures in the background and its failure would race the following suites
    });

    beforeEach(() => {
      errorSpy = sinon.spy();
      warnSpy = sinon.spy();
      inaccessibleContentSpy = sinon.spy();
      pushSpy = sinon.spy(app.trackingQueue, 'push');
      app.on('error', errorSpy);
      app.on('warn', warnSpy);
      app.on('inaccessibleContent', inaccessibleContentSpy);

      terms = {
        service: { id: 'test-service' },
        type: 'test-type',
        sourceDocuments: [
          { location: 'https://example.com/doc1', content: 'test', mimeType: 'text/html' },
          { location: 'https://example.com/doc2', content: 'test', mimeType: 'text/html' },
        ],
      };
    });

    afterEach(() => {
      app.removeListener('error', errorSpy);
      app.removeListener('warn', warnSpy);
      app.removeListener('inaccessibleContent', inaccessibleContentSpy);
      pushSpy.restore();
    });

    context('with an InaccessibleContentError', () => {
      context('when error may be transient', () => {
        beforeEach(async () => {
          const error = new InaccessibleContentError([retryableError]);

          await app.handleTrackingError(error, { terms });
        });

        it('does not emit an error event', () => {
          expect(errorSpy).to.not.have.been.called;
        });

        it('does not emit an inaccessibleContent event', () => {
          expect(inaccessibleContentSpy).to.not.have.been.called;
        });

        it('emits a warning', () => {
          expect(warnSpy).to.have.been.called;
        });

        it('pushes terms to tracking queue for retry', () => {
          expect(pushSpy).to.have.been.calledWith(sinon.match({ terms, isRetry: true }));
        });

        it('propagates the transient errors to the retry', () => {
          expect(pushSpy).to.have.been.calledWith(sinon.match({ transientErrors: [retryableError] }));
        });

        it('keeps the technical upgrade flag on the retry', async () => {
          await app.handleTrackingError(new InaccessibleContentError([retryableError]), { terms, technicalUpgradeOnly: true });

          expect(pushSpy).to.have.been.calledWith(sinon.match({ isRetry: true, technicalUpgradeOnly: true }));
        });
      });

      context('when error comes from a retry', () => {
        let recordFailureStub;

        beforeEach(async () => {
          const error = new InaccessibleContentError([retryableError]);

          recordFailureStub = sinon.stub().resolves();
          app.trackingResults = { recordFailure: recordFailureStub };

          await app.handleTrackingError(error, { terms, isRetry: true });
        });

        afterEach(() => {
          delete app.trackingResults;
        });

        it('does not emit an error event', () => {
          expect(errorSpy).to.not.have.been.called;
        });

        it('does not emit a warning', () => {
          expect(warnSpy).to.not.have.been.called;
        });

        it('emits an inaccessibleContent event with error and terms', () => {
          expect(inaccessibleContentSpy).to.have.been.called;
        });

        it('does not push terms to tracking queue for retry', () => {
          expect(pushSpy).to.not.have.been.called;
        });

        it('records the failure with the underlying errors', () => {
          expect(recordFailureStub).to.have.been.calledOnceWith(terms, [retryableError]);
        });
      });

      context('when error is not transient', () => {
        const errors = [ new FetchDocumentError('HTTP code 404'), new ExtractDocumentError('CSS selector has no match') ];
        let recordFailureStub;

        beforeEach(async () => {
          recordFailureStub = sinon.stub().resolves();
          app.trackingResults = { recordFailure: recordFailureStub };

          await app.handleTrackingError(new InaccessibleContentError(errors), { terms });
        });

        afterEach(() => {
          delete app.trackingResults;
        });

        it('emits an inaccessibleContent event', () => {
          expect(inaccessibleContentSpy).to.have.been.called;
        });

        it('does not push terms to tracking queue for retry', () => {
          expect(pushSpy).to.not.have.been.called;
        });

        it('records the failure with the underlying errors', () => {
          expect(recordFailureStub).to.have.been.calledOnceWith(terms, errors);
        });
      });

      context('when the failure cannot be recorded', () => {
        beforeEach(async () => {
          app.removeAllListeners('error'); // Detach the fatal shutdown listener registered at initialize, as this context deliberately emits the fatal error event
          app.on('error', errorSpy);
          app.trackingResults = { recordFailure: sinon.stub().rejects(new Error('Could not commit')) };

          await app.handleTrackingError(new InaccessibleContentError([new FetchDocumentError('HTTP code 404')]), { terms });
        });

        afterEach(() => {
          delete app.trackingResults;
        });

        it('emits the fatal error event', () => {
          expect(errorSpy).to.have.been.calledOnce;
          expect(errorSpy.firstCall.args[0].message).to.include('Could not commit');
        });
      });
    });

    context('with an error that is not an InaccessibleContentError', () => {
      let recordFailureStub;

      beforeEach(async () => {
        app.removeAllListeners('error'); // Detach the fatal shutdown listener registered at initialize, as this context deliberately emits the fatal error event
        app.on('error', errorSpy);
        recordFailureStub = sinon.stub().resolves();
        app.trackingResults = { recordFailure: recordFailureStub };

        await app.handleTrackingError(new Error('boom'), { terms });
      });

      afterEach(() => {
        delete app.trackingResults;
      });

      it('emits the fatal error event', () => {
        expect(errorSpy).to.have.been.calledOnce;
      });

      it('records the failure before emitting the fatal error', () => {
        expect(recordFailureStub).to.have.been.calledOnce;
        expect(recordFailureStub).to.have.been.calledBefore(errorSpy);
      });

      it('passes the original error for categorisation', () => {
        expect(recordFailureStub.firstCall.args[1].map(recordedError => recordedError.message)).to.deep.equal(['boom']);
      });

      context('when the failure cannot be recorded', () => {
        beforeEach(async () => {
          errorSpy.resetHistory();
          app.trackingResults = { recordFailure: sinon.stub().rejects(new Error('Could not commit')) };

          await app.handleTrackingError(new Error('boom'), { terms });
        });

        it('warns about it before emitting the fatal error event', () => {
          expect(warnSpy).to.have.been.calledWithMatch({ message: sinon.match('Could not record the tracking outcome before shutdown') });
          expect(warnSpy).to.have.been.calledBefore(errorSpy);
          expect(errorSpy).to.have.been.calledOnce;
        });
      });
    });
  });

  describe('fatal error shutdown', () => {
    let archivist;
    let exitStub;
    let finalizeSpy;

    before(async function () {
      this.timeout(10000);
      archivist = await createAndInitializeArchivist();
      exitStub = sinon.stub(process, 'exit');
      finalizeSpy = sinon.spy(archivist.recorder, 'finalize');

      archivist.emit('error', { message: 'first fatal error' });
      archivist.emit('error', { message: 'second fatal error' });

      await archivist.fatalShutdownPromise; // The shutdown sequence is asynchronous; wait until it reaches its process.exit call
    });

    after(() => {
      exitStub.restore();
      finalizeSpy.restore();
    });

    it('runs the cleanup sequence only once', () => {
      expect(finalizeSpy).to.have.been.calledOnce;
    });

    it('exits the process once, with the expected exit code', () => {
      expect(exitStub).to.have.been.calledOnceWith(1);
    });
  });

  describe('#extractContentsFromSnapshots', () => {
    context('when several source documents fail extraction', () => {
      let app;
      let error;
      let getLatestSnapshotStub;

      before(async () => {
        app = await createAndInitializeArchivist();

        const terms = {
          service: { id: 'test-service' },
          type: 'test-type',
          sourceDocuments: [
            { id: 'doc1', location: 'https://example.com/doc1' },
            { id: 'doc2', location: 'https://example.com/doc2' },
          ],
        };

        getLatestSnapshotStub = sinon.stub(app.recorder, 'getLatestSnapshot').callsFake((_, sourceDocumentId) => Promise.resolve({
          id: `snapshot-of-${sourceDocumentId}`,
          content: 'content',
          mimeType: 'text/html',
          fetchDate: FETCH_DATE,
        }));

        app.extract = sourceDocument => new Promise((resolve, reject) => {
          const delay = sourceDocument.id === 'doc1' ? 20 : 0; // Make the first declared document fail last, so an ordering based on completion time would be exposed

          setTimeout(() => reject(new ExtractDocumentError(`extraction failure of ${sourceDocument.id}`)), delay);
        });

        try {
          await app.extractContentsFromSnapshots(terms);
        } catch (thrownError) {
          error = thrownError;
        }
      });

      after(() => getLatestSnapshotStub.restore());

      it('throws an InaccessibleContentError', () => {
        expect(error).to.be.an.instanceOf(InaccessibleContentError);
      });

      it('collects the errors in the source documents declaration order', () => {
        expect(error.errors.map(extractError => extractError.message)).to.deep.equal([ 'Extract failed: extraction failure of doc1', 'Extract failed: extraction failure of doc2' ]);
      });
    });
  });

  describe('#fetchSourceDocument', () => {
    context('when the fetch fails after a previous successful run', () => {
      let app;
      let error;
      let sourceDocument;

      before(async () => {
        app = await createAndInitializeArchivist();
        sourceDocument = new SourceDocument({ location: 'https://example.com/terms', contentSelectors: 'body' });
        sourceDocument.mimeType = 'text/html'; // Observations left by a previous run on the long-lived services map
        sourceDocument.snapshotId = 'stale123';
        app.fetch = () => Promise.reject(new FetchDocumentError('HTTP code 500'));

        error = await app.fetchSourceDocument(sourceDocument);
      });

      it('reports the fetch error', () => {
        expect(error).to.be.an.instanceOf(FetchDocumentError);
      });

      it('clears the stale observations so the failure is recorded with null values', () => {
        expect(sourceDocument.mimeType).to.be.null;
        expect(sourceDocument.snapshotId).to.be.null;
      });
    });
  });

  describe('Plugin system', () => {
    const plugin = {};

    describe('#attach', () => {
      before(async () => {
        app = await createAndInitializeArchivist();

        EVENTS.forEach(event => {
          const handlerName = `on${event[0].toUpperCase()}${event.substring(1)}`;

          plugin[handlerName] = sinon.spy();
        });

        app.removeAllListeners('error');
        expect(app.eventNames()).to.be.empty;
        app.attach(plugin);
      });

      EVENTS.forEach(event => {
        const handlerName = `on${event[0].toUpperCase()}${event.substring(1)}`;

        it(`attaches plugin "${event}" handler`, () => {
          app.emit(event);
          expect(plugin[handlerName].calledOnce).to.be.true;
        });
      });
    });

    context('when errors occur within a plugin', () => {
      let error;
      let listeners;
      let plugin;

      before(async () => {
        setupNockForServices({ serviceA: true, serviceB: false });

        app = await createAndInitializeArchivist();

        plugin = { onFirstVersionRecorded: () => { throw new Error('Plugin error'); } };

        listeners = process.listeners('unhandledRejection'); // back up listeners
        process.removeAllListeners('unhandledRejection'); // remove all listeners to avoid exit the process

        process.on('unhandledRejection', reason => { error = reason; });

        app.attach(plugin);
      });

      after(async () => {
        process.removeAllListeners('unhandledRejection');
        listeners.forEach(listener => process.on('unhandledRejection', listener));
        await resetGitRepositories();
      });

      it('does not crash the tracking process', done => {
        app.track({ services: [services[0]] }).then(() => {
          if (error) {
            return done(error);
          }
          done();
        });
      });
    });
  });

  describe('events', () => {
    const spies = {};

    function resetSpiesHistory() {
      Object.keys(spies).forEach(spyName => spies[spyName].resetHistory());
    }

    function emitsOnly(eventNames) {
      EVENTS.filter(el => eventNames.indexOf(el) < 0).forEach(event => {
        const handlerName = `on${event[0].toUpperCase()}${event.substr(1)}`;

        it(`emits no "${event}" event`, () => {
          expect(spies[handlerName]).to.have.not.been.called;
        });
      });
    }

    before(async () => {
      app = await createAndInitializeArchivist();

      EVENTS.forEach(event => {
        const handlerName = `on${event[0].toUpperCase()}${event.substr(1)}`;

        spies[handlerName] = sinon.spy();
        app.on(event, spies[handlerName]);
      });
    });

    describe('#recordSnapshot', () => {
      let terms;
      let snapshot;

      before(() => {
        terms = app.services.service·A.getTerms({ type: SERVICE_A_TYPE });
        terms.fetchDate = FETCH_DATE;
        terms.sourceDocuments.forEach(sourceDocument => {
          sourceDocument.content = serviceASnapshotExpectedContent;
          sourceDocument.mimeType = MIME_TYPE;
        });
        resetSpiesHistory();
      });

      context('when it is the first record', () => {
        before(async () => {
          snapshot = await app.recordSnapshot(terms, terms.sourceDocuments[0]);
        });

        after(() => {
          resetSpiesHistory();

          return resetGitRepositories();
        });

        it('emits "firstSnapshotRecorded" event', () => {
          expect(spies.onFirstSnapshotRecorded).to.have.been.calledWith(snapshot);
        });

        emitsOnly(['firstSnapshotRecorded']);
      });

      context('when it is not the first record', () => {
        context('when there are changes', () => {
          let changedSnapshot;

          before(async () => {
            await app.recordSnapshot(terms, terms.sourceDocuments[0]);
            resetSpiesHistory();
            terms.sourceDocuments.forEach(sourceDocument => {
              sourceDocument.content = serviceBSnapshotExpectedContent;
            });
            changedSnapshot = await app.recordSnapshot(terms, terms.sourceDocuments[0]);
          });

          after(() => {
            resetSpiesHistory();

            return resetGitRepositories();
          });

          it('emits "snapshotRecorded" event', () => {
            expect(spies.onSnapshotRecorded).to.have.been.calledWith(changedSnapshot);
          });

          emitsOnly(['snapshotRecorded']);
        });

        context('when there are no changes', () => {
          let snapshot;

          before(async () => {
            await app.recordSnapshot(terms, terms.sourceDocuments[0]);
            resetSpiesHistory();
            snapshot = await app.recordSnapshot(terms, terms.sourceDocuments[0]);
          });

          after(() => {
            resetSpiesHistory();

            return resetGitRepositories();
          });

          it('emits "snapshotNotChanged" event', () => {
            expect(spies.onSnapshotNotChanged).to.have.been.calledWith(snapshot);
          });

          emitsOnly(['snapshotNotChanged']);
        });
      });
    });

    describe('#recordVersion', () => {
      let terms;
      let version;

      before(() => {
        terms = app.services.service·A.getTerms({ type: SERVICE_A_TYPE });
        terms.fetchDate = FETCH_DATE;
        terms.sourceDocuments.forEach(sourceDocument => {
          sourceDocument.content = serviceASnapshotExpectedContent;
          sourceDocument.mimeType = MIME_TYPE;
        });
        resetSpiesHistory();
      });

      context('when it is the first record', () => {
        before(async () => {
          version = await app.recordVersion(terms, 'content');
        });

        after(() => {
          resetSpiesHistory();

          return resetGitRepositories();
        });

        it('emits "firstVersionRecorded" event', () => {
          expect(spies.onFirstVersionRecorded).to.have.been.calledWith(version);
        });

        emitsOnly(['firstVersionRecorded']);
      });

      context('when it is not the first record', () => {
        context('when there are changes', () => {
          let changedVersion;

          before(async () => {
            await app.recordVersion(terms, 'content');
            resetSpiesHistory();
            terms.sourceDocuments.forEach(sourceDocument => {
              sourceDocument.content = serviceBSnapshotExpectedContent;
            });
            changedVersion = await app.recordVersion(terms, 'content updated');
          });

          after(() => {
            resetSpiesHistory();

            return resetGitRepositories();
          });

          it('emits "versionRecorded" event', () => {
            expect(spies.onVersionRecorded).to.have.been.calledWith(changedVersion);
          });

          emitsOnly(['versionRecorded']);
        });

        context('when there are no changes', () => {
          let version;

          before(async () => {
            await app.recordVersion(terms, 'content');
            resetSpiesHistory();
            version = await app.recordVersion(terms, 'content');
          });

          after(() => {
            resetSpiesHistory();

            return resetGitRepositories();
          });

          it('emits "versionNotChanged" event', () => {
            expect(spies.onVersionNotChanged).to.have.been.calledWith(version);
          });

          emitsOnly(['versionNotChanged']);
        });
      });
    });

    context('when tracking changes on new services', () => {
      before(() => {
        nock('https://www.servicea.example').get('/tos').reply(200, serviceASnapshotExpectedContent, { 'Content-Type': 'text/html' });
        nock('https://www.serviceb.example').get('/privacy').reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'application/pdf' });

        return app.track({ services });
      });

      after(() => {
        resetSpiesHistory();

        return resetGitRepositories();
      });

      it('emits "trackingStarted" event', () => {
        expect(spies.onTrackingStarted).to.have.been.calledOnce;
      });

      it('emits "firstSnapshotRecorded" events', () => {
        expect(spies.onFirstSnapshotRecorded).to.have.been.calledTwice;
      });

      it('emits "firstVersionRecorded" events', () => {
        expect(spies.onFirstVersionRecorded).to.have.been.calledTwice;
      });

      it('emits "firstVersionRecorded" events after "firstSnapshotRecorded" events', () => {
        expect(spies.onFirstVersionRecorded).to.have.been.calledAfter(spies.onFirstSnapshotRecorded);
      });

      it('emits "trackingCompleted" event', () => {
        expect(spies.onTrackingCompleted).to.have.been.calledAfter(spies.onTrackingStarted);
      });

      emitsOnly([
        'firstSnapshotRecorded',
        'firstVersionRecorded',
        'trackingStarted',
        'trackingCompleted',
      ]);
    });

    context('when tracking changes on already tracked services', () => {
      context('when services did not change', () => {
        before(async () => {
          nock('https://www.servicea.example').get('/tos').reply(200, serviceASnapshotExpectedContent, { 'Content-Type': 'text/html' });
          nock('https://www.serviceb.example').get('/privacy').reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'application/pdf' });

          await app.track({ services });

          nock('https://www.servicea.example').get('/tos').reply(200, serviceASnapshotExpectedContent, { 'Content-Type': 'text/html' });
          nock('https://www.serviceb.example').get('/privacy').reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'application/pdf' });

          resetSpiesHistory();

          return app.track({ services });
        });

        after(() => {
          resetSpiesHistory();

          return resetGitRepositories();
        });

        it('emits "trackingStarted" event', () => {
          expect(spies.onTrackingStarted).to.have.been.calledOnce;
        });

        it('emits "snapshotNotChanged" events', () => {
          expect(spies.onSnapshotNotChanged).to.have.been.calledTwice;
        });

        it('emits "versionNotChanged" events', () => {
          expect(spies.onVersionNotChanged).to.have.been.calledTwice;
        });

        it('emits "versionNotChanged" events after "snapshotRecorded" events', () => {
          expect(spies.onVersionNotChanged).to.have.been.calledAfter(spies.onSnapshotNotChanged);
        });

        it('emits "trackingCompleted" event', () => {
          expect(spies.onTrackingCompleted).to.have.been.calledAfter(spies.onTrackingStarted);
        });

        emitsOnly([
          'snapshotNotChanged',
          'versionNotChanged',
          'trackingStarted',
          'trackingCompleted',
        ]);
      });

      context('when a service changed', () => {
        let snapshotA;
        let snapshotB;
        let versionA;
        let versionB;

        before(async () => {
          nock('https://www.servicea.example').get('/tos').reply(200, serviceASnapshotExpectedContent, { 'Content-Type': 'text/html' });
          nock('https://www.serviceb.example').get('/privacy').reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'application/pdf' });

          await app.track({ services });

          nock('https://www.servicea.example').get('/tos').reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'text/html' });
          nock('https://www.serviceb.example').get('/privacy').reply(200, serviceBSnapshotExpectedContent, { 'Content-Type': 'application/pdf' });

          resetSpiesHistory();
          app.on('snapshotNotChanged', record => {
            snapshotB = record;
          });
          app.on('snapshotRecorded', record => {
            snapshotA = record;
          });
          app.on('versionNotChanged', record => {
            versionB = record;
          });
          app.on('versionRecorded', record => {
            versionA = record;
          });
          await app.track({ services });
        });

        after(() => {
          resetSpiesHistory();

          return resetGitRepositories();
        });

        it('emits "trackingStarted" event', () => {
          expect(spies.onTrackingStarted).to.have.been.calledOnce;
        });

        it('emits "snapshotNotChanged" event for the service that was not changed', () => {
          expect(spies.onSnapshotNotChanged).to.have.been.calledOnceWith(snapshotB);
        });

        it('emits "snapshotRecorded" event for the service that was changed', () => {
          expect(spies.onSnapshotRecorded).to.have.been.calledOnceWith(snapshotA);
        });

        it('emits "versionNotChanged" events for the service that was not changed', () => {
          expect(spies.onVersionNotChanged).to.have.been.calledOnceWith(versionB);
        });

        it('emits "versionRecorded" event for the service that was changed', () => {
          expect(spies.onVersionRecorded).to.have.been.calledOnceWith(versionA);
        });

        it('emits "snapshotRecorded" events after "versionRecorded" events', () => {
          expect(spies.onVersionRecorded).to.have.been.calledAfter(spies.onSnapshotRecorded);
        });

        it('emits "trackingCompleted" event', () => {
          expect(spies.onTrackingCompleted).to.have.been.calledAfter(spies.onTrackingStarted);
        });

        emitsOnly([
          'snapshotNotChanged',
          'snapshotRecorded',
          'versionNotChanged',
          'versionRecorded',
          'trackingStarted',
          'trackingCompleted',
        ]);
      });
    });
  });

  describe('tracking-results wiring', () => { // Unit-level wiring tests that do not require a live fetcher; the integration with a real tracking is covered in #track
    context('when no trackingResultsConfig is provided', () => {
      let archivist;

      before(async () => {
        archivist = new Archivist({
          recorderConfig: config.get('@opentermsarchive/engine.recorder'),
          fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
        });
        await archivist.initialize();
      });

      after(async () => {
        await Promise.all([
          archivist.recorder.snapshotsRepository.removeAll(),
          archivist.recorder.versionsRepository.removeAll(),
        ]);
      });

      it('does not construct the tracking-results module', () => {
        expect(archivist.trackingResults).to.be.undefined;
      });
    });

    context('when a trackingResultsConfig is provided', () => {
      let archivist;
      let warnSpy;

      before(async () => {
        warnSpy = sinon.spy();
        archivist = new Archivist({
          recorderConfig: config.get('@opentermsarchive/engine.recorder'),
          fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
          trackingResultsConfig: config.get('@opentermsarchive/engine.tracking-results'),
        });
        archivist.on('warn', warnSpy);
        await archivist.initialize();
      });

      after(async () => {
        await Promise.all([
          archivist.trackingResults?.recorder.repository.removeAll(),
          archivist.recorder.snapshotsRepository.removeAll(),
          archivist.recorder.versionsRepository.removeAll(),
        ]);
      });

      it('constructs and initialises the tracking-results module', () => {
        expect(archivist.trackingResults).to.exist;
        expect(archivist.trackingResults.recorder.repository).to.exist;
      });

      it('captures the commit of the loaded declarations', () => {
        expect(archivist.declarationsCommit).to.match(/^[0-9a-f]{40}$/); // The test declarations live inside the engine repository, so their commit is the engine HEAD
      });

      it('resolves the collection identity and engine version', () => {
        expect(archivist.trackingResults.recorder.collectionId).to.equal('test'); // From test/test-declarations/metadata.yml
        expect(archivist.trackingResults.recorder.engineVersion).to.be.a('string');
      });

      it('relays the module warnings on the engine event surface', () => {
        archivist.trackingResults.emit('warn', { message: 'relayed warning' });
        expect(warnSpy).to.have.been.calledWithMatch({ message: 'relayed warning' });
      });
    });

    context('when recording snapshots and versions', () => {
      const RUN_ID = 'ota-run-f47ac10b-58cc-4372-a567-0e02b2c3d479';
      let archivist;
      let terms;

      before(async () => {
        archivist = new Archivist({
          recorderConfig: config.get('@opentermsarchive/engine.recorder'),
          fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
        });
        await archivist.initialize();
        terms = archivist.services.service·A.getTerms({ type: SERVICE_A_TYPE });
        terms.fetchDate = FETCH_DATE;
        terms.sourceDocuments.forEach(sourceDocument => {
          sourceDocument.content = serviceASnapshotExpectedContent;
          sourceDocument.mimeType = MIME_TYPE;
        });
      });

      after(async () => {
        await Promise.all([
          archivist.recorder.snapshotsRepository.removeAll(),
          archivist.recorder.versionsRepository.removeAll(),
        ]);
      });

      context('while a tracking-results run is in progress', () => {
        before(() => {
          archivist.trackingResults = { currentRunId: RUN_ID }; // Faked at the boundary: only the run identity matters to the records
        });

        after(() => {
          delete archivist.trackingResults;
        });

        it('ties the snapshot to the run through its metadata', async () => {
          const snapshot = await archivist.recordSnapshot(terms, terms.sourceDocuments[0]);

          expect(snapshot.metadata[RUN_ID_TRAILER_KEY]).to.equal(RUN_ID);
        });

        it('ties the version to the run through its metadata', async () => {
          const version = await archivist.recordVersion(terms, 'content');

          expect(version.metadata[RUN_ID_TRAILER_KEY]).to.equal(RUN_ID);
        });
      });

      context('without an active tracking-results run', () => {
        it('records no run id on the snapshot', async () => {
          const snapshot = await archivist.recordSnapshot(terms, terms.sourceDocuments[0]);

          expect(snapshot.metadata).to.not.have.property(RUN_ID_TRAILER_KEY);
        });

        it('records no run id on the version', async () => {
          const version = await archivist.recordVersion(terms, 'content');

          expect(version.metadata).to.not.have.property(RUN_ID_TRAILER_KEY);
        });
      });
    });

    context('when the collection has no id', () => {
      let archivist;
      let warnSpy;
      let createStub;

      before(async () => {
        createStub = sinon.stub(TrackingResults, 'create').rejects(new MissingCollectionIdError('Collection metadata "id" is required to record tracking-results.'));
        warnSpy = sinon.spy();
        archivist = new Archivist({
          recorderConfig: config.get('@opentermsarchive/engine.recorder'),
          fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
          trackingResultsConfig: config.get('@opentermsarchive/engine.tracking-results'),
        });
        archivist.on('warn', warnSpy);
        await archivist.initialize();
      });

      after(async () => {
        createStub.restore();
        await Promise.all([
          archivist.recorder.snapshotsRepository.removeAll(),
          archivist.recorder.versionsRepository.removeAll(),
        ]);
      });

      it('disables tracking-results and keeps tracking available', () => {
        expect(archivist.trackingResults).to.be.undefined;
        expect(warnSpy.args.map(([payload]) => payload.message).join('\n')).to.include('Tracking-results is disabled');
      });
    });
  });
});
