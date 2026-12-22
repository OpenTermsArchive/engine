import { createRequire } from 'module';

import config from 'config';
import { Cron } from 'croner';
import cronstrue from 'cronstrue';

import { getCollection } from './archivist/collection/index.js';
import Archivist from './archivist/index.js';
import { warnAboutLeftoverPublishingSettings } from './dataset/publishing-leftovers.js';
import logger from './logger/index.js';

const require = createRequire(import.meta.url);
const { version: PACKAGE_VERSION } = require('../package.json');

async function initialize(services, { trackingResultsConfig } = {}) {
  const archivist = new Archivist({
    recorderConfig: config.get('@opentermsarchive/engine.recorder'),
    fetcherConfig: config.get('@opentermsarchive/engine.fetcher'),
    trackingResultsConfig,
  });

  archivist.attach(logger);

  await archivist.initialize();

  const collection = await getCollection();
  const collectionName = collection?.name ? ` with ${collection.name} collection` : '';

  logger.info(`Start engine v${PACKAGE_VERSION}${collectionName}\n`);

  if (services?.length) {
    services = [...new Set(services)].filter(serviceId => { // Deduplicated so that a service ID given twice is not tracked twice in the same run
      const isServiceDeclared = archivist.services[serviceId];

      if (!isServiceDeclared) {
        logger.warn(`Parameter "${serviceId}" was interpreted as a service ID to update, but no matching declaration was found; it will be ignored`);
      }

      return isServiceDeclared;
    });
  }

  return { archivist, services };
}

export default async function track({ services, types, schedule }) {
  const { archivist, services: filteredServices } = await initialize(services, { trackingResultsConfig: config.get('@opentermsarchive/engine.tracking-results') });

  if (config.has('@opentermsarchive/engine.reporter')) { // Issues reporting moved to its own module, so a configuration left in place would silently stop reporting
    const legacyFormatHint = config.has('@opentermsarchive/engine.reporter.githubIssues') ? ', replacing its legacy "githubIssues" entry with "type": "github" next to the same "repositories"' : '';

    logger.warn(`The "reporter" configuration is no longer used by the engine; move it to the "@opentermsarchive/issue-reporter" key${legacyFormatHint} and run the @opentermsarchive/issue-reporter module alongside the engine, see https://github.com/OpenTermsArchive/issue-reporter`);
  }

  warnAboutLeftoverPublishingSettings();

  // Technical upgrade pass: apply changes from engine, dependency, or declaration upgrades.
  // This regenerates versions from existing snapshots with updated extraction logic.
  // For terms with combined source documents, if a new document was added to the declaration, it will be fetched and combined with existing snapshots to regenerate the complete version.
  // All versions from this pass are labeled as technical upgrades to avoid false notifications about content changes.
  await archivist.applyTechnicalUpgrades({ services: filteredServices, types });

  if (!schedule) {
    await archivist.track({ services: filteredServices, types });

    return;
  }

  const trackingSchedule = config.get('@opentermsarchive/engine.trackingSchedule');
  const humanReadableSchedule = cronstrue.toString(trackingSchedule);

  logger.info('The scheduler is running…');
  logger.info(`Terms will be tracked ${humanReadableSchedule.toLowerCase()} in the timezone of this machine`);

  new Cron( // eslint-disable-line no-new
    trackingSchedule,
    { protect: job => logger.warn(`Tracking scheduled at ${new Date().toISOString()} were blocked by an unfinished tracking started at ${job.currentRun().toISOString()}`) },
    () => archivist.track({ services: filteredServices, types }),
  );
}

export async function applyTechnicalUpgrades({ services, types }) {
  const { archivist, services: filteredServices } = await initialize(services); // Without tracking-results, as technical upgrades never record any

  await archivist.applyTechnicalUpgrades({ services: filteredServices, types });
}
