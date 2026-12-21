#! /usr/bin/env node
import './env.js';

import { Option, program } from 'commander';
import config from 'config';
import { Cron } from 'croner';
import cronstrue from 'cronstrue';

import { release } from '../scripts/dataset/index.js';
import { warnAboutLeftoverPublishingSettings } from '../src/dataset/publishing-leftovers.js';
import logger from '../src/logger/index.js';

program
  .name('ota dataset')
  .description('Export the versions dataset into a ZIP file stored locally')
  .option('-f, --file <filename>', 'file name of the generated dataset')
  .option('--schedule', 'schedule automatic dataset generation')
  .addOption(new Option('-p, --publish').hideHelp()); // Still accepted, as rejecting it as unknown would also stop the generation of collections that still pass it

const { schedule, publish, file: fileName } = program.parse().opts();

const options = { fileName };

warnAboutLeftoverPublishingSettings({ publish });

if (!schedule) {
  await release(options);
} else {
  const trackingSchedule = config.get('@opentermsarchive/engine.dataset.publishingSchedule');
  const humanReadableSchedule = cronstrue.toString(trackingSchedule);

  logger.info('The scheduler is running…');
  logger.info(`Dataset will be generated ${humanReadableSchedule.toLowerCase()} in the timezone of this machine`);

  new Cron(trackingSchedule, { catch: error => logger.error(`Dataset release failed: ${error.stack}`) }, () => release(options)); // eslint-disable-line no-new
}
