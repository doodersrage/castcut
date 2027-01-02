/**
 * Unchecked takes, part 3 (run-recheck-server.ts): after a server run, the checks that couldn't
 * run are run again while the LLM is free — each take cleared or flagged, exactly its "not
 * checked" phrases taken off To check, the kept take never swapped, the queue pruned; it waits
 * while a run renders or the LLM is busy, and picks up again from what is saved.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { runRecheckDoneLine } from './scene-run';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-recheck-'));
process.env.PROMPT_DATA_DIR = scratch;
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const ROOM_BUSY = 'the room not checked (the LLM was busy with other requests)';
const MARKS_TIMEOUT = 'her marks not checked (the LLM timed out)';

const report = {
  slot: { id: 'evening', label: 'Evening', location: 'small kitchen', sceneHints: 'she cooks' },
  toolSettings: { dayMood: 'everyday', autoReviewStills: true },
  leadNoun: 'woman',
  plate: null,
  wardrobeLabel: 'Jeans',
};

function savedState() {
  return {
    sceneTool: {
      scenes: [
        {
          id: 's1',
          castId: 'cast',
          name: 'Kitchen',
          slot: report.slot,
          fromScript: { scriptId: 'sc', sceneId: 'int-kitchen-night' },
          takes: [
            { id: 't1', promptId: 'job-1', imageUrl: '/one.png', at: 1 },
            { id: 't2', promptId: 'job-2', imageUrl: '/two.png', at: 2 },
          ],
          keptTakeId: 't1',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      scriptRooms: { 'sc|int-kitchen-night': 'room.png' },
      run: {
        id: 'run-1',
        castId: 'cast',
        label: 'Run',
        items: [{ sceneId: 's1', include: true }],
        maxTakes: 8,
        maxMinutes: 30,
        skipKept: true,
        onServer: true,
        state: 'done',
        position: 1,
        flagged: { s1: `the pose may have missed, ${ROOM_BUSY}, ${MARKS_TIMEOUT}` },
        log: [],
        createdAt: 1,
        updatedAt: 1,
      },
    },
    patches: [],
    dressPlates: [],
    checks: {
      'job-1': {
        face: 0.9,
        poseMiss: true,
        unchecked: [
          { check: 'room', reason: 'busy', at: 1 },
          { check: 'marks', reason: 'timeout', at: 1 },
        ],
        at: 1,
      },
      'job-2': { unchecked: [{ check: 'room', reason: 'busy', at: 1 }], at: 1 },
    },
    // Collected while it rendered (run-loop-server.ts): the takes, out of order.
    recheck: {
      'job-2': { sceneId: 's1', imageUrl: '/two.png', kinds: ['room'], report },
      'job-1': { sceneId: 's1', imageUrl: '/one.png', kinds: ['room', 'marks'], report },
    },
  };
}

type Saved = ReturnType<typeof savedState> & Record<string, unknown>;

/** The run's saved state as the store keeps it (JSON), its patches, and the checks' calls. */
function harness(overrides: Record<string, unknown> = {}) {
  let json = JSON.stringify(savedState());
  const patches: Array<{ run: Record<string, unknown>; takes?: Array<Record<string, unknown>> }> =
    [];
  const calls: string[] = [];
  const flags = { rendering: false, busy: false, llmOn: true, vision: true };
  const deps = {
    readState: () => JSON.parse(json) as unknown,
    writeState: (state: unknown) => {
      json = JSON.stringify(state);
    },
    appendPatch: (patch: never) => void patches.push(JSON.parse(JSON.stringify(patch))),
    isRendering: () => flags.rendering,
    llmBusy: () => flags.busy,
    llmOn: () => flags.llmOn,
    visionReady: async () => flags.vision,
    comfyUrl: 'http://127.0.0.1:8188',
    now: () => 1000,
    checks: {
      room: async ({ imageUrl }: { imageUrl: string }) => {
        calls.push(`room ${imageUrl}`);
        return { same: true };
      },
      marks: async ({ imageUrl }: { imageUrl: string }) => {
        calls.push(`marks ${imageUrl}`);
        return { marksMissing: 'glasses' };
      },
      review: async () => {
        calls.push('review');
        return null;
      },
      realism: async () => ({ realism: null }),
      drift: async () => null,
      ...overrides,
    },
  };
  return {
    deps: deps as never,
    flags,
    calls,
    patches,
    saved: () => JSON.parse(json) as Saved,
  };
}

const runOf = (saved: Saved) =>
  saved.sceneTool.run as unknown as {
    flagged?: Record<string, string>;
    recheck?: Record<string, unknown>;
    planNotes?: string[];
    log: Array<{ event: string; detail?: string }>;
  };

describe('the missed checks run again after a server run (run-recheck-server.ts)', () => {
  it('the room again: against a shot of the same Short, never an earlier one’s; else why not', async () => {
    const { recheckTake } = await import('./run-recheck-server');
    const { sceneTool } = savedState();
    const [s1] = sceneTool.scenes;
    const other = (id: string) => ({
      ...s1!,
      id,
      takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
      keptTakeId: `${id}-t`,
    });
    const seen: string[] = [];
    const again = (shots: Array<{ id: string; madeSceneId: string }>) =>
      recheckTake({
        entry: { sceneId: 's1', imageUrl: '/one.png', kinds: ['room'] } as never,
        pending: [{ check: 'room', reason: 'busy', at: 1 }],
        state: {
          sceneTool: { ...sceneTool, scriptRooms: {}, scenes: [other('old'), other('new'), s1] },
        } as never,
        checks: {
          room: async ({ referenceUrl }: { referenceUrl: string }) => {
            seen.push(referenceUrl);
            return { same: true };
          },
        } as never,
        now: 1,
        roomScript: () => ({ shots }),
      });
    const found = await again([
      { id: 'a', madeSceneId: 's1' },
      { id: 'b', madeSceneId: 'new' },
    ]);
    assert.equal(found.fields.roomMiss, '');
    assert.deepEqual(seen, ['/new.png']);
    const none = await again([{ id: 'a', madeSceneId: 's1' }]);
    assert.deepEqual(seen, ['/new.png']);
    assert.match(none.failed[0]?.detail ?? '', /no room of its scene to compare it with/);
  });

  it('clears and flags each take: exactly its phrases off To check, what it found on', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const h = harness();
    assert.equal(beginRunRecheck(h.deps), true);
    assert.deepEqual(runOf(h.saved()).recheck, {
      state: 'waiting',
      total: 3,
      cleared: 0,
      flagged: 0,
      at: 1000,
    });
    // The kept take first.
    assert.deepEqual(Object.keys(h.saved().recheck), ['job-1', 'job-2']);
    assert.equal(await runRecheckPass(h.deps), 'done');
    const saved = h.saved();
    const kept = saved.checks['job-1'] as Record<string, unknown>;
    assert.equal(kept.roomMiss, '', 'the room ran: the same room');
    assert.equal(kept.marksMissing, 'glasses');
    assert.equal(kept.unchecked, undefined, 'nothing left unchecked');
    assert.equal(kept.face, 0.9, 'what it had stays');
    assert.equal('ran' in kept, false, 'sent, never kept');
    assert.equal((saved.checks['job-2'] as { unchecked?: unknown }).unchecked, undefined);
    const run = runOf(saved);
    assert.equal(
      run.flagged?.s1,
      'the pose may have missed, marks missing (glasses)',
      'its two phrases out, the marks it found in, the rest as it was'
    );
    assert.deepEqual(run.recheck, {
      state: 'done',
      total: 3,
      cleared: 2,
      flagged: 1,
      at: 1000,
    });
    assert.equal(
      runRecheckDoneLine(run as never),
      'After the run: 3 checks run again — 2 cleared, 1 to check.',
      'said from the run’s record'
    );
    assert.equal(run.planNotes, undefined, 'not a plan note (the page keeps 12 of those)');
    assert.ok(run.log.some(entry => entry.event === 'rechecked'));
    assert.equal(saved.recheck, undefined, 'pruned once done');
    // Never another take kept.
    assert.equal(
      (saved.sceneTool.scenes[0] as { keptTakeId?: string }).keptTakeId,
      't1',
      'the kept take stays'
    );
    // Each take's checks reach the page's Gallery, with the kinds that ran.
    const sent = h.patches.flatMap(patch => patch.takes ?? []);
    assert.deepEqual(
      sent.map(take => [take.promptId, (take.playChecks as { ran?: string[] }).ran]),
      [
        ['job-1', ['room', 'marks']],
        ['job-2', ['room']],
      ]
    );
    assert.deepEqual(h.calls, ['room /one.png', 'marks /one.png', 'room /two.png']);
  });

  it('a check that still can’t run keeps its phrase; only those that ran come off', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const h = harness({
      marks: async () => ({ unchecked: 'unreachable' }),
    });
    beginRunRecheck(h.deps);
    assert.equal(await runRecheckPass(h.deps), 'done');
    const saved = h.saved();
    assert.equal(runOf(saved).flagged?.s1, `the pose may have missed, ${MARKS_TIMEOUT}`);
    const left = (saved.checks['job-1'] as { unchecked?: Array<{ check: string; reason: string }> })
      .unchecked;
    assert.deepEqual(
      left?.map(entry => [entry.check, entry.reason]),
      [['marks', 'timeout']],
      'its first why kept (the phrase on To check says it)'
    );
    assert.equal((runOf(saved).recheck as { left?: number }).left, 1);
    assert.match(
      runRecheckDoneLine(runOf(saved) as never),
      /^After the run: 3 checks run again — 2 cleared, 0 to check, 1 still couldn’t run\.$/
    );
  });

  it('the To check line goes when every phrase on it cleared', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const h = harness({ marks: async () => ({ marksMissing: '' }) });
    const start = h.saved();
    (start.sceneTool.run as { flagged?: Record<string, string> }).flagged = {
      s1: `${ROOM_BUSY}, ${MARKS_TIMEOUT}`,
    };
    (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(start);
    beginRunRecheck(h.deps);
    await runRecheckPass(h.deps);
    assert.equal(runOf(h.saved()).flagged, undefined);
  });

  it('waits while a run renders, then runs when it is over', async () => {
    const { beginRunRecheck, runRecheckPass, scheduleRunRecheck, runRecheckGoing } = await import(
      './run-recheck-server'
    );
    const h = harness();
    beginRunRecheck(h.deps);
    h.flags.rendering = true;
    assert.equal(await runRecheckPass(h.deps), 'waiting');
    assert.equal(h.calls.length, 0, 'nothing asked of the LLM');
    assert.equal(runOf(h.saved()).recheck?.state, 'waiting');
    let slept = 0;
    scheduleRunRecheck('scope\u0000run-1', () => h.deps, {
      sleep: async () => {
        slept += 1;
        h.flags.rendering = false;
      },
    });
    await runRecheckGoing('scope\u0000run-1');
    assert.equal(slept, 1);
    assert.equal(runOf(h.saved()).recheck?.state, 'done');
  });

  it('waits while the LLM is busy; a run started between takes goes first', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const h = harness({
      room: async ({ imageUrl }: { imageUrl: string }) => {
        h.calls.push(`room ${imageUrl}`);
        h.flags.rendering = true; // a run starts while the first take is checked
        return { same: true };
      },
    });
    beginRunRecheck(h.deps);
    h.flags.busy = true;
    assert.equal(await runRecheckPass(h.deps), 'waiting');
    assert.equal(h.calls.length, 0);
    h.flags.busy = false;
    assert.equal(await runRecheckPass(h.deps), 'waiting', 'paused between takes');
    const saved = h.saved();
    assert.deepEqual(Object.keys(saved.recheck), ['job-2'], 'the first take done, the second kept');
    assert.equal(runOf(saved).recheck?.state, 'waiting');
    assert.equal(runOf(saved).flagged?.s1, 'the pose may have missed, marks missing (glasses)');
  });

  it('picks up after a restart from what is saved', async () => {
    const { beginRunRecheck, recheckDue, runRecheckPass } = await import('./run-recheck-server');
    const h = harness();
    beginRunRecheck(h.deps);
    h.flags.busy = true;
    await runRecheckPass(h.deps);
    // A new server: only the saved state (JSON) is left.
    const restarted = harness();
    (restarted.deps as unknown as { writeState: (s: unknown) => void }).writeState(h.saved());
    assert.equal(recheckDue(restarted.saved()), true);
    assert.equal(await runRecheckPass(restarted.deps), 'done');
    assert.equal(runOf(restarted.saved()).recheck?.state, 'done');
    assert.equal(recheckDue(restarted.saved()), false, 'nothing left');
  });

  it('the LLM switched off (or no vision model): nothing is asked; they wait, kept for later', async () => {
    const { beginRunRecheck, recheckDue, runRecheckPass } = await import('./run-recheck-server');
    for (const off of ['llmOn', 'vision'] as const) {
      const h = harness();
      beginRunRecheck(h.deps);
      h.flags[off] = false;
      assert.equal(await runRecheckPass(h.deps), 'done');
      assert.equal(h.calls.length, 0);
      const saved = h.saved();
      assert.deepEqual(Object.keys(saved.recheck), ['job-1', 'job-2'], 'kept');
      assert.equal(recheckDue(saved), true, 'asked again at the next start');
      assert.equal(
        runRecheckDoneLine(runOf(saved) as never),
        'After the run: 3 checks wait for the LLM to be switched on or a vision model.'
      );
      assert.equal(
        runOf(saved).flagged?.s1,
        `the pose may have missed, ${ROOM_BUSY}, ${MARKS_TIMEOUT}`,
        'To check as it was'
      );
    }
  });

  it('the LLM busy again: tried later, three times at most', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const h = harness({ room: async () => ({ unchecked: 'busy' }) });
    beginRunRecheck(h.deps);
    assert.equal(await runRecheckPass(h.deps), 'waiting');
    assert.deepEqual(h.saved().recheck['job-1'], {
      ...savedState().recheck['job-1'],
      kinds: ['room'],
      tries: 1,
      kept: true,
    });
    let passes = 1;
    while ((await runRecheckPass(h.deps)) === 'waiting') passes += 1;
    assert.equal(passes, 4, 'each take tried three times: four waits, a minute apart');
    const run = runOf(h.saved());
    assert.equal((run.recheck as { left?: number }).left, 2, 'given up on after three');
    assert.match(run.flagged?.s1 ?? '', /the room not checked/);
  });

  it('Auto-review’s redo verdict is a flag, never a redo; the kept take stays', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const h = harness({
      review: async () => ({
        review: {
          decision: { action: 'reroll', reasons: ['wrong outfit'], warnings: [], overall: 2 },
          realism: { rating: 3, computerMade: true },
        },
        checks: { outfitMiss: 'a red dress', outfitChecked: true, face: 0.8, faceMiss: false },
        redo: { nudge: 'jeans', newLayout: false },
      }),
    });
    const start = h.saved();
    start.checks['job-1'] = {
      face: 0.9,
      poseMiss: true,
      unchecked: [{ check: 'review', reason: 'busy', at: 1 }],
      at: 1,
    } as never;
    delete (start.checks as Record<string, unknown>)['job-2'];
    (start.sceneTool.run as { flagged?: Record<string, string> }).flagged = {
      s1: 'Auto-review not checked (the LLM was busy with other requests)',
    };
    start.recheck = {
      'job-1': { sceneId: 's1', imageUrl: '/one.png', kinds: ['review'], report },
    } as never;
    (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(start);
    beginRunRecheck(h.deps);
    assert.equal(await runRecheckPass(h.deps), 'done');
    const saved = h.saved();
    assert.equal(runOf(saved).flagged?.s1, 'the outfit (a red dress)');
    const checks = saved.checks['job-1'] as Record<string, unknown>;
    assert.equal(checks.realismMiss, 'looked computer-made (3/10)', 'realism recorded too');
    assert.equal(checks.unchecked, undefined);
    assert.equal(saved.sceneTool.scenes[0]!.takes.length, 2, 'nothing rendered');
    assert.equal((saved.sceneTool.scenes[0] as { keptTakeId?: string }).keptTakeId, 't1');
    assert.equal((saved as { gateRedo?: unknown }).gateRedo, undefined);
  });

  it('Check poses (the run’s Auto-review off): its pose read again, never Auto-review, never a redo', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const posed: string[] = [];
    const h = harness({
      pose: async ({ imageUrl }: { imageUrl: string }) => {
        posed.push(imageUrl);
        return {
          checks: { pose: 0.3, poseMiss: true, realismMiss: '' },
          redo: { reason: 'pose', nudge: 'POSE FIX' },
          ledger: {},
          line: 'it missed the pose (30% match) — rendering it again',
        };
      },
    });
    const start = h.saved();
    start.checks['job-1'] = {
      face: 0.9,
      unchecked: [
        { check: 'pose', reason: 'busy', at: 1 },
        { check: 'realism', reason: 'busy', at: 1 },
      ],
      at: 1,
    } as never;
    delete (start.checks as Record<string, unknown>)['job-2'];
    const checkPoses = {
      ...report,
      toolSettings: { dayMood: 'everyday', autoReviewStills: false, poseMissRedo: true },
    };
    start.recheck = {
      'job-1': { sceneId: 's1', imageUrl: '/one.png', kinds: ['pose', 'realism'], report: checkPoses },
    } as never;
    (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(start);
    beginRunRecheck(h.deps);
    assert.equal(await runRecheckPass(h.deps), 'done');
    assert.deepEqual(posed, ['/one.png']);
    assert.ok(!h.calls.includes('review'), 'not Auto-review: the run had it off');
    const saved = h.saved();
    const checks = saved.checks['job-1'] as Record<string, unknown>;
    assert.equal(checks.poseMiss, true);
    assert.equal(checks.pose, 0.3);
    assert.equal(checks.unchecked, undefined, 'both read again');
    assert.equal(saved.sceneTool.scenes[0]!.takes.length, 2, 'nothing rendered');
  });

  it('another start under the run’s id while a pass checks: nothing goes back to the old run (#215)', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const restarted = {
      id: 'run-1',
      castId: 'cast',
      label: 'Run',
      items: [{ sceneId: 's1', include: true }],
      state: 'running',
      startedAt: 5000,
      animatePreviews: false,
      auto: { redo: 0, keep: true, animate: true },
      log: [],
      createdAt: 1,
      updatedAt: 5000,
    };
    const h = harness({
      room: async ({ imageUrl }: { imageUrl: string }) => {
        h.calls.push(`room ${imageUrl}`);
        // Animate the kept takes starts under the same id while this take is checked.
        const next = h.saved();
        next.sceneTool.run = restarted as never;
        (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(next);
        return { same: true };
      },
    });
    beginRunRecheck(h.deps);
    // The pass marks the run "checking" before its first take: still the old run then.
    const before = h.patches.length + 1;
    assert.equal(await runRecheckPass(h.deps), 'gone');
    // The take in hand (the kept one: its room, then its marks), and no other take after it.
    assert.deepEqual(h.calls, ['room /one.png', 'marks /one.png']);
    assert.deepEqual(runOf(h.saved()) as unknown, restarted, 'the new run stays the saved one');
    assert.equal(h.patches.length, before, 'no patch with the old run after the other start');
  });

  it('another start saved at Start (startServerRun) stops a pass that waits on it (#215)', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const { savedRunIsAnotherStart, serverRunState } = await import('./run-loop-server');
    const h = harness();
    const write = (h.deps as unknown as { writeState: (s: unknown) => void }).writeState;
    const first = h.saved();
    (first.sceneTool.run as { startedAt?: number }).startedAt = 1;
    write(first);
    beginRunRecheck(h.deps);
    // Animate the kept takes is started: the server holds the run before it renders anything.
    // The page's stored run, as prepared again (no startedAt); the start rides on the bundle.
    const { startedAt: _was, ...prepared } = h.saved().sceneTool.run as Record<string, unknown>;
    const sent = { ...prepared, state: 'prepared' };
    const bundle = { runId: 'run-1', startedAt: 5000, page: { sceneTool: { run: sent, scenes: [] } } };
    const saved = h.saved();
    assert.equal(savedRunIsAnotherStart(bundle as never, saved), true);
    write(serverRunState(bundle as never, saved));
    h.flags.rendering = true; // the new run renders: a pass that wakes now would wait
    const patches = h.patches.length;
    assert.equal(await runRecheckPass(h.deps), 'gone');
    const now = h.saved().sceneTool.run as { state?: string; startedAt?: number };
    assert.deepEqual({ state: now.state, startedAt: now.startedAt }, { state: 'prepared', startedAt: 5000 });
    assert.equal(h.patches.length, patches, 'no patch with the old run after the start');
    assert.deepEqual(Object.keys(h.saved().recheck), ['job-1', 'job-2'], 'carried for its end');
  });

  it('a run paused or rendering again is left alone', async () => {
    const { beginRunRecheck, recheckDue, runRecheckPass } = await import('./run-recheck-server');
    const h = harness();
    const start = h.saved();
    (start.sceneTool.run as { state: string }).state = 'paused';
    (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(start);
    assert.equal(beginRunRecheck(h.deps), false);
    assert.equal(recheckDue(h.saved()), false);
    assert.equal(await runRecheckPass(h.deps), 'gone');
    assert.deepEqual(Object.keys(h.saved().recheck), ['job-2', 'job-1'], 'kept for its end');
  });

  it('nothing left unchecked when it ends: no re-check, the collected entries pruned', async () => {
    const { beginRunRecheck } = await import('./run-recheck-server');
    const h = harness();
    const start = h.saved();
    start.checks = { 'job-1': { at: 1 }, 'job-2': { at: 1 } } as never;
    (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(start);
    assert.equal(beginRunRecheck(h.deps), false);
    assert.equal(h.saved().recheck, undefined);
    assert.equal(runOf(h.saved()).recheck, undefined);
  });

  it('a take counted in "Checks are off" whose checks then run (the LLM on): counted no more', async () => {
    const { beginRunRecheck, runRecheckPass } = await import('./run-recheck-server');
    const run = async (offOnClip: boolean) => {
      const h = harness();
      const start = h.saved();
      const offRoom = [{ check: 'room', reason: 'off', at: 1 }];
      start.checks = {
        'job-1': { unchecked: offRoom, at: 1 },
        ...(offOnClip ? { clip: { unchecked: [{ check: 'drift', reason: 'off', at: 1 }], at: 1 } } : {}),
      } as never;
      const scene = start.sceneTool.scenes[0] as Record<string, unknown>;
      scene.takes = [
        { id: 't1', promptId: 'job-1', imageUrl: '/one.png', at: 1, ...(offOnClip ? { clipPromptId: 'clip' } : {}) },
      ];
      Object.assign(start.sceneTool.run, { checksOff: 2 });
      delete (start.sceneTool.run as { flagged?: unknown }).flagged;
      start.recheck = { 'job-1': { sceneId: 's1', imageUrl: '/one.png', kinds: ['room'], report } } as never;
      (h.deps as unknown as { writeState: (s: unknown) => void }).writeState(start);
      beginRunRecheck(h.deps);
      assert.equal(await runRecheckPass(h.deps), 'done');
      return h.saved();
    };
    const cleared = await run(false);
    assert.equal((cleared.sceneTool.run as { checksOff?: number }).checksOff, 1, 'one fewer');
    assert.equal((cleared.checks['job-1'] as { unchecked?: unknown }).unchecked, undefined);
    // Its clip's drift still off (no clip to look at): still a take with checks off.
    const still = await run(true);
    assert.equal((still.sceneTool.run as { checksOff?: number }).checksOff, 2, 'still counted');
  });
});
