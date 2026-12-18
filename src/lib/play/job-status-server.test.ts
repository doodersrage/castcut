/**
 * One job status in the app frame (App-wide item 2): GET /api/jobs's summaries — who sees which
 * job, what a summary may carry (the adult gate: a marker put into every field a job keeps never
 * comes out), and its ETag. Sign-in on through the route: job-status-route-auth.test.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import type { JobSource, JobStatusViewer } from './job-status-server';

type Server = typeof import('./job-status-server');
let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
let journalServerJob: typeof import('../sqlite/server-jobs').journalServerJob;
let restartServerJobsForTest: typeof import('../sqlite/server-jobs').restartServerJobsForTest;
let resetClipJobsForTest: typeof import('../clip/clip-jobs-server').resetClipJobsForTest;
let startClipJob: typeof import('../clip/clip-jobs-server').startClipJob;
let saveDurableTrainJob: typeof import('../lora/train-store').saveDurableTrainJob;
let gatherJobSources: Server['gatherJobSources'];
let heldJobReaders: Server['heldJobReaders'];
let jobStatusBody: Server['jobStatusBody'];
let jobSummariesFor: Server['jobSummariesFor'];
let summarizeJob: Server['summarizeJob'];
let JOB_STATUS_RECENT_MS: number;
before(async () => {
  // Imported after the mock above.
  ({ closeStudioDb } = await import('../sqlite/studio-db'));
  ({ journalServerJob, restartServerJobsForTest } = await import('../sqlite/server-jobs'));
  ({ resetClipJobsForTest, startClipJob } = await import('../clip/clip-jobs-server'));
  ({ saveDurableTrainJob } = await import('../lora/train-store'));
  ({
    gatherJobSources,
    heldJobReaders,
    jobStatusBody,
    jobSummariesFor,
    summarizeJob,
    JOB_STATUS_RECENT_MS,
  } = await import('./job-status-server'));
});

const NOW = 1_800_000_000_000;
const NAMES: Record<string, string> = { u1: 'ada', u2: 'bo', boss: 'root' };
const signedIn = (userId: string, admin = false): JobStatusViewer => ({
  userId,
  all: admin,
  ...(admin ? { usernameOf: (id: string) => NAMES[id] ?? null } : {}),
});
/** Sign-in off (auth/job-owner-server.ts jobViewerOf): the one local user sees every job. */
const SIGN_IN_OFF: JobStatusViewer = { userId: null, all: true };

const sources: JobSource[] = [
  { kind: 'clip', id: 'c1', status: 'running', owner: 'u1', startedAt: NOW - 1000, done: 1, total: 4, tool: 'finish' },
  { kind: 'writer', id: 'w2', status: 'running', owner: 'u2', startedAt: NOW - 2000, done: 3, total: 6 },
  { kind: 'film', id: 'f0', status: 'running', owner: null, startedAt: NOW - 3000, ratio: 0.5 },
];
const kindsFor = (viewer: JobStatusViewer) =>
  jobSummariesFor(sources, viewer, NOW).map(job => `${job.kind}:${job.user ?? '-'}`);

describe('who sees which job', () => {
  it('signed in: your own jobs only — not another user’s, not one with no owner', () => {
    assert.deepEqual(kindsFor(signedIn('u1')), ['clip:-']);
    assert.deepEqual(kindsFor(signedIn('u2')), ['writer:-']);
    assert.deepEqual(kindsFor(signedIn('u3')), []);
  });

  it('an administrator sees every job, with whose it is; an unowned job has no name', () => {
    assert.deepEqual(kindsFor(signedIn('boss', true)), ['clip:ada', 'writer:bo', 'film:-']);
  });

  it('sign-in off: every job, and no names', () => {
    assert.deepEqual(kindsFor(SIGN_IN_OFF), ['clip:-', 'writer:-', 'film:-']);
  });

  it('an empty owner is no owner (administrators only)', () => {
    const empty: JobSource[] = [{ kind: 'clip', id: 'e', status: 'running', owner: '' }];
    assert.equal(jobSummariesFor(empty, signedIn(''), NOW).length, 0);
    assert.equal(jobSummariesFor(empty, signedIn('boss', true), NOW).length, 1);
  });
});

describe('a job summed up', () => {
  it('kind, state, progress, start and a fixed label', () => {
    assert.deepEqual(summarizeJob(sources[0]!, NOW), {
      key: summarizeJob(sources[0]!, NOW)!.key,
      kind: 'clip',
      state: 'running',
      progress: 0.25,
      startedAt: NOW - 1000,
      label: 'Sharpen & smooth',
    });
    assert.match(summarizeJob(sources[0]!, NOW)!.key, /^[0-9a-f]{16}$/);
  });

  it('running when the server restarted: stopped, and says so', () => {
    const job = summarizeJob({ ...sources[1]!, restarted: true, updatedAt: NOW - 10 }, NOW);
    assert.equal(job?.state, 'stopped');
    assert.equal(job?.reason, 'restarted');
  });

  it('each kind’s own words', () => {
    const state = (kind: JobSource['kind'], status: string) =>
      summarizeJob({ kind, id: 'x', status, owner: null, updatedAt: NOW }, NOW)?.state;
    assert.equal(state('autopilot', 'ready'), 'waiting');
    assert.equal(state('autopilot', 'started'), 'done');
    assert.equal(state('cut-ready', 'ready'), 'done');
    assert.equal(state('cut-render', 'waiting'), 'queued');
    assert.equal(state('lora', 'manual'), 'waiting');
    assert.equal(state('clip', 'error'), 'failed');
    assert.equal(state('clip', 'something new'), undefined);
  });

  it('an ended job is listed for a day; a live one however old', () => {
    const ended = { kind: 'extend', id: 'x', status: 'completed', owner: null } as const;
    assert.ok(summarizeJob({ ...ended, updatedAt: NOW - JOB_STATUS_RECENT_MS + 1 }, NOW));
    assert.equal(summarizeJob({ ...ended, updatedAt: NOW - JOB_STATUS_RECENT_MS - 1 }, NOW), null);
    assert.ok(summarizeJob({ ...ended, status: 'running', startedAt: 1 }, NOW));
  });

  it('a clip tool it doesn’t know reads as a clip tool', () => {
    assert.equal(summarizeJob({ ...sources[0]!, tool: 'toString' }, NOW)?.label, 'Clip tool');
  });
});

describe('the server’s jobs, gathered (a data folder of its own)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let dataDir = '';
  beforeEach(() => {
    closeStudioDb();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-jobs-status-'));
    process.env.PROMPT_DATA_DIR = dataDir;
    delete (globalThis as { __castcutCutRenders?: unknown }).__castcutCutRenders;
  });
  afterEach(() => {
    resetClipJobsForTest();
    closeStudioDb();
    delete (globalThis as { __castcutCutRenders?: unknown }).__castcutCutRenders;
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const MARK = 'ZQXMARKER';
  /** Every text field a job of any kind keeps, and a few more, carrying the marker. */
  const marked = (extra: Record<string, unknown> = {}) => ({
    prompt: `${MARK} prompt`,
    label: `${MARK} label`,
    title: `${MARK} title`,
    note: `${MARK} note`,
    stage: `${MARK} stage`,
    error: `${MARK} raw error /home/someone/${MARK}.mp4`,
    url: `http://comfy/view?filename=${MARK}.mp4`,
    outputRelativePath: `films/${MARK}.mp4`,
    subtitlesSrt: `1\n00:00:00,000 --> 00:00:01,000\n${MARK}`,
    source: `INT. ${MARK} - NIGHT`,
    castId: `${MARK}-cast`,
    scriptId: `${MARK}-script`,
    filename: `${MARK}-film`,
    keepError: MARK,
    missing: [`${MARK}.safetensors`],
    read: { [`${MARK}-key`]: `${MARK}-value` },
    written: [`${MARK} scene one`, `${MARK} scene two`],
    outline: { title: MARK, logline: MARK, scenes: [{ title: MARK }, { title: MARK }, { title: MARK }] },
    input: { owner: 'u1', base: { prompt: MARK, llmApiKey: MARK }, source: MARK },
    lines: [{ key: MARK, input: { line: MARK } }],
    sheet: { premise: MARK },
    toCast: [MARK],
    draftedText: { [MARK]: MARK },
    ...extra,
  });

  async function markAll(): Promise<void> {
    const at = Date.now();
    journalServerJob('clip', { id: 'clip-old', status: 'completed', tool: 'realism', owner: MARK, startedAt: at, done: 2, total: 2, ...marked() });
    journalServerJob('extend', { id: 'ext-1', status: 'error', done: 1, total: 3, owner: 'u1', ...marked() });
    journalServerJob('film', { id: 'film-1', status: 'completed', ratio: 1, createdAt: at, updatedAt: at, ...marked() });
    journalServerJob('writer', { id: 'wr-1', status: 'running', owner: 'u1', startedAt: at, updatedAt: at, ...marked() });
    journalServerJob('autopilot', { id: 'ap-1', status: 'ready', scenes: 4, drafted: 4, startedAt: at, updatedAt: at, ...marked() });
    journalServerJob('lines', { id: 'ln-1', status: 'running', owner: 'u1', total: 10, done: 2, failed: 0, startedAt: at, updatedAt: at, ...marked() });
    journalServerJob('lines', { id: 'ln-quiet', status: 'running', owner: 'u1', quiet: true, total: 10, done: 2, startedAt: at, ...marked() });
    journalServerJob('cut-ready', { id: 'cr-1', status: 'running', step: 'reading', owner: 'u1', scope: `user:${MARK}`, startedAt: at, updatedAt: at, ...marked() });
    // A clip job held now, saying the marker as it goes.
    const job = startClipJob('finish', async ({ progress }) => {
      progress({ total: 4, done: 1, note: `${MARK} part 1` });
      return new Promise<string>(() => undefined);
    });
    assert.ok(job);
    // Cut's render queue, as kept on disk.
    fs.mkdirSync(path.join(dataDir, 'cut-renders'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'cut-renders', 'queue.json'),
      JSON.stringify([
        { id: 'rabc1234', label: `${MARK} cut`, filename: `${MARK}-film`, status: 'waiting', ratio: 0, progress: `${MARK} waiting`, createdAt: at, userId: 'u2', origin: `http://${MARK}` },
        { id: 'rabc5678', label: MARK, filename: MARK, status: 'error', ratio: 0, progress: MARK, error: `${MARK} failed`, createdAt: at, finishedAt: at, userId: 'u1' },
      ])
    );
    saveDurableTrainJob({
      id: 'lora-1',
      status: 'running',
      progress: 0.4,
      trigger: MARK,
      outputPath: `/models/${MARK}.safetensors`,
      commandOrUrl: `http://${MARK}`,
      createdAt: new Date(at).toISOString(),
      error: MARK,
      datasetPath: `/data/${MARK}`,
      characterId: MARK,
    });
  }

  const readers = (): Server['heldJobReaders'] => ({
    ...heldJobReaders,
    // A Scene run and the jobs held in memory that can't be started here, marked through.
    runs: () => [{ scope: `user:${MARK}`, runId: `${MARK}-run`, startedAt: Date.now() }],
    extends: () => [
      {
        id: 'ext-2',
        status: 'running',
        done: 1,
        total: 2,
        url: MARK,
        error: MARK,
        keyframeMisses: [MARK],
        owner: null,
      },
    ],
    films: () => [
      {
        id: 'film-2',
        status: 'running',
        ratio: 0.3,
        label: `${MARK} encoding shot 3`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        error: MARK,
        outputRelativePath: MARK,
        subtitlesSrt: MARK,
        // Its owner as held (recorded since #174).
        owner: 'u1',
      },
    ],
  });

  it('no prompt, script, file name, URL or raw error reaches a summary (a marker in every field)', async () => {
    await markAll();
    const gathered = await gatherJobSources(readers());
    for (const viewer of [SIGN_IN_OFF, signedIn('boss', true), signedIn('u1')]) {
      const { body } = jobStatusBody(gathered, viewer);
      assert.ok(!body.toUpperCase().includes(MARK), `the marker reached the response: ${body}`);
    }
    // Not empty: every kind is there (the quiet lines are their ready-to-cut job's).
    const all = JSON.parse(jobStatusBody(gathered, SIGN_IN_OFF).body) as {
      jobs: Array<{ kind: string; state: string; progress: number | null; label: string }>;
    };
    assert.deepEqual(
      all.jobs.map(job => job.kind).sort(),
      [
        'autopilot',
        'clip',
        'clip',
        'cut-ready',
        'cut-render',
        'cut-render',
        'extend',
        'extend',
        'film',
        'film',
        'lines',
        'lora',
        'scene-run',
        'writer',
      ]
    );
    const writer = all.jobs.find(job => job.kind === 'writer');
    assert.equal(writer?.progress, 2 / 3, 'the writer’s scenes written of its outline’s');
    const held = all.jobs.find(job => job.kind === 'clip' && job.state === 'running');
    assert.equal(held?.progress, 0.25, 'a held job’s progress from memory');
  });

  it('owners as recorded: the autopilot’s with its input; a signed-in user sees only theirs', async () => {
    await markAll();
    const gathered = await gatherJobSources(readers());
    const mine = (JSON.parse(jobStatusBody(gathered, signedIn('u1')).body) as {
      jobs: Array<{ kind: string }>;
    }).jobs.map(job => job.kind);
    // u1's: the extend row, writer, autopilot (input.owner), lines, cut-ready, a failed render,
    // the held film encode (its owner as held). Not: the clip rows (another owner, or none), the
    // recorded film (no owner), u2's render, the LoRA job, the Scene run (another scope), the
    // held extend (no owner).
    assert.deepEqual(mine.sort(), [
      'autopilot',
      'cut-ready',
      'cut-render',
      'extend',
      'film',
      'lines',
      'writer',
    ]);
    const theirs = (JSON.parse(jobStatusBody(gathered, signedIn('u2')).body) as {
      jobs: Array<{ kind: string; state: string }>;
    }).jobs;
    assert.deepEqual(theirs.map(job => `${job.kind}:${job.state}`), ['cut-render:queued']);
  });

  it('a job an earlier server process was running reads as stopped by the restart', async () => {
    journalServerJob('writer', { id: 'wr-r', status: 'running', owner: 'u1', startedAt: Date.now() });
    restartServerJobsForTest();
    const gathered = await gatherJobSources({ ...readers(), runs: () => [], films: () => [], extends: () => [] });
    const writer = jobSummariesFor(gathered, SIGN_IN_OFF).find(job => job.kind === 'writer');
    assert.equal(writer?.state, 'stopped');
    assert.equal(writer?.reason, 'restarted');
  });

  it('a film encode Cut’s render queue runs is counted once, as its render', async () => {
    journalServerJob('film', { id: 'enc-1', status: 'running', ratio: 0.2, createdAt: Date.now() });
    const gathered = await gatherJobSources({
      ...readers(),
      runs: () => [],
      extends: () => [],
      films: () => [
        { id: 'enc-1', status: 'running', ratio: 0.2, label: 'x', createdAt: 1, updatedAt: 1, owner: null },
      ],
      renders: async () => ({
        entries: [{ id: 'rrun0001', label: 'x', filename: 'x', status: 'running', ratio: 0.2, progress: 'x', createdAt: Date.now(), userId: null }],
        encodeIds: ['enc-1'],
      }),
    });
    assert.deepEqual(
      jobSummariesFor(gathered, SIGN_IN_OFF).map(job => job.kind),
      ['cut-render']
    );
  });

  it('GET /api/jobs: ETag, 304 when nothing changed, a new ETag when something did', async () => {
    const { GET } = await import('../../app/api/jobs/route');
    journalServerJob('writer', { id: 'wr-e', status: 'running', owner: null, startedAt: Date.now() });
    const first = await GET(new Request('http://app/api/jobs'));
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    assert.equal(((await first.json()) as { jobs: unknown[] }).jobs.length, 1);
    const again = await GET(new Request('http://app/api/jobs', { headers: { 'If-None-Match': etag } }));
    assert.equal(again.status, 304);
    assert.equal(await again.text(), '');
    assert.equal(again.headers.get('etag'), etag);
    journalServerJob('writer', { id: 'wr-e', status: 'completed', owner: null, startedAt: Date.now() });
    const changed = await GET(new Request('http://app/api/jobs', { headers: { 'If-None-Match': etag } }));
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.get('etag'), etag);
  });
});
