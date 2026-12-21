import config from 'config';

import logger from '../logger/index.js';

const PUBLISH_OPTION = '--publish';
const PUBLISHING_ENVIRONMENT_VARIABLES = [ 'OTA_ENGINE_GITHUB_TOKEN', 'OTA_ENGINE_GITLAB_RELEASES_TOKEN', 'OTA_ENGINE_DATAGOUV_API_KEY' ];
const PUBLISHING_CONFIGURATION_ENTRIES = [ 'datagouv', 'apiBaseURL' ];
const RENAMED_CONFIGURATION_ENTRIES = { publishingSchedule: 'exportSchedule' };

export function findLeftoverPublishingSettings({ env, datasetConfig = {}, options = {} }) {
  return [
    ...options.publish ? [PUBLISH_OPTION] : [],
    ...PUBLISHING_ENVIRONMENT_VARIABLES.filter(variable => env[variable]),
    ...[ ...PUBLISHING_CONFIGURATION_ENTRIES, ...Object.keys(RENAMED_CONFIGURATION_ENTRIES) ].filter(entry => entry in datasetConfig).map(entry => `dataset.${entry}`),
  ];
}

export function leftoverPublishingSettingsWarning(leftovers) {
  const renamedEntries = Object.keys(RENAMED_CONFIGURATION_ENTRIES).filter(entry => leftovers.includes(`dataset.${entry}`));
  const settings = leftovers.filter(leftover => leftover !== PUBLISH_OPTION && !renamedEntries.some(entry => leftover === `dataset.${entry}`));
  const actions = [];

  if (leftovers.includes(PUBLISH_OPTION)) {
    actions.push(`remove the "${PUBLISH_OPTION}" option from the "dataset:schedule" script of the collection`);
  }

  renamedEntries.forEach(entry => {
    actions.push(`rename "dataset.${entry}" to "dataset.${RENAMED_CONFIGURATION_ENTRIES[entry]}"`);
  });

  if (settings.length) {
    actions.push(`move ${settings.map(setting => `"${setting}"`).join(', ')} to the configuration and environment variables of the module`);
  }

  return `Publishing datasets moved from the engine to the @opentermsarchive/dataset-publisher module, so the dataset is only generated; ${actions.join(' and ')}, and run the module alongside the engine, see https://github.com/OpenTermsArchive/dataset-publisher`;
}

export function warnAboutLeftoverPublishingSettings(options) { // Publishing datasets moved to its own module, so settings left in place would silently stop publishing
  const leftovers = findLeftoverPublishingSettings({ env: process.env, datasetConfig: config.get('@opentermsarchive/engine.dataset'), options });

  if (!leftovers.length) {
    return;
  }

  logger.warn(leftoverPublishingSettingsWarning(leftovers));
}
