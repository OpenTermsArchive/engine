import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import config from 'config';
import dircompare from 'dir-compare';
import mime from 'mime';
import StreamZip from 'node-stream-zip';
import sinon from 'sinon';

import GitRepository from '../../../src/archivist/recorder/repositories/git/index.js';
import Version from '../../../src/archivist/recorder/version.js';
import { TEMPORARY_SUFFIX } from '../../../src/dataset/storage.js';

import generateArchive from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

use(chaiAsPromised);

const FIRST_SERVICE_PROVIDER_ID = 'ServiceA';
const SECOND_SERVICE_PROVIDER_ID = 'ServiceB';

const FIRST_TERMS_TYPE = 'Terms of Service';
const SECOND_TERMS_TYPE = 'Privacy Policy';

const FIRST_FETCH_DATE = '2021-01-01T11:27:00.000Z';
const SECOND_FETCH_DATE = '2021-01-11T11:32:47.000Z';
const THIRD_FETCH_DATE = '2022-01-06T11:32:47.000Z';
const FOURTH_FETCH_DATE = '2022-01-01T12:12:24.000Z';

const FIRST_CONTENT = 'First Content';
const SECOND_CONTENT = 'Second Content';

const SNAPSHOT_ID = '721ce4a63ad399ecbdb548a66d6d327e7bc97876';

const RELEASE_DATE = '2022-01-01T18:21:00.000Z';

describe('Export', () => {
  describe('#generateArchive', () => {
    const ARCHIVE_NAME = 'test-dataset';
    const ARCHIVE_PATH = path.resolve(__dirname, `./tmp/${ARCHIVE_NAME}.zip`);
    const TMP_PATH = path.resolve(__dirname, './tmp');
    const EXPECTED_DATASET_PATH = path.resolve(__dirname, './test/fixtures/dataset');

    let repository;
    let stats;
    let zip;

    before(async function () {
      this.timeout(10000);
      repository = new GitRepository({
        ...config.get('@opentermsarchive/engine.recorder.versions.storage.git'),
        path: path.resolve(__dirname, '../../../', config.get('@opentermsarchive/engine.recorder.versions.storage.git.path')),
      });

      await repository.initialize();

      await repository.save(new Version({
        serviceId: FIRST_SERVICE_PROVIDER_ID,
        termsType: FIRST_TERMS_TYPE,
        content: FIRST_CONTENT,
        fetchDate: FIRST_FETCH_DATE,
        snapshotId: SNAPSHOT_ID,
      }));

      await repository.save(new Version({
        serviceId: FIRST_SERVICE_PROVIDER_ID,
        termsType: FIRST_TERMS_TYPE,
        content: SECOND_CONTENT,
        fetchDate: SECOND_FETCH_DATE,
        snapshotId: SNAPSHOT_ID,
      }));

      await repository.save(new Version({
        serviceId: SECOND_SERVICE_PROVIDER_ID,
        termsType: FIRST_TERMS_TYPE,
        content: FIRST_CONTENT,
        fetchDate: THIRD_FETCH_DATE,
        snapshotId: SNAPSHOT_ID,
      }));

      await repository.save(new Version({
        serviceId: SECOND_SERVICE_PROVIDER_ID,
        termsType: SECOND_TERMS_TYPE,
        content: FIRST_CONTENT,
        fetchDate: FOURTH_FETCH_DATE,
        snapshotId: SNAPSHOT_ID,
      }));

      stats = await generateArchive({
        archivePath: ARCHIVE_PATH,
        releaseDate: new Date(RELEASE_DATE),
      });

      zip = new StreamZip.async({ file: ARCHIVE_PATH });
      await zip.extract('', TMP_PATH);
      await zip.close();
    });

    after(async () => {
      await fs.rm(TMP_PATH, { recursive: true });
      await repository.removeAll();
    });

    it('is an archive', () => {
      const mimeType = mime.getType(ARCHIVE_PATH);

      expect(mimeType).to.equal('application/zip');
    });

    it('has the proper contents', () => {
      expect(`${TMP_PATH}/${ARCHIVE_NAME}`).to.have.sameContentAs(EXPECTED_DATASET_PATH);
    });

    describe('returned stats', () => {
      it('counts the services', () => {
        expect(stats.servicesCount).to.equal(2);
      });

      it('counts the distinct terms', () => {
        expect(stats.termsCount).to.equal(3);
      });

      it('counts the versions', () => {
        expect(stats.versionsCount).to.equal(4);
      });

      it('exposes the first version date', () => {
        expect(stats.firstVersionDate).to.deep.equal(new Date(FIRST_FETCH_DATE));
      });

      it('exposes the last version date', () => {
        expect(stats.lastVersionDate).to.deep.equal(new Date(THIRD_FETCH_DATE));
      });

      it('exposes the archive size in bytes', async () => {
        expect(stats.size).to.equal((await fs.stat(ARCHIVE_PATH)).size);
      });

      it('exposes the archive SHA-256 checksum', async () => {
        expect(stats.sha256).to.equal(createHash('sha256').update(await fs.readFile(ARCHIVE_PATH)).digest('hex'));
      });
    });
  });

  context('when versions share a filename down to the second', () => {
    const TMP_PATH = path.resolve(__dirname, './tmp');
    const ARCHIVE_PATH = path.join(TMP_PATH, 'duplicates.zip');

    after(async () => {
      sinon.restore();
      await fs.rm(TMP_PATH, { recursive: true, force: true });
    });

    it('preserves every version on extraction and only suffixes duplicate paths', async () => {
      const version = { serviceId: FIRST_SERVICE_PROVIDER_ID, termsType: FIRST_TERMS_TYPE, fetchDate: new Date(FIRST_FETCH_DATE) };

      sinon.stub(GitRepository.prototype, 'iterate').returns([
        { ...version, content: FIRST_CONTENT },
        { ...version, termsType: SECOND_TERMS_TYPE, content: 'Other terms' },
        { ...version, content: SECOND_CONTENT },
        { ...version, fetchDate: new Date('2021-01-01T11:27:00.999Z'), content: 'Third content' },
      ]);

      const stats = await generateArchive({ archivePath: ARCHIVE_PATH, releaseDate: new Date(RELEASE_DATE) });
      const zip = new StreamZip.async({ file: ARCHIVE_PATH });

      try {
        await zip.extract('', TMP_PATH);
      } finally {
        await zip.close();
      }

      const servicePath = path.join(TMP_PATH, 'duplicates', FIRST_SERVICE_PROVIDER_ID);
      const read = (termsType, filename) => fs.readFile(path.join(servicePath, termsType, filename), 'utf8');

      expect(stats.versionsCount).to.equal(4);
      expect(await read(FIRST_TERMS_TYPE, '2021-01-01T11-27-00Z.md')).to.equal(FIRST_CONTENT);
      expect(await read(FIRST_TERMS_TYPE, '2021-01-01T11-27-00Z-2.md')).to.equal(SECOND_CONTENT);
      expect(await read(FIRST_TERMS_TYPE, '2021-01-01T11-27-00Z-3.md')).to.equal('Third content');
      expect(await read(SECOND_TERMS_TYPE, '2021-01-01T11-27-00Z.md')).to.equal('Other terms');
    });
  });

  context('when the generation fails', () => {
    const TMP_PATH = path.resolve(__dirname, './tmp');
    const FAILING_ARCHIVE_PATH = path.resolve(TMP_PATH, 'failing-dataset.zip');

    let error;

    before(async function () {
      this.timeout(10000);
      sinon.stub(GitRepository.prototype, 'iterate').throws(new Error('Repository failure'));

      try {
        await generateArchive({ archivePath: FAILING_ARCHIVE_PATH, releaseDate: new Date(RELEASE_DATE) });
      } catch (generationError) {
        error = generationError;
      }
    });

    after(async () => {
      sinon.restore();
      await fs.rm(TMP_PATH, { recursive: true, force: true });
    });

    it('rejects with the underlying error', () => {
      expect(error).to.be.an('error').with.property('message', 'Repository failure');
    });

    it('leaves no archive at the target path', async () => {
      await expect(fs.access(FAILING_ARCHIVE_PATH)).to.be.rejected;
    });

    it('leaves no temporary file', async () => {
      await expect(fs.access(`${FAILING_ARCHIVE_PATH}${TEMPORARY_SUFFIX}`)).to.be.rejected;
    });
  });
});

use(chai => {
  const { Assertion } = chai;

  Assertion.addMethod('sameContentAs', function (expectedContentPath) {
    const givenContentPath = this._obj;

    const result = dircompare.compareSync(givenContentPath, expectedContentPath, {
      excludeFilter: '.DS_Store',
      compareContent: true,
    });

    this.assert(
      result.same,
      generateFailureMessage(result),
      `expected ${givenContentPath} to have a different content as ${expectedContentPath}`,
    );

    function generateFailureMessage(result) {
      let message = `expected ${givenContentPath} to have the same content as ${expectedContentPath}

     There are ${result.differences} differences:\n`;

      result.diffSet.forEach(diff => {
        if (diff.state == 'equal') {
          return;
        }

        message += `     ${diff.reason} on file ${diff.name1} | ${diff.name2}\n`;
      });

      return message;
    }
  });
});
