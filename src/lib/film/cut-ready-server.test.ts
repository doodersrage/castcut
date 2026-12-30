import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CastVoice, CharacterRecord } from '../character/os';
import type { SavedScene } from '../day/scenes';
import { closeStudioDb } from '../sqlite/studio-db';
import { readServerLines } from '../sqlite/read-lines';
import { readServerNotices } from '../sqlite/server-notices';
import { restartServerJobsForTest } from '../sqlite/server-jobs';
import { writeRunBundle } from '../sqlite/scene-run-bundles';
import { writeRunState } from '../sqlite/scene-run-patches';
import { writeSceneScript } from '../sqlite/scene-scripts';
import { lineCastOf, lineSpeakerNames } from './cut-lines';
import {
  clearCutReady,
  getCutReadyMark,
  listCutReadyMarks,
  resetCutReadyForTest,
  resumeCutReadyJobs,
  setCutReadyDeliveriesForTest,
  startCutReady,
} from './cut-ready-server';
import {
  resetLineReadJobsForTest,
  setLineReaderForTest,
  type LineReadInput,
} from './line-read-job-server';
import type { JobViewer } from '../auth/job-owner-server';

/** Sign-in off: the one local user sees every mark. */
const SIGNED_OUT: JobViewer = { userId: null, all: true };
/** A signed-in user who is not an admin. */
const user = (id: string): JobViewer => ({ userId: id, all: false });

const waitFor = async (check: () => boolean, ms = 4000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const voice = (sample: string): CastVoice => ({ sample, at: 1 }) as CastVoice;
const person = (id: string, name: string, extra: Partial<CharacterRecord> = {}): CharacterRecord =>
  ({ id, name, version: 1, updatedAt: 1, ...extra }) as CharacterRecord;
const mara = person('mara', 'Mara', { traits: { sex: 'woman' } as never, voice: voice('mara.wav') });
const rob = person('rob', 'Rob', { traits: { sex: 'man' } as never, voice: voice('rob.wav') });
const june = person('june', 'June', { traits: { sex: 'woman' } as never });

const scene = (id: string, slot: Record<string, unknown>): SavedScene =>
  ({
    id,
    castId: 'mara',
    name: id,
    slot: { id: 'morning', label: 'Morning', ...slot },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
    keptTakeId: `${id}-t`,
    fromScript: { scriptId: 'ep', sceneId: 'int-kitchen-night', shotId: `${id}~1` },
    createdAt: 1,
    updatedAt: 1,
  }) as SavedScene;
const scenes = [
  scene('s1', { line: 'Where were you?', sceneHints: 'She waits.' }),
  scene('s2', { sceneHints: 'Rob says: “Out.”' }),
  scene('s3', { sceneHints: 'June says: “Leave him be.”' }),
  scene('s4', { sceneHints: 'Rob says: “Broken.”' }),
];
const run = (extra: Record<string, unknown> = {}) => ({
  id: 'run-1',
  castId: 'mara',
  scriptId: 'ep',
  label: 'Episode run',
  items: scenes.map(entry => ({ sceneId: entry.id, include: true })),
  state: 'done' as const,
  auto: { keep: true, redo: 1, animate: false, cutWhenDone: true },
  maxTakes: 10,
  maxMinutes: 60,
  skipKept: false,
  position: 4,
  log: [],
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

function seed(scope = 'global', runId = 'run-1') {
  writeSceneScript(scope, {
    id: 'ep',
    castId: 'mara',
    name: 'The Spare Key',
    source: 'INT. KITCHEN - NIGHT\n\nMARA\nWhere were you?\n',
    updatedAt: 1,
  });
  writeRunBundle(scope, runId, {
    version: 1,
    runId,
    castId: 'mara',
    capturedAt: 1,
    settings: { model: 'm', clothingGender: 'women' },
    pagePlate: { hasPlate: false },
    cast: [mara],
    scenes: [],
    metrics: { weakLayouts: [] },
    lineCast: lineCastOf(lineSpeakerNames(scenes), [mara, rob, june]),
  });
  writeRunState(scope, runId, {
    sceneTool: { run: run({ id: runId }), scenes },
    patches: [],
    checks: {},
  });
}

describe('ready to cut: a run done with "cut when done", its lines read ahead (cut-ready-server.ts)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  let asked: LineReadInput[] = [];
  let hang: Promise<void> | null = null;
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-cut-ready-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    asked = [];
    hang = null;
    setLineReaderForTest(async input => {
      if (hang) await hang;
      asked.push(input);
      if (input.line === 'Broken.') throw new Error('The voice engine is not running.');
      return { url: `/read/${input.line}.wav`, seconds: 1.5 };
    });
    setCutReadyDeliveriesForTest(async asks => Object.fromEntries(asks.map(ask => [ask.id, 'calm'])));
    seed();
  });
  afterEach(() => {
    setLineReaderForTest(null);
    setCutReadyDeliveriesForTest(null);
    resetLineReadJobsForTest();
    resetCutReadyForTest();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('done: marks it ready, reads the lines it can, says what is left and why, with an estimate', async () => {
    await startCutReady({ scope: 'global', run: run() });
    const mark = getCutReadyMark(SIGNED_OUT, 'run-1')!;
    assert.equal(mark.status, 'ready');
    // s1 (Mara) and s2 (Rob) read; s4 failed; June has no voice.
    assert.deepEqual(mark.coverage, { total: 4, ahead: 2, left: { noVoice: 1, unbuilt: 0, failed: 1 } });
    assert.equal(mark.estimate?.pageLines, 2);
    assert.ok((mark.estimate?.seconds ?? 0) > 0);
    assert.deepEqual(
      asked.map(input => input.line),
      ['Where were you?', 'Out.', 'Broken.']
    );
    // Each read with the delivery kept for the page under its key.
    assert.equal(asked[0]!.delivery, 'calm');
    assert.equal(
      readServerLines(null, ['delivery:scenes:s1:Where were you?'])['delivery:scenes:s1:Where were you?'],
      'calm'
    );
    const notices = readServerNotices({ owner: null, sinceAt: 0 }).notices;
    assert.equal(notices.length, 1, 'one notice: the line job is quiet');
    assert.equal(notices[0]!.title, 'Your episode is ready to cut');
    assert.match(notices[0]!.body ?? '', /read ahead: 2 of 4 lines; 2 left to the page \(1 no voice yet, 1 not read/);
    assert.equal(notices[0]!.href, '/cut?from=scenes&character=mara&script=ep&autocut=1');
    assert.deepEqual(
      listCutReadyMarks(SIGNED_OUT).map(entry => entry.label),
      ['The Spare Key']
    );
  });

  it('only a run done with "cut when done", and once', async () => {
    for (const other of [
      run({ state: 'paused' }),
      run({ state: 'cancelled' }),
      run({ auto: { keep: true, redo: 1, animate: false } }),
      run({ auto: undefined }),
    ]) {
      assert.equal(startCutReady({ scope: 'global', run: other as never }), null);
    }
    assert.equal(getCutReadyMark(SIGNED_OUT, 'run-1'), null);
    await startCutReady({ scope: 'global', run: run() });
    assert.equal(startCutReady({ scope: 'global', run: run() }), null);
    assert.equal(asked.length, 3);
  });

  it('the LLM gave no delivery: those lines are left (their key depends on the page’s)', async () => {
    setCutReadyDeliveriesForTest(async () => ({}));
    await startCutReady({ scope: 'global', run: run() });
    const mark = getCutReadyMark(SIGNED_OUT, 'run-1')!;
    assert.deepEqual(mark.coverage, { total: 4, ahead: 0, left: { noVoice: 1, unbuilt: 3, failed: 0 } });
    assert.equal(asked.length, 0);
  });

  it('a line read before is not read again', async () => {
    await startCutReady({ scope: 'global', run: run() });
    clearCutReady(SIGNED_OUT, { castId: 'mara', scriptId: 'ep' });
    asked = [];
    seed('global', 'run-2');
    await startCutReady({ scope: 'global', run: run({ id: 'run-2' }) });
    // Only the one that failed is asked again.
    assert.deepEqual(asked.map(input => input.line), ['Broken.']);
    assert.equal(getCutReadyMark(SIGNED_OUT, 'run-2')?.coverage?.ahead, 2);
  });

  it('restart-safe: a restart while reading carries on from the journal', async () => {
    let release: () => void = () => {};
    hang = new Promise<void>(resolve => {
      release = resolve;
    });
    void startCutReady({ scope: 'global', run: run() });
    await waitFor(() => getCutReadyMark(SIGNED_OUT, 'run-1')?.step === 'reading');
    // The server stops: this process forgets both jobs; the next one finds them in the journal.
    resetCutReadyForTest();
    resetLineReadJobsForTest();
    restartServerJobsForTest();
    hang = null;
    assert.equal(resumeCutReadyJobs(), 1);
    // The stopped process's read lands too (the same line, the same value): nothing breaks.
    release();
    await waitFor(() => getCutReadyMark(SIGNED_OUT, 'run-1')?.status === 'ready');
    assert.equal(getCutReadyMark(SIGNED_OUT, 'run-1')?.coverage?.ahead, 2);
  });

  it('Cut kept the film: the mark clears (this Cast’s script only, this owner’s)', async () => {
    await startCutReady({ scope: 'global', run: run() });
    assert.equal(clearCutReady(SIGNED_OUT, { castId: 'mara', scriptId: 'other' }), 0);
    assert.equal(clearCutReady(SIGNED_OUT, { castId: 'mara' }), 0);
    assert.equal(clearCutReady(SIGNED_OUT, { castId: 'mara', scriptId: 'ep' }), 1);
    assert.deepEqual(listCutReadyMarks(SIGNED_OUT), []);
    assert.equal(getCutReadyMark(SIGNED_OUT, 'run-1')?.status, 'cut');
  });

  it('signed in: marks are the owner’s (the run’s scope)', async () => {
    seed('user:u1');
    await startCutReady({ scope: 'user:u1', run: run() });
    assert.equal(listCutReadyMarks(user('u1')).length, 1);
    assert.equal(listCutReadyMarks(user('u2')).length, 0);
    assert.equal(getCutReadyMark(user('u2'), 'run-1'), null);
    assert.equal(clearCutReady(user('u2'), { castId: 'mara', scriptId: 'ep' }), 0);
  });

  it('read-ahead refused for the account: one danger notice to the administrator with the reason (#997)', async () => {
    const prevAuth = process.env.PROMPT_AUTH_ENABLED;
    process.env.PROMPT_AUTH_ENABLED = 'true';
    try {
      await startCutReady({ scope: 'global', run: run() });
      const notices = readServerNotices({ owner: null, admin: true, sinceAt: 0 }).notices;
      assert.equal(notices.length, 1, 'exactly one notice');
      assert.equal(notices[0]!.tone, 'danger');
      assert.match(notices[0]!.body ?? '', /no account is recorded/);
    } finally {
      if (prevAuth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
      else process.env.PROMPT_AUTH_ENABLED = prevAuth;
    }
  });

  it('read-ahead technical failure (all lines fail, not refused): ready notice goes to the run’s account with reason (#997)', async () => {
    setLineReaderForTest(async () => {
      throw new Error('voice engine offline');
    });
    seed('user:u1');
    await startCutReady({ scope: 'user:u1', run: run() });
    const ownerNotices = readServerNotices({ owner: 'u1', sinceAt: 0 }).notices;
    assert.equal(ownerNotices.length, 1, 'ready notice goes to the run owner');
    assert.equal(ownerNotices[0]!.tone, 'success');
    assert.match(ownerNotices[0]!.body ?? '', /0 of 4 lines/);
    assert.match(ownerNotices[0]!.body ?? '', /voice engine offline/);
    const adminOnly = readServerNotices({ owner: null, admin: true, sinceAt: 0 }).notices.filter(
      n => n.tone === 'danger'
    );
    assert.equal(adminOnly.length, 0, 'no refusal notice to admin on technical failure');
  });
});
