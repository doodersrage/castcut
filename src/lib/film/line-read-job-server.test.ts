import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { readServerLines } from '../sqlite/read-lines';
import { readServerNotices } from '../sqlite/server-notices';
import { restartServerJobsForTest } from '../sqlite/server-jobs';
import {
  getLineReadJob,
  linesToReadFrom,
  resetLineReadJobsForTest,
  resumeLineReadJobs,
  setLineReaderForTest,
  startLineReadJob,
  type LineReadInput,
} from './line-read-job-server';

const waitFor = async (check: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const line = (n: number) => ({
  key: `sline2:cast:1::calm:Line ${n}.`,
  secsKey: `secs:sline2:cast:1::calm:Line ${n}.`,
  input: { line: `Line ${n}.`, speaker: 'woman' as const, seed: 1, inScene: true },
});

describe('Cut’s lines read by the server (stage 1, narration lines)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  let asked: LineReadInput[] = [];
  let reading = 0;
  let most = 0;
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-line-read-job-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    asked = [];
    reading = 0;
    most = 0;
    setLineReaderForTest(async input => {
      asked.push(input);
      reading += 1;
      most = Math.max(most, reading);
      await new Promise(resolve => setTimeout(resolve, 5));
      reading -= 1;
      if (input.line === 'Broken.') throw new Error('The voice engine is not running.');
      return { url: `/read/${input.line}.wav`, seconds: 1.5 };
    });
  });
  afterEach(() => {
    setLineReaderForTest(null);
    resetLineReadJobsForTest();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads each line one at a time, with what the page sent, and keeps it under its key', async () => {
    const job = startLineReadJob({ lines: [line(1), line(2)], label: 'Rae’s episode', owner: null });
    await waitFor(() => getLineReadJob(job.id)?.status === 'completed');
    assert.deepEqual(asked, [line(1).input, line(2).input]);
    assert.equal(most, 1);
    const done = getLineReadJob(job.id)!;
    assert.equal(done.done, 2);
    assert.equal(done.read[line(1).key], '/read/Line 1..wav');
    assert.equal(done.read[line(1).secsKey], '1.5');
    assert.deepEqual(readServerLines(null, [line(2).key, line(2).secsKey]), {
      [line(2).key]: '/read/Line 2..wav',
      [line(2).secsKey]: '1.5',
    });
  });

  it('two jobs never read at once', async () => {
    const a = startLineReadJob({ lines: [line(1), line(2)], label: 'a', owner: null });
    const b = startLineReadJob({ lines: [line(3)], label: 'b', owner: null });
    await waitFor(
      () =>
        getLineReadJob(a.id)?.status === 'completed' && getLineReadJob(b.id)?.status === 'completed'
    );
    assert.equal(most, 1);
  });

  it('a line that fails is counted and left for the page; the rest are read', async () => {
    const broken = { key: 'narration:woman:Broken.', input: { line: 'Broken.', speaker: 'woman' as const } };
    const job = startLineReadJob({ lines: [broken, line(1)], label: 'x', owner: null });
    await waitFor(() => getLineReadJob(job.id)?.status !== 'running');
    const done = getLineReadJob(job.id)!;
    assert.equal(done.status, 'completed');
    assert.equal(done.failed, 1);
    assert.equal(done.read[broken.key], undefined);
    assert.ok(done.read[line(1).key]);
  });

  it('after a restart, carries on from the next line', async () => {
    let release: () => void = () => {};
    setLineReaderForTest(async input => {
      asked.push(input);
      if (input.line === 'Line 2.') await new Promise<void>(resolve => (release = resolve));
      return { url: `/read/${input.line}.wav` };
    });
    const job = startLineReadJob({ lines: [line(1), line(2), line(3)], label: 'x', owner: 'ann' });
    await waitFor(() => asked.length === 2);
    // The server stops while line 2 is being read.
    resetLineReadJobsForTest();
    restartServerJobsForTest();
    release();
    asked = [];
    setLineReaderForTest(async input => {
      asked.push(input);
      return { url: `/again/${input.line}.wav` };
    });
    assert.equal(resumeLineReadJobs(), 1);
    await waitFor(() => getLineReadJob(job.id)?.status === 'completed');
    assert.deepEqual(
      asked.map(input => input.line),
      ['Line 2.', 'Line 3.']
    );
    assert.equal(readServerLines('ann', [line(1).key])[line(1).key], '/read/Line 1..wav');
    assert.equal(readServerLines('ann', [line(3).key])[line(3).key], '/again/Line 3..wav');
  });

  it('says it is done with a notice only when no page is watching', async () => {
    const watched = startLineReadJob({ lines: [line(1)], label: 'Watched', owner: null });
    await waitFor(() => getLineReadJob(watched.id)?.status === 'completed');
    assert.equal(readServerNotices({ owner: null, sinceAt: 0 }).notices.length, 0);
    resetLineReadJobsForTest();
    restartServerJobsForTest();
    // Restarted: no page has asked since, so it says so when it is done.
    const left = startLineReadJob({ lines: [line(2)], label: 'x', owner: null });
    resetLineReadJobsForTest();
    restartServerJobsForTest();
    resumeLineReadJobs();
    await waitFor(() => readServerNotices({ owner: null, sinceAt: 0 }).notices.length === 1);
    const [notice] = readServerNotices({ owner: null, sinceAt: 0 }).notices;
    assert.equal(notice!.key, `lines:${left.id}`);
    assert.match(notice!.title, /The lines for x are read/);
    assert.equal(notice!.href, '/cut');
  });

  it('takes from a request only lines the narration route would read', () => {
    assert.deepEqual(
      linesToReadFrom([
        { key: 'k1', input: { line: 'Hi.', speaker: 'man', seed: 4, voiceSample: '../etc/passwd' } },
        { key: '', input: { line: 'No key.' } },
        { key: 'k2', input: { line: '  ' } },
        { key: 'k3', secsKey: 7, input: { line: 'Yes.', delivery: 'warm', inScene: true } },
        'junk',
      ]),
      [
        { key: 'k1', input: { line: 'Hi.', speaker: 'man', seed: 4 } },
        { key: 'k3', input: { line: 'Yes.', speaker: 'woman', inScene: true, delivery: 'warm' } },
      ]
    );
  });

  it('a line another job read meanwhile is not read again', async () => {
    const first = startLineReadJob({ lines: [line(1), line(2)], label: 'ahead', owner: null, quiet: true });
    const second = startLineReadJob({ lines: [line(2), line(3)], label: 'Rae’s episode', owner: null });
    await waitFor(() => getLineReadJob(second.id)?.status === 'completed');
    assert.equal(getLineReadJob(first.id)?.status, 'completed');
    // Line 2 read once (by the first), taken as it is by the second.
    assert.deepEqual(
      asked.map(input => input.line),
      ['Line 1.', 'Line 2.', 'Line 3.']
    );
    assert.equal(getLineReadJob(second.id)!.read[line(2).key], '/read/Line 2..wav');
    assert.equal(getLineReadJob(second.id)!.done, 2);
  });

  it('a quiet job (reading ahead for a cut) leaves no notice, even resumed with no page asking', async () => {
    const quiet = startLineReadJob({ lines: [line(7)], label: 'x', owner: null, quiet: true });
    resetLineReadJobsForTest();
    restartServerJobsForTest();
    resumeLineReadJobs();
    await waitFor(() => getLineReadJob(quiet.id)?.status === 'completed');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(readServerNotices({ owner: null, sinceAt: 0 }).notices.length, 0);
  });

  it('a line kept before the job started is read again when asked (a read too short)', async () => {
    const before = startLineReadJob({ lines: [line(5)], label: 'x', owner: null });
    await waitFor(() => getLineReadJob(before.id)?.status === 'completed');
    await new Promise(resolve => setTimeout(resolve, 2));
    const again = startLineReadJob({ lines: [line(5)], label: 'x', owner: null });
    await waitFor(() => getLineReadJob(again.id)?.status === 'completed');
    assert.deepEqual(
      asked.map(input => input.line),
      ['Line 5.', 'Line 5.']
    );
  });

  it('quiet read-ahead job refused: does not post a second lines: notice (#997)', async () => {
    const prevAuth = process.env.PROMPT_AUTH_ENABLED;
    process.env.PROMPT_AUTH_ENABLED = 'true';
    try {
      const job = startLineReadJob({ lines: [line(6)], label: 'x', owner: null, quiet: true });
      await waitFor(() => getLineReadJob(job.id)?.status === 'error');
      assert.match(getLineReadJob(job.id)?.error ?? '', /^Not read: /);
      const notices = readServerNotices({ owner: null, admin: true, sinceAt: 0 }).notices;
      assert.deepEqual(
        notices.filter(n => n.key === `lines:${job.id}`),
        []
      );
    } finally {
      if (prevAuth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
      else process.env.PROMPT_AUTH_ENABLED = prevAuth;
    }
  });

  it('refused before first line says "Not read"; refused partway says "The rest were not read" (#997)', async () => {
    const prevAuth = process.env.PROMPT_AUTH_ENABLED;
    process.env.PROMPT_AUTH_ENABLED = 'true';
    try {
      // 0 lines read before refusal.
      const beforeFirst = startLineReadJob({ lines: [line(10), line(11)], label: 'A', owner: null });
      await waitFor(() => getLineReadJob(beforeFirst.id)?.status === 'error');
      assert.match(getLineReadJob(beforeFirst.id)?.error ?? '', /^Not read: /);
      const n0 = readServerNotices({ owner: null, admin: true, sinceAt: 0 }).notices.find(
        n => n.key === `lines:${beforeFirst.id}`
      );
      assert.equal(n0?.title, 'Lines for A were not read');

      // 1 line read before refusal (simulate sign-in turned on mid-job).
      process.env.PROMPT_AUTH_ENABLED = 'false';
      setLineReaderForTest(async () => {
        process.env.PROMPT_AUTH_ENABLED = 'true';
        return { url: '/a.wav' };
      });
      const partway = startLineReadJob({ lines: [line(12), line(13)], label: 'B', owner: null });
      await waitFor(() => getLineReadJob(partway.id)?.status === 'error');
      assert.match(getLineReadJob(partway.id)?.error ?? '', /^The rest were not read: /);
      const n1 = readServerNotices({ owner: null, admin: true, sinceAt: 0 }).notices.find(
        n => n.key === `lines:${partway.id}`
      );
      assert.equal(n1?.title, 'The rest of the lines for B were not read');
    } finally {
      if (prevAuth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
      else process.env.PROMPT_AUTH_ENABLED = prevAuth;
    }
  });
});
