import { expect } from 'chai';

import { findLeftoverPublishingSettings, leftoverPublishingSettingsWarning } from './publishing-leftovers.js';

describe('Dataset publishing leftovers', () => {
  describe('#findLeftoverPublishingSettings', () => {
    context('when no publishing setting remains', () => {
      it('returns an empty list', () => {
        expect(findLeftoverPublishingSettings({
          env: { OTA_ENGINE_SMTP_PASSWORD: 'password' },
          datasetConfig: { title: 'sandbox', versionsRepositoryURL: 'https://github.com/OpenTermsArchive/sandbox-versions' },
        })).to.be.empty;
      });
    });

    context('when there is no dataset configuration', () => {
      it('returns an empty list', () => {
        expect(findLeftoverPublishingSettings({ env: {} })).to.be.empty;
      });
    });

    [ 'OTA_ENGINE_GITHUB_TOKEN', 'OTA_ENGINE_GITLAB_RELEASES_TOKEN', 'OTA_ENGINE_DATAGOUV_API_KEY' ].forEach(variable => {
      context(`when the ${variable} environment variable is defined`, () => {
        it('returns the variable', () => {
          expect(findLeftoverPublishingSettings({ env: { [variable]: 'secret' }, datasetConfig: {} })).to.deep.equal([variable]);
        });
      });

      context(`when the ${variable} environment variable is empty`, () => {
        it('returns an empty list', () => {
          expect(findLeftoverPublishingSettings({ env: { [variable]: '' }, datasetConfig: {} })).to.be.empty;
        });
      });
    });

    [ 'datagouv', 'apiBaseURL' ].forEach(entry => {
      context(`when the dataset configuration has a "${entry}" entry`, () => {
        it('returns the entry', () => {
          expect(findLeftoverPublishingSettings({ env: {}, datasetConfig: { [entry]: {} } })).to.deep.equal([`dataset.${entry}`]);
        });
      });
    });

    context('when the dataset configuration has a "publishingSchedule" entry', () => {
      it('returns the entry', () => {
        expect(findLeftoverPublishingSettings({ env: {}, datasetConfig: { publishingSchedule: '30 8 * * MON' } })).to.deep.equal(['dataset.publishingSchedule']);
      });
    });

    context('when the --publish option is given', () => {
      it('returns the option', () => {
        expect(findLeftoverPublishingSettings({ env: {}, datasetConfig: {}, options: { publish: true } })).to.deep.equal(['--publish']);
      });
    });

    context('when several publishing settings remain', () => {
      it('returns all of them', () => {
        expect(findLeftoverPublishingSettings({
          env: { OTA_ENGINE_GITHUB_TOKEN: 'secret', OTA_ENGINE_DATAGOUV_API_KEY: 'secret' },
          datasetConfig: { datagouv: { datasetId: 'id' }, apiBaseURL: 'https://gitlab.example.test/api/v4' },
          options: { publish: true },
        })).to.deep.equal([ '--publish', 'OTA_ENGINE_GITHUB_TOKEN', 'OTA_ENGINE_DATAGOUV_API_KEY', 'dataset.datagouv', 'dataset.apiBaseURL' ]);
      });
    });
  });

  describe('#leftoverPublishingSettingsWarning', () => {
    context('when only the --publish option remains', () => {
      let warning;

      before(() => {
        warning = leftoverPublishingSettingsWarning(['--publish']);
      });

      it('asks to remove the option from the dataset:schedule script', () => {
        expect(warning).to.include('remove the "--publish" option from the "dataset:schedule" script');
      });

      it('does not ask to move any setting', () => {
        expect(warning).not.to.include('configuration and environment variables');
      });

      it('points to the dataset publisher module', () => {
        expect(warning).to.include('https://github.com/OpenTermsArchive/dataset-publisher');
      });
    });

    context('when only settings remain', () => {
      let warning;

      before(() => {
        warning = leftoverPublishingSettingsWarning([ 'OTA_ENGINE_GITHUB_TOKEN', 'dataset.datagouv' ]);
      });

      it('asks to move the settings to the module', () => {
        expect(warning).to.include('move "OTA_ENGINE_GITHUB_TOKEN", "dataset.datagouv" to the configuration and environment variables of the module');
      });

      it('does not mention the --publish option', () => {
        expect(warning).not.to.include('--publish');
      });

      it('points to the dataset publisher module', () => {
        expect(warning).to.include('https://github.com/OpenTermsArchive/dataset-publisher');
      });
    });

    context('when only the "publishingSchedule" entry remains', () => {
      let warning;

      before(() => {
        warning = leftoverPublishingSettingsWarning(['dataset.publishingSchedule']);
      });

      it('asks to rename it to "exportSchedule"', () => {
        expect(warning).to.include('rename "dataset.publishingSchedule" to "dataset.exportSchedule"');
      });

      it('does not ask to move it to the module', () => {
        expect(warning).not.to.include('configuration and environment variables');
      });
    });

    context('when both the --publish option and settings remain', () => {
      it('asks to remove the option and to move the settings', () => {
        const warning = leftoverPublishingSettingsWarning([ '--publish', 'OTA_ENGINE_GITHUB_TOKEN' ]);

        expect(warning).to.include('remove the "--publish" option from the "dataset:schedule" script').and.to.include('move "OTA_ENGINE_GITHUB_TOKEN" to the configuration and environment variables of the module');
      });
    });
  });
});
