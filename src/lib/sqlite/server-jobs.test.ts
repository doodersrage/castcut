import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb, getStudioDb, studioDbVersion, STUDIO_DB_VERSION } from './studio-db';
import {
  forgetJournaledServerJob,
  journalServerJob,
  readJournaledServerJob,
  restartServerJobsForTest,
  SERVER_JOB_KEEP_MS,
  SERVER_JOB_RESTARTED_ERROR,
} from './server-jobs';
import { cancelClipJob, getClipJob, resetClipJobsForTest, startClipJob } from '../clip/clip-jobs-server';

const waitFor = async (check: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

describe('the server’s long jobs, recorded (stage 1: jobs survive a restart)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-server-jobs-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    resetClipJobsForTest();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('is a new table at the next schema version', () => {
    assert.equal(studioDbVersion(getStudioDb()), STUDIO_DB_VERSION);
    assert.ok(STUDIO_DB_VERSION >= 7);
    const table = getStudioDb()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'server_jobs'")
      .get();
    assert.ok(table);
  });

  it('a finished job reads as it finished, also after a restart', () => {
    journalServerJob('clip', { id: 'a', status: 'completed', url: '/view?filename=a.mp4' });
    restartServerJobsForTest();
    assert.deepEqual(readJournaledServerJob('clip', 'a'), {
      id: 'a',
      status: 'completed',
      url: '/view?filename=a.mp4',
    });
  });

  it('one still running when the server stopped reads as stopped by the restart', () => {
    journalServerJob('extend', { id: 'b', status: 'running', done: 1, total: 3 });
    // The same process: still running (it is read from memory then, but the record agrees).
    assert.equal(readJournaledServerJob('extend', 'b')?.status, 'running');
    restartServerJobsForTest();
    const after = readJournaledServerJob('extend', 'b');
    assert.equal(after?.status, 'error');
    assert.equal(after?.error, SERVER_JOB_RESTARTED_ERROR);
    // A queued film too.
    journalServerJob('film', { id: 'c', status: 'queued' });
    restartServerJobsForTest();
    assert.equal(readJournaledServerJob('film', 'c')?.status, 'error');
  });

  it('keeps each kind apart, and forgets on request', () => {
    journalServerJob('clip', { id: 'same', status: 'completed' });
    assert.equal(readJournaledServerJob('film', 'same'), null);
    forgetJournaledServerJob('clip', 'same');
    assert.equal(readJournaledServerJob('clip', 'same'), null);
  });

  it('drops rows older than a week as new ones are written', () => {
    const now = Date.now() + 2 * 60 * 60 * 1000;
    journalServerJob('clip', { id: 'old', status: 'completed' }, now - SERVER_JOB_KEEP_MS - 1);
    journalServerJob('clip', { id: 'new', status: 'completed' }, now);
    assert.equal(readJournaledServerJob('clip', 'old'), null);
    assert.ok(readJournaledServerJob('clip', 'new'));
  });

  it('records nothing and finds nothing without server storage, as before', () => {
    delete process.env.PROMPT_DATA_DIR;
    journalServerJob('clip', { id: 'x', status: 'completed' });
    assert.equal(readJournaledServerJob('clip', 'x'), null);
  });

  it('a clip job’s clip is still there after a restart, and a cut-off one says why', async () => {
    const done = startClipJob('finish', async () => '/view?filename=done.mp4')!;
    await waitFor(() => getClipJob(done.id)?.status === 'completed');
    let release = () => undefined as void;
    const hanging = startClipJob(
      'upscale',
      () => new Promise<string>(resolve => (release = () => resolve('/late.png')))
    )!;
    // The restart: memory is gone, the process is a new one.
    resetClipJobsForTest();
    restartServerJobsForTest();
    assert.equal(getClipJob(done.id)?.status, 'completed');
    assert.equal(getClipJob(done.id)?.url, '/view?filename=done.mp4');
    assert.equal(getClipJob(hanging.id)?.status, 'error');
    assert.equal(getClipJob(hanging.id)?.error, SERVER_JOB_RESTARTED_ERROR);
    release();
  });

  it('a cancelled clip job stays cancelled after a restart', () => {
    const job = startClipJob('finish', () => new Promise<string>(() => undefined))!;
    cancelClipJob(job.id);
    resetClipJobsForTest();
    restartServerJobsForTest();
    assert.equal(getClipJob(job.id)?.status, 'cancelled');
  });
});
