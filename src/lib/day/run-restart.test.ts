/**
 * A run prepared again under the same id ("Animate the kept takes", "Animate the previews" after a
 * run the server rendered) starts as the new run it is: the server must not resume the finished
 * run it saved under that id (#215). A Resume of the same start still picks up where it stopped.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it, mock } from 'node:test';
import { animateKeptRun, animatePreviewsRun, type SceneRun } from './scene-run';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
process.env.PROMPT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-restart-'));
/** Loaded after the mock (run-loop-server imports server-only modules). */
const serverRunState: typeof import('./run-loop-server').serverRunState = (...args) =>
  loaded!(...args);
let loaded: typeof import('./run-loop-server').serverRunState | null = null;
before(async () => {
  loaded = (await import('./run-loop-server')).serverRunState;
});

const T0 = 1_765_000_000_000;

function stillsRun(over: Partial<SceneRun> = {}): SceneRun {
  return {
    id: 'run-stills',
    castId: 'cast-a',
    scriptId: 'script-a',
    label: 'Test',
    items: [
      { sceneId: 's1', include: true },
      { sceneId: 's2', include: true },
    ],
    maxTakes: 9,
    maxMinutes: 30,
    skipKept: false,
    onServer: true,
    state: 'done',
    position: 2,
    outcomes: { s1: 'landed', s2: 'landed' },
    startedAt: T0,
    log: [],
    createdAt: T0,
    updatedAt: T0 + 60_000,
    ...over,
  } as SceneRun;
}

/** What the server saved when that run ended (its working copy, run-service-server.ts). */
function savedState(run: SceneRun) {
  return { sceneTool: { run, scenes: [] }, patches: [], checks: {} };
}

/** The bundle a Start sends: the run as the page starts it (useSceneRun.ts start()). */
/**
 * The bundle a Start sends, as the page builds it (useSceneRun.ts start(), captureRunBundle): the
 * page's stored settings — the run still as prepared or paused, the running copy is saved after —
 * and the start's own startedAt on the bundle.
 */
function startBundle(run: SceneRun, now: number) {
  return { runId: run.id, startedAt: run.startedAt ?? now, page: { sceneTool: { run, scenes: [] } } };
}

describe('a run prepared again under its id starts fresh on the server (#215)', () => {
  it('a first start takes the bundle’s start; a restart with the same bundle resumes it', () => {
    const prepared = stillsRun({ state: 'prepared', outcomes: {}, startedAt: undefined });
    const bundle = startBundle(prepared, T0);
    const first = serverRunState(bundle as never, null)!;
    assert.equal(first.sceneTool.run?.startedAt, T0, 'the start the page sent');
    // The server renders a while, saves its copy, and restarts: the stored bundle resumes it.
    const saved = savedState({ ...first.sceneTool.run!, state: 'running', outcomes: { s1: 'landed' } });
    assert.equal(serverRunState(bundle as never, saved)!.sceneTool, saved.sceneTool);
  });

  it('Animate the kept takes after a server run: the new run, not the finished one', () => {
    const done = stillsRun();
    const again = animateKeptRun(done, T0 + 120_000);
    assert.equal(again.id, done.id, 'the same id, as the page keeps it');
    const state = serverRunState(startBundle(again, T0 + 130_000) as never, savedState(done))!;
    // The new run as the page prepared it, with the start it was sent for (the loop sets running).
    assert.equal(state.sceneTool.run?.state, 'prepared');
    assert.equal(state.sceneTool.run?.startedAt, T0 + 130_000);
    assert.equal(state.sceneTool.run?.auto?.animate, true);
    assert.deepEqual(state.sceneTool.run?.outcomes ?? {}, {}, 'not the stills run’s outcomes');
  });

  it('Animate the previews after a server run: the same', () => {
    const done = stillsRun({ tier: 'preview' } as Partial<SceneRun>);
    const again = animatePreviewsRun(done, T0 + 120_000);
    const state = serverRunState(startBundle(again, T0 + 130_000) as never, savedState(done))!;
    // The new run as the page prepared it, with the start it was sent for (the loop sets running).
    assert.equal(state.sceneTool.run?.state, 'prepared');
    assert.equal(state.sceneTool.run?.startedAt, T0 + 130_000);
    assert.equal(state.sceneTool.run?.animatePreviews, true);
  });

  it('a Resume of the same start still resumes what the server saved', () => {
    const paused = stillsRun({ state: 'paused', outcomes: { s1: 'landed' }, position: 1 });
    const saved = savedState(paused);
    const state = serverRunState(startBundle(paused, T0 + 300_000) as never, saved)!;
    assert.equal(state.sceneTool, saved.sceneTool, 'the saved working copy');
    assert.deepEqual(state.sceneTool.run?.outcomes, { s1: 'landed' });
  });

  it('without a startedAt on both sides (a run from before it) it resumes as before', () => {
    const old = stillsRun({ state: 'paused', startedAt: undefined });
    const saved = savedState(old);
    const bundle = { runId: old.id, page: { sceneTool: { run: old } } };
    assert.equal(serverRunState(bundle as never, saved)!.sceneTool, saved.sceneTool);
    // The server gave its copy a startedAt; the bundle has none: still a resume.
    const stamped = savedState(stillsRun({ state: 'paused', startedAt: T0 }));
    assert.equal(serverRunState(bundle as never, stamped)!.sceneTool, stamped.sceneTool);
  });
});

describe('another start keeps what the earlier start left to check again (#215)', () => {
  it('its re-check queue and those takes’ checks carry over; its end queues them with its own', async () => {
    const { beginRunRecheck } = await import('./run-recheck-server');
    const busy = { check: 'room', reason: 'busy', at: 1 };
    const entry = (imageUrl: string) => ({ sceneId: 's1', imageUrl, kinds: ['room'] });
    const done = stillsRun({
      recheck: { state: 'waiting', total: 1, cleared: 0, flagged: 0, at: 1 },
    } as Partial<SceneRun>);
    const saved = {
      ...savedState(done),
      checks: { 'job-old': { unchecked: [busy], at: 1 }, 'job-other': { face: 0.9, at: 1 } },
      recheck: { 'job-old': entry('/old.png') },
    };
    const again = animateKeptRun(done, T0 + 120_000);
    const state = serverRunState(startBundle(again, T0 + 130_000) as never, saved)!;
    // The new run as the page prepared it, with the start it was sent for (the loop sets running).
    assert.equal(state.sceneTool.run?.state, 'prepared');
    assert.equal(state.sceneTool.run?.startedAt, T0 + 130_000);
    assert.equal(state.sceneTool.run?.recheck, undefined, 'the earlier start’s record goes');
    assert.deepEqual(Object.keys(state.recheck ?? {}), ['job-old']);
    assert.deepEqual(Object.keys(state.checks), ['job-old'], 'only the queued takes’ checks');

    // The new run ends with an unchecked take of its own (collected while it rendered).
    state.sceneTool.run = { ...state.sceneTool.run!, state: 'done' };
    state.checks['job-new'] = { unchecked: [busy], at: 2 } as never;
    state.recheck = { ...state.recheck, 'job-new': entry('/new.png') } as never;
    let json = JSON.stringify(state);
    const store = {
      readState: () => JSON.parse(json) as unknown,
      writeState: (next: unknown) => void (json = JSON.stringify(next)),
      appendPatch: () => undefined,
      now: () => T0 + 200_000,
    };
    assert.equal(beginRunRecheck(store as never), true);
    const after = JSON.parse(json) as {
      recheck: Record<string, unknown>;
      sceneTool: { run: { recheck?: { total: number; state: string } } };
    };
    assert.deepEqual(Object.keys(after.recheck).sort(), ['job-new', 'job-old']);
    assert.equal(after.sceneTool.run.recheck?.total, 2);
    assert.equal(after.sceneTool.run.recheck?.state, 'waiting');
  });
});

describe('another start animates the earlier start’s takes with their still prompts (audit A6)', () => {
  // A two-person adult still, as the run queued it (the Rapid duo recipe), and a clothed two-person
  // one (read as one person without its prompt, so sent to WAN when LTX is kept off solos).
  const duo = 'Explicit sex photo: a woman and a man on the bed, both nude.';
  const together = 'A woman and a man together at the kitchen table, both fully in frame, sharing coffee.';
  const video = { dayClips: 'ltx' as const, ltxClothedSolo: false };

  it('the clip engine the run picks is the one the page picks from the Gallery', async () => {
    const { dayClipEngineFor } = await import('./clip-engine');
    const done = stillsRun();
    const saved = { ...savedState(done), takePrompts: { 'job-duo': duo, 'job-pair': together, bad: 7 } };
    const again = animateKeptRun(done, T0 + 120_000);
    const state = serverRunState(startBundle(again, T0 + 130_000) as never, saved)!;
    assert.deepEqual(state.takePrompts, { 'job-duo': duo, 'job-pair': together });

    // The page: the still's prompt from its Gallery entry (useDayPlannerToolOrchestrationPart2).
    const gallery = [
      { promptId: 'job-duo', prompt: duo },
      { promptId: 'job-pair', prompt: together },
    ];
    for (const [promptId, dayMood] of [
      ['job-duo', 'intimate'],
      ['job-pair', 'everyday'],
    ] as const) {
      const page = dayClipEngineFor({
        stillPrompt: gallery.find(entry => entry.promptId === promptId)?.prompt,
        dayMood,
        video,
      });
      // The server: the run's own record (run-service-server.ts: id => now.takePrompts?.[id]).
      const run = dayClipEngineFor({ stillPrompt: state.takePrompts?.[promptId], dayMood, video });
      assert.equal(run, page, `${promptId}: the run picks the page's engine`);
      assert.notEqual(page, dayClipEngineFor({ stillPrompt: undefined, dayMood, video }), `${promptId}: the prompt decides`);
    }
  });

  it('an earlier start with no prompts recorded leaves none', () => {
    const done = stillsRun();
    const state = serverRunState(
      startBundle(animateKeptRun(done, T0 + 120_000), T0 + 130_000) as never,
      savedState(done)
    )!;
    assert.equal(state.takePrompts, undefined);
  });
});
