import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb, getStudioDb } from '../sqlite/studio-db';
import { restartServerJobsForTest, SERVER_JOB_RESTARTED_ERROR } from '../sqlite/server-jobs';
import { readServerNotices } from '../sqlite/server-notices';
import { writeEpisodeScenes, type EpisodeScenesInput } from './episode-writer-run';
import {
  getWriterJob,
  keepWriterJob,
  latestWriterJob,
  resetWriterJobsForTest,
  resumeWriterJobs,
  setWriterPostForTest,
  startWriterJob,
  stopWriterJob,
  type WriterJob,
} from './writer-job-server';

const waitFor = async (check: () => boolean) => {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const outline = {
  title: 'The Letter',
  logline: 'A letter brings her home.',
  scenes: [1, 2, 3].map(n => ({
    heading: `INT. CAFÉ - DAY`,
    summary: `Beat ${n}`,
    who: ['Mara'],
  })),
};

const input = (over: Partial<EpisodeScenesInput> = {}): EpisodeScenesInput => ({
  base: { lead: 'Mara', cast: [], llmEnabled: true },
  outline,
  written: [],
  notes: [],
  bible: { people: 'Mara: quiet.', happened: [], open: 'The letter.' },
  seriesHappened: 0,
  checkScenes: false,
  editScenes: false,
  bestOfTwo: false,
  ...over,
});

/** A stand-in LLM: each scene and note from what it was asked; every body kept. */
function standIn(hold?: { index: number; until: Promise<void> }) {
  const bodies: Array<Record<string, unknown>> = [];
  const post = async <T>(body: Record<string, unknown>): Promise<T> => {
    bodies.push(body);
    if (body.step === 'scene') {
      const index = Number(body.index);
      if (hold && index === hold.index) await hold.until;
      return { text: `INT. CAFÉ - DAY\n\nMara reads line ${index + 1}.` } as T;
    }
    if (body.step === 'note') {
      return { text: `Happened ${String(body.scene).slice(-8)}`, open: 'Still the letter.' } as T;
    }
    throw new Error(`unexpected step ${String(body.step)}`);
  };
  return { post, bodies };
}

describe('the episode writer as a server job (stage 1: the writer off the page)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-writer-jobs-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    setWriterPostForTest(null);
    resetWriterJobsForTest();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('writes what the page would: the same steps asked, the same script and bible', async () => {
    const page = standIn();
    const onPage = await writeEpisodeScenes(input(), { post: page.post });
    const server = standIn();
    setWriterPostForTest(server.post);
    const started = startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: null });
    assert.ok(started);
    await waitFor(() => getWriterJob(started.id)?.status === 'completed');
    const job = getWriterJob(started.id)!;
    assert.deepEqual(server.bodies, page.bodies);
    assert.deepEqual(
      { written: job.written, notes: job.notes, bible: job.bible },
      { written: onPage.written, notes: onPage.notes, bible: onPage.bible }
    );
    assert.equal(job.written.length, 3);
  });

  it('carries on from the scenes already written', async () => {
    const server = standIn();
    setWriterPostForTest(server.post);
    const started = startWriterJob({
      input: input({ written: ['INT. CAFÉ - DAY\n\nKept.'], notes: ['Kept note'] }),
      castId: 'mara',
      sheet: {},
      owner: null,
    })!;
    await waitFor(() => getWriterJob(started.id)?.status === 'completed');
    assert.deepEqual(
      server.bodies.filter(body => body.step === 'scene').map(body => body.index),
      [1, 2]
    );
    assert.equal(getWriterJob(started.id)!.written[0], 'INT. CAFÉ - DAY\n\nKept.');
  });

  it('is recorded after every scene, and a restart carries on from the last one', async () => {
    let release = () => {};
    const until = new Promise<void>(resolve => (release = resolve));
    setWriterPostForTest(standIn({ index: 1, until }).post);
    const started = startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: 'u1' })!;
    await waitFor(() => (getWriterJob(started.id)?.written.length ?? 0) === 1);

    // The server stops: this process forgets the job; the record is what's left.
    resetWriterJobsForTest();
    restartServerJobsForTest();
    release();
    const second = standIn();
    setWriterPostForTest(second.post);
    assert.equal(resumeWriterJobs(), 1);
    await waitFor(() => getWriterJob(started.id)?.status === 'completed');
    assert.deepEqual(
      second.bodies.filter(body => body.step === 'scene').map(body => body.index),
      [1, 2]
    );
    assert.equal(resumeWriterJobs(), 0, 'once only');
  });

  it('never writes the LLM key the page sent, so that job waits for Carry on after a restart', async () => {
    let release = () => {};
    const until = new Promise<void>(resolve => (release = resolve));
    const held = standIn({ index: 0, until });
    setWriterPostForTest(held.post);
    const started = startWriterJob({
      input: input({ base: { lead: 'Mara', cast: [], llmApiKey: 'sk-secret-1234' } }),
      castId: 'mara',
      sheet: {},
      owner: null,
    })!;
    await waitFor(() => held.bodies.length === 1);
    assert.equal(held.bodies[0]!.llmApiKey, 'sk-secret-1234', 'used while held in memory');
    const rows = getStudioDb().prepare('SELECT json FROM server_jobs').all() as Array<{
      json: string;
    }>;
    assert.ok(rows.length >= 1);
    for (const row of rows) assert.ok(!row.json.includes('sk-secret'), 'never written');

    resetWriterJobsForTest();
    restartServerJobsForTest();
    release();
    assert.equal(resumeWriterJobs(), 0);
    const after = getWriterJob(started.id)!;
    assert.equal(after.status, 'error');
    assert.equal(after.error, SERVER_JOB_RESTARTED_ERROR);
    assert.ok(!JSON.stringify(after).includes('sk-secret'));
  });

  it('stops after the scene it is on, keeping what is written, without a notice', async () => {
    let release = () => {};
    const until = new Promise<void>(resolve => (release = resolve));
    setWriterPostForTest(standIn({ index: 1, until }).post);
    const started = startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: null })!;
    await waitFor(() => (getWriterJob(started.id)?.written.length ?? 0) === 1);
    stopWriterJob(started.id);
    release();
    await waitFor(() => getWriterJob(started.id)?.status === 'stopped');
    assert.equal(getWriterJob(started.id)!.written.length, 2);
    assert.equal(readServerNotices({ owner: null }).notices.length, 0);
  });

  it('says it is written, with a link that opens it on its Cast', async () => {
    setWriterPostForTest(standIn().post);
    const started = startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: 'u1' })!;
    await waitFor(() => getWriterJob(started.id)?.status === 'completed');
    const notices = readServerNotices({ owner: 'u1' }).notices;
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.title, '“The Letter” is written');
    assert.equal(notices[0]!.href, `/script?character=mara&writer=${started.id}`);
    assert.equal(readServerNotices({ owner: 'u2' }).notices.length, 0, 'only to its owner');
  });

  it('one writer at a time per person', async () => {
    let release = () => {};
    const until = new Promise<void>(resolve => (release = resolve));
    setWriterPostForTest(standIn({ index: 0, until }).post);
    const first = startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: 'u1' });
    assert.ok(first);
    assert.equal(
      startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: 'u1' }),
      null
    );
    assert.ok(startWriterJob({ input: input(), castId: 'mara', sheet: {}, owner: 'u2' }));
    release();
  });

  it("finds a Cast's latest draft not yet kept, also after a restart, and not once kept", async () => {
    setWriterPostForTest(standIn().post);
    const started = startWriterJob({
      input: input(),
      castId: 'mara',
      sheet: { premise: 'A letter' },
      owner: null,
    })!;
    await waitFor(() => getWriterJob(started.id)?.status === 'completed');
    resetWriterJobsForTest();
    restartServerJobsForTest();
    const found = latestWriterJob(null, 'mara') as WriterJob;
    assert.equal(found.id, started.id);
    assert.equal(found.sheet.premise, 'A letter');
    assert.equal(found.written.length, 3);
    assert.equal(latestWriterJob(null, 'someone-else'), null);
    keepWriterJob(started.id);
    assert.equal(latestWriterJob(null, 'mara'), null);
    assert.equal(getWriterJob(started.id)!.kept, true);
  });
});
