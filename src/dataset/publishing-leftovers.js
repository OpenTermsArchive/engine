import config from 'config';

import logger from '../logger/index.js';

const PUBLISHING_ENVIRONMENT_VARIABLES = [ 'OTA_ENGINE_GITHUB_TOKEN', 'OTA_ENGINE_GITLAB_RELEASES_TOKEN', 'OTA_ENGINE_DATAGOUV_API_KEY' ];
const PUBLISHING_CONFIGURATION_ENTRIES = [ 'datagouv', 'apiBaseURL' ];

export function findLeftoverPublishingSettings({ env, datasetConfig = {} }) {
  return [
    ...PUBLISHING_ENVIRONMENT_VARIABLES.filter(variable => env[variable]),
    ...PUBLISHING_CONFIGURATION_ENTRIES.filter(entry => entry in datasetConfig).map(entry => `dataset.${entry}`),
  ];
}

export function warnAboutLeftoverPublishingSettings() { // Publishing datasets moved to its own module, so settings left in place would silently stop publishing
  const leftovers = findLeftoverPublishingSettings({ env: process.env, datasetConfig: config.get('@opentermsarchive/engine.dataset') });

  if (!leftovers.length) {
    return;
  }

  logger.warn(`The ${leftovers.map(leftover => `"${leftover}"`).join(', ')} dataset publishing settings are no longer used by the engine; move them to the configuration and environment variables of the @opentermsarchive/dataset-publisher module and run it alongside the engine, see https://github.com/OpenTermsArchive/dataset-publisher`);
}
