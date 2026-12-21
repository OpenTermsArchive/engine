import { expect } from 'chai';

import { findLeftoverPublishingSettings } from './publishing-leftovers.js';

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

    context('when several publishing settings remain', () => {
      it('returns all of them', () => {
        expect(findLeftoverPublishingSettings({
          env: { OTA_ENGINE_GITHUB_TOKEN: 'secret', OTA_ENGINE_DATAGOUV_API_KEY: 'secret' },
          datasetConfig: { datagouv: { datasetId: 'id' }, apiBaseURL: 'https://gitlab.example.test/api/v4' },
        })).to.deep.equal([ 'OTA_ENGINE_GITHUB_TOKEN', 'OTA_ENGINE_DATAGOUV_API_KEY', 'dataset.datagouv', 'dataset.apiBaseURL' ]);
      });
    });
  });
});
