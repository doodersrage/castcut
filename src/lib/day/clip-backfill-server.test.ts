/**
 * The server-clip back-fill on the server: candidates per owner from the runs as stored (a run's
 * own clips, not its snapshot's, filed ones skipped, other owners' never seen); the filed clips
 * put in their run's re-check queue once — heard and drift-checked by the run's re-check pass, the
 * "not checked" markers cleared and the results sent as clip takes; the filed entries kept in the
 * server's Gallery storage, replaced ones too.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-clip-backfill-'));
process.env.PROMPT_DATA_DIR = scratch;
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';

const view = (name: string) => `/api/comfyui/view?filename=${name}.mp4&subfolder=&type=output`;
const take = (id: string, clip?: string) => ({
  id: `take-${id}`,
  promptId: `still-${id}`,
  imageUrl: `/still-${id}.png`,
  ...(clip ? { clipPromptId: clip, clipUrl: view(clip) } : {}),
  at: 1,
});
const scene = (id: string, takes: unknown[], line = '') => ({
  id,
  name: `Shot ${id}`,
  slot: { id: `slot-${id}`, label: id, line },
  takes,
  createdAt: 1,
  updatedAt: 1,
});
const runRecord = (id: string, state = 'done') => ({
  id,
  castId: 'cast-1',
  label: 'Run',
  items: [],
  maxTakes: 4,
  maxMinutes: 30,
  skipKept: true,
  onServer: true,
  state,
  position: 0,
  log: [],
  createdAt: 1,
  updatedAt: 1,
});

/** A run (as stored) that started with clip-old and made clip-a (a line) and clip-b (none). */
function storedRun(id: string, state = 'done') {
  return {
    bundle: { page: { sceneTool: { scenes: [scene('x', [take('x', 'clip-old')])] } } },
    state: {
      sceneTool: {
        run: runRecord(id, state),
        scenes: [
          scene('a', [take('a', `${id}-clip-a`)], 'We should go.'),
          scene('b', [take('b', `${id}-clip-b`)]),
          scene('x', [take('x', 'clip-old')]),
        ],
      },
      checks: {},
    },
  };
}

async function seed(scope: string, runId: string, state = 'done') {
  const { writeRunState, appendRunPatch } = await import('../sqlite/scene-run-patches');
  const { writeRunBundle } = await import('../sqlite/scene-run-bundles');
  const run = storedRun(runId, state);
  writeRunBundle(scope, runId, run.bundle);
  writeRunState(scope, runId, run.state);
  appendRunPatch(scope, runId, { run: run.state.sceneTool.run }, 500);
}

describe('server clip candidates per owner', () => {
  it('lists an owner’s run clips with no Gallery entry; never another owner’s', async () => {
    const { listServerClipCandidates } = await import('./clip-backfill-server');
    const { upsertGalleryEntries } = await import('../sqlite/gallery');
    await seed('user:ann', 'run-ann');
    await seed('user:bob', 'run-bob');
    // Ann's clip-b is in her Gallery already; a shared ('') still entry is visible to her.
    upsertGalleryEntries('ann', [
      { id: 'e-b', promptId: 'run-ann-clip-b', prompt: '', comfyUrl: '', status: 'completed', images: [], queuedAt: 1 },
    ]);
    upsertGalleryEntries('', [
      { id: 'e-still-a', promptId: 'still-a', prompt: '', comfyUrl: '', status: 'completed', images: [], queuedAt: 1 },
    ]);
    const ann = listServerClipCandidates('user:ann', 'ann');
    assert.deepEqual(
      ann.map(item => item.jobId),
      ['run-ann-clip-a']
    );
    assert.equal(ann[0]!.stillEntryId, 'e-still-a');
    assert.equal(ann[0]!.line, 'We should go.');
    const bob = listServerClipCandidates('user:bob', 'bob');
    assert.deepEqual(
      bob.map(item => item.jobId).sort(),
      ['run-bob-clip-a', 'run-bob-clip-b']
    );
    assert.deepEqual(listServerClipCandidates('user:cy', 'cy'), []);
  });

  it('leaves out what the owner’s record lists (filed before, even if deleted since)', async () => {
    const { listServerClipCandidates, writeClipBackfillPatch } = await import(
      './clip-backfill-server'
    );
    await seed('user:dee', 'run-dee');
    writeClipBackfillPatch('user:dee', { filed: [{ jobId: 'run-dee-clip-a', entryId: 'gone' }] });
    assert.deepEqual(
      listServerClipCandidates('user:dee', 'dee').map(item => item.jobId),
      ['run-dee-clip-b']
    );
  });
});

describe('filed clips in the re-check queue', () => {
  it('queues each once, on its own run, and the run’s pass hears it and checks its drift', async () => {
    const { queueBackfillRechecks, writeClipBackfillPatch, readClipBackfillRecord } = await import(
      './clip-backfill-server'
    );
    const { readRunState, readRunPatches, appendRunPatch, writeRunState } = await import(
      '../sqlite/scene-run-patches'
    );
    const { runRecheckPass } = await import('./run-recheck-server');
    const scope = 'user:eve';
    await seed(scope, 'run-eve');
    writeClipBackfillPatch(scope, {
      filed: [
        { jobId: 'run-eve-clip-a', entryId: 'e-a' },
        { jobId: 'run-eve-clip-b', entryId: 'e-b', replaced: true },
      ],
    });
    const scheduled: string[] = [];
    const first = queueBackfillRechecks({
      scope,
      jobIds: ['run-eve-clip-a', 'run-eve-clip-b', 'not-filed'],
      isActive: () => false,
      schedule: runId => void scheduled.push(runId),
      now: 900,
    });
    assert.deepEqual(first.queued.sort(), ['run-eve-clip-a', 'run-eve-clip-b']);
    assert.deepEqual(scheduled, ['run-eve']);
    assert.deepEqual(first.record.watch, { 'run-eve': 1 }, 'watched from its newest patch');
    // Asked again: never queued twice.
    const again = queueBackfillRechecks({
      scope,
      jobIds: ['run-eve-clip-a'],
      isActive: () => false,
      schedule: runId => void scheduled.push(runId),
    });
    assert.deepEqual(again.queued, []);
    assert.deepEqual(scheduled, ['run-eve']);

    const saved = readRunState(scope, 'run-eve') as {
      recheck: Record<string, { kinds: string[]; line?: string; clipUrl?: string }>;
      checks: Record<string, { unchecked?: { check: string; detail?: string }[] }>;
      sceneTool: { run: { recheck?: { state: string; total: number } } };
    };
    assert.deepEqual(saved.recheck['run-eve-clip-a']!.kinds, ['drift', 'hearing']);
    assert.equal(saved.recheck['run-eve-clip-a']!.line, 'We should go.');
    assert.equal(saved.recheck['run-eve-clip-b']!.line, undefined);
    assert.deepEqual(
      saved.checks['run-eve-clip-a']!.unchecked!.map(item => item.check),
      ['drift', 'hearing']
    );
    assert.equal(saved.sceneTool.run.recheck?.state, 'waiting');
    assert.equal(saved.sceneTool.run.recheck?.total, 4);

    // The run's re-check pass, the LLM and ComfyUI free: heard, drift-checked, markers cleared.
    const heard: Array<[string, string]> = [];
    const outcome = await runRecheckPass({
      readState: () => readRunState(scope, 'run-eve'),
      writeState: state => writeRunState(scope, 'run-eve', state),
      appendPatch: patch => void appendRunPatch(scope, 'run-eve', patch),
      isRendering: () => false,
      llmBusy: () => false,
      llmOn: () => true,
      visionReady: async () => true,
      now: () => 1000,
      checks: {
        room: async () => null,
        marks: async () => null,
        review: async () => null,
        realism: async () => ({ realism: null }),
        drift: async ({ clipUrl }) =>
          clipUrl.includes('clip-b') ? { drifted: true, reasons: ['a man walks in'] } : { drifted: false, reasons: [] },
        hear: async ({ clipUrl, line }) => {
          heard.push([clipUrl.includes('clip-a') ? 'a' : 'b', line]);
          return clipUrl.includes('clip-a')
            ? { wrong: false, transcript: 'We should go.' }
            : { wrong: true, transcript: 'hello', talksAtSec: 1.2 };
        },
      },
    });
    assert.equal(outcome, 'done');
    assert.deepEqual(heard.sort(), [
      ['a', 'We should go.'],
      ['b', ''],
    ]);
    const after = readRunState(scope, 'run-eve') as typeof saved & {
      checks: Record<string, Record<string, unknown>>;
    };
    assert.equal(after.recheck, undefined, 'the queue is done');
    assert.equal(after.checks['run-eve-clip-a']!.unchecked, undefined, 'markers cleared');
    assert.equal(after.checks['run-eve-clip-a']!.clipDrift, '');
    assert.equal(after.checks['run-eve-clip-b']!.clipTalks, true);
    assert.equal(after.checks['run-eve-clip-b']!.clipTalksAt, 1.2);
    assert.equal(after.checks['run-eve-clip-b']!.clipDrift, 'a man walks in');
    // Sent to the page as clip takes (applyServerClipTake records them on the clips' entries).
    const sent = readRunPatches(scope, 'run-eve', 1).flatMap(
      row => ((row.patch as { takes?: Array<Record<string, unknown>> }).takes ?? [])
    );
    const clipA = sent.find(item => item.promptId === 'run-eve-clip-a')!;
    assert.equal(clipA.kind, 'clip');
    assert.deepEqual((clipA.playChecks as { ran: string[] }).ran.sort(), ['drift', 'hearing']);
    assert.ok(readClipBackfillRecord(scope)!.rechecked!.includes('run-eve-clip-b'));
  });

  it('leaves a run that renders now for later (asked again next time)', async () => {
    const { queueBackfillRechecks, writeClipBackfillPatch } = await import(
      './clip-backfill-server'
    );
    const scope = 'user:fay';
    await seed(scope, 'run-fay', 'running');
    writeClipBackfillPatch(scope, { filed: [{ jobId: 'run-fay-clip-a', entryId: 'e' }] });
    const result = queueBackfillRechecks({
      scope,
      jobIds: ['run-fay-clip-a'],
      isActive: () => true,
      schedule: () => assert.fail('not while it renders'),
    });
    assert.deepEqual(result.queued, []);
    assert.equal(result.record.rechecked, undefined);
  });
});

describe('filed clips in the server’s Gallery storage', () => {
  it('keeps them, replaced ones too, with where they came from', async () => {
    const { upsertGalleryEntries, readGalleryEntries, readGalleryJobIds } = await import(
      '../sqlite/gallery'
    );
    const entry = (id: string, replaced: boolean) => ({
      id,
      promptId: `job-${id}`,
      prompt: '',
      tool: 'video',
      derivedKind: 'i2v',
      parentGalleryEntryId: 'still-entry',
      comfyUrl: 'http://comfy.test',
      status: 'completed',
      images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output' }],
      queuedAt: 1,
      adultCheck: { state: 'passed', inherited: true, at: 1 },
      filedFromRun: { runId: 'run-1', at: 2, ...(replaced ? { replaced: true } : {}) },
    });
    upsertGalleryEntries('gus', [entry('on-take', false), entry('replaced', true)]);
    const stored = readGalleryEntries('gus');
    assert.deepEqual(stored.map(item => item.id).sort(), ['on-take', 'replaced']);
    assert.deepEqual(stored.find(item => item.id === 'replaced')!.filedFromRun, {
      runId: 'run-1',
      at: 2,
      replaced: true,
    });
    assert.equal(readGalleryJobIds('gus').get('job-replaced'), 'replaced');
  });
});
