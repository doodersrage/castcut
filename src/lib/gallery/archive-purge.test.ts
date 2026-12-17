import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import type { CharacterRecord } from '../character/os';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { archivePictureUrls } from './archive-job-client';
import { archiveThenPurgeGalleryEntries } from './archive-purge';

function entry(id: string, favorite = false): ComfyGalleryEntry {
  return {
    id,
    queuedAt: 1,
    favorite,
    promptId: `p-${id}`,
    prompt: 'test',
    status: 'completed',
    comfyUrl: 'http://127.0.0.1:8188',
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  };
}

/** The pictures the server says these had when the ZIP was started: what `entry` gives them. */
const pictures = (...ids: string[]) =>
  Object.fromEntries(ids.map(id => [id, archivePictureUrls(entry(id).images)]));
/** Nothing changed since, and the user has the ZIP. */
const saved = (...entries: ComfyGalleryEntry[]) => ({
  readCurrent: () => ({ entries, characters: [] }),
  confirmSaved: async () => true,
});

describe('archiveThenPurgeGalleryEntries (server job client)', () => {
  it('skips when only protected entries remain', async () => {
    const characters: CharacterRecord[] = [
      {
        id: 'char-1',
        name: 'Rin',
        version: 1,
        updatedAt: 1,
        activeLookId: 'look-1',
        looks: [{ id: 'look-1', name: 'Main', createdAt: 1 }],
      },
    ];
    const removeEntries = mock.fn();
    const result = await archiveThenPurgeGalleryEntries([entry('fav', true)], {
      ...saved(entry('a'), entry('b'), entry('fav', true)),
      removeEntries,
      characters,
    });
    assert.equal(result.skipped, true);
    assert.equal(result.purged, 0);
    assert.equal(result.kept, 1);
    assert.equal(removeEntries.mock.callCount(), 0);
  });

  it('refuses purge when archive reports zero images', async () => {
    const removeEntries = mock.fn();
    const result = await archiveThenPurgeGalleryEntries([entry('a'), entry('b')], {
      ...saved(entry('a'), entry('b'), entry('fav', true)),
      removeEntries,
      characters: [],
      startArchive: async () => ({ jobId: 'job1' }),
      pollArchive: async () => ({
        jobId: 'job1',
        status: 'ready',
        phase: 'ready',
        progress: 1,
        processed: 2,
        total: 2,
        imageCount: 0,
        message: 'Ready',
      }),
      downloadArchive: async () => {
        throw new Error('should not download');
      },
    });
    assert.equal(result.skipped, true);
    assert.equal(result.purged, 0);
    assert.match(result.message, /no images/i);
    assert.equal(removeEntries.mock.callCount(), 0);
  });

  it('downloads then purges after a successful server archive', async () => {
    const removeEntries = mock.fn();
    const downloaded = mock.fn(async () => undefined);
    const result = await archiveThenPurgeGalleryEntries(
      [entry('a'), entry('b'), entry('fav', true)],
      {
        ...saved(entry('a'), entry('b'), entry('fav', true)),
        removeEntries,
        characters: [],
        startArchive: async descriptors => {
          assert.equal(descriptors.length, 2);
          return { jobId: 'abc123' };
        },
        pollArchive: async () => ({
          jobId: 'abc123',
          status: 'ready',
          phase: 'ready',
          progress: 1,
          processed: 2,
          total: 2,
          imageCount: 2,
          message: 'Ready',
          purgeIds: ['a', 'b', 'fav'],
          purgePictures: pictures('a', 'b', 'fav'),
          downloadName: 'test-archive',
        }),
        downloadArchive: downloaded,
      }
    );
    assert.equal(result.skipped, false);
    assert.equal(result.purged, 2);
    assert.equal(result.zipCount, 1);
    assert.equal(downloaded.mock.callCount(), 1);
    assert.equal(removeEntries.mock.callCount(), 1);
    assert.deepEqual(removeEntries.mock.calls[0]?.arguments[0], ['a', 'b']);
  });

  const readyJob = (over: { purgeIds?: string[]; leftOutIds?: string[]; leftOutMessage?: string }) => ({
    jobId: 'job2',
    status: 'ready',
    phase: 'ready',
    progress: 1,
    processed: 2,
    total: 2,
    imageCount: 2,
    message: 'Ready',
    purgePictures: pictures('a', 'b', 'fav'),
    ...over,
  });

  async function purgeWith(over: Parameters<typeof readyJob>[0]) {
    const removed: string[] = [];
    const result = await archiveThenPurgeGalleryEntries([entry('a'), entry('b'), entry('fav', true)], {
      ...saved(entry('a'), entry('b'), entry('fav', true)),
      removeEntries: ids => void removed.push(...ids),
      characters: [],
      startArchive: async () => ({ jobId: 'job2' }),
      pollArchive: async () => readyJob(over),
      downloadArchive: async () => undefined,
    });
    return { removed, result };
  }

  it('keeps what the server left out, and says how many and why', async () => {
    const { removed, result } = await purgeWith({
      purgeIds: ['a'],
      leftOutIds: ['b'],
      leftOutMessage: '1 take kept in the Gallery: a reason.',
    });
    assert.deepEqual(removed, ['a']);
    assert.equal(result.purged, 1);
    assert.equal(result.kept, 2);
    assert.match(
      result.message,
      /then purged 1; 2 kept\. 1 kept: favorites, rated takes, Cast look plates or renders in use\. 1 take kept in the Gallery: a reason\.$/
    );
  });

  it('removes only ids in both lists', async () => {
    const { removed, result } = await purgeWith({ purgeIds: ['b', 'fav', 'other'] });
    assert.deepEqual(removed, ['b']);
    assert.match(result.message, /1 kept: the server didn’t confirm it is all in the ZIP\.$/);
  });

  it('removes nothing when the server doesn’t say what is in the ZIP', async () => {
    const { removed, result } = await purgeWith({});
    assert.deepEqual(removed, []);
    assert.equal(result.purged, 0);
    assert.match(result.message, /2 kept: the server didn’t confirm they are all in the ZIP\.$/);
  });

  it('does not purge when the archive job errors', async () => {
    const removeEntries = mock.fn();
    await assert.rejects(
      () =>
        archiveThenPurgeGalleryEntries([entry('a')], {
          ...saved(entry('a'), entry('b'), entry('fav', true)),
          removeEntries,
          characters: [],
          startArchive: async () => ({ jobId: 'err1' }),
          pollArchive: async () => {
            throw new Error('Archive failed (no images fetched)');
          },
        }),
      /no images fetched/i
    );
    assert.equal(removeEntries.mock.callCount(), 0);
  });

  it('purges without archiving via purgeGalleryRestOnly', async () => {
    const removeEntries = mock.fn();
    const { purgeGalleryRestOnly } = await import('./archive-purge');
    const result = purgeGalleryRestOnly([entry('a'), entry('b'), entry('fav', true)], {
      removeEntries,
      characters: [],
    });
    assert.equal(result.skipped, false);
    assert.equal(result.purged, 2);
    assert.equal(result.zipCount, 0);
    assert.deepEqual(removeEntries.mock.calls[0]?.arguments[0], ['a', 'b']);
  });

  it('resumes download + purge from a pending job', async () => {
    const storage = new Map<string, string>();
    const sessionStorageMock = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    };
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: sessionStorageMock,
      configurable: true,
    });

    const {
      writePendingArchivePurge,
      resumePendingArchivePurge,
      readPendingArchivePurge,
      PENDING_ARCHIVE_PURGE_KEY,
    } = await import('./archive-purge');

    writePendingArchivePurge({
      jobId: 'resume1',
      purgeIds: ['a', 'b'],
      keptCount: 1,
      downloadName: 'resume-archive',
      startedAt: Date.now(),
    });
    assert.ok(readPendingArchivePurge());

    const removeEntries = mock.fn();
    const downloaded = mock.fn(async () => undefined);
    const result = await resumePendingArchivePurge({
      ...saved(entry('a'), entry('b'), entry('fav', true)),
      removeEntries,
      remainingEntryIds: ['a', 'b', 'fav'],
      pollArchive: async () => ({
        jobId: 'resume1',
        status: 'downloaded',
        phase: 'downloaded',
        progress: 1,
        processed: 2,
        total: 2,
        imageCount: 2,
        message: 'Downloaded',
        purgeIds: ['a', 'b'],
        purgePictures: pictures('a', 'b'),
        downloadName: 'resume-archive',
      }),
      downloadArchive: downloaded,
    });
    assert.ok(result);
    assert.equal(result.purged, 2);
    assert.match(result.message, /Resumed/i);
    assert.equal(downloaded.mock.callCount(), 1);
    assert.deepEqual(removeEntries.mock.calls[0]?.arguments[0], ['a', 'b']);
    assert.equal(sessionStorageMock.getItem(PENDING_ARCHIVE_PURGE_KEY), null);
  });
});

describe('gallery-archive-job disk staging', () => {
  let previousDataDir: string | undefined;
  let tempDir: string;

  before(() => {
    previousDataDir = process.env.PROMPT_DATA_DIR;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-job-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });

  after(() => {
    if (previousDataDir === undefined) {
      delete process.env.PROMPT_DATA_DIR;
    } else {
      process.env.PROMPT_DATA_DIR = previousDataDir;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates job json and runs to ready for sidecar-only entries', async () => {
    const { createGalleryArchiveJob, runGalleryArchiveJob, readGalleryArchiveJob } =
      await import('./archive-job');

    const job = createGalleryArchiveJob({ ownerId: '_global', total: 1 });
    assert.equal(job.status, 'queued');
    assert.ok(fs.existsSync(path.join(tempDir, 'gallery-archive-jobs', job.id, 'job.json')));

    await runGalleryArchiveJob(job.id, [
      {
        id: 'e1',
        promptId: 'prompt1',
        status: 'pending',
        comfyUrl: 'http://127.0.0.1:8188',
        images: [],
      },
    ]);

    const done = readGalleryArchiveJob(job.id);
    assert.ok(done);
    assert.equal(done.status, 'ready');
    assert.ok(fs.existsSync(path.join(tempDir, 'gallery-archive-jobs', job.id, 'archive.zip')));
  });
});
