import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clipLineHash,
  clipLineStale,
  clipLineWordsHash,
  keptAsYours,
  keptStaleOfYours,
  sceneShotGroups,
  takeStaleness,
} from './take-made-from';
import {
  createScene,
  keepSceneTake,
  normalizeSavedScene,
  recordSceneFromWorking,
  restoreSceneTake,
  sceneKeptBy,
  sceneWorkingPatch,
  type SavedScene,
  type SceneTake,
} from './scenes';
import { clearDaySlotLine, normalizeDaySlots, type DaySlot } from './planner';
import { keptClipNeeded } from './continuous-take';
import {
  keptClipLeftAsYours,
  keptTakeNeedsClip,
  nextRunStep,
  normalizeSceneRun,
  runProgress,
  runStaleKeptEntries,
  sceneKeptForRun,
  withRunStaleKept,
  type SceneRun,
} from './scene-run';

/**
 * The user's two rules (2026-12-07):
 * 1. "Loose Scenes: when the app clears the line itself (a new take on a Scene not from a script),
 *    don't show 'made before the line changed' on older clips. Mark only when I changed the line.
 *    If you can't tell the two apart, record who cleared it from now on and treat earlier cases as
 *    unknown."
 * 2. "A take I kept by hand stays kept even when it's stale. The run adds its new take beside it,
 *    says so in 'What it did' ('Cafe: your kept take was made before the beat changed; take 6 is
 *    new'), and doesn't animate over my choice."
 */
const SLOT = {
  id: 'evening',
  label: 'Cafe',
  location: 'cafe',
  sceneHints: 'sits by the window',
  line: 'We were never here.',
} as DaySlot;

const sceneOf = (slot: Partial<DaySlot> = {}): SavedScene =>
  createScene({
    castId: 'mara',
    id: 'cafe',
    name: 'Cafe',
    slot: { ...SLOT, ...slot } as DaySlot,
    mood: { dayMood: 'everyday' },
    now: 1,
  });

/** The slot as the page keeps it (normalised on every edit, as updateSlot does). */
const normal = (slot: DaySlot): DaySlot => normalizeDaySlots([slot]).find(s => s.id === slot.id)!;

const clipTake = (id: string, from: SavedScene, clipLine = clipLineHash(from.slot)): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at: 1,
  madeFrom: sceneShotGroups(from),
  clipUrl: `/${id}.mp4`,
  clipLine,
});

describe('a line the app cleared is not your change (rule 1)', () => {
  const made = sceneOf();
  const take = clipTake('t1', made);

  it('clearDaySlotLine records the clear as the app’s, and the slot keeps it', () => {
    const cleared = clearDaySlotLine(made.slot);
    assert.equal(cleared.line, undefined);
    assert.equal(cleared.lineClearedByApp, clipLineWordsHash(cleared));
    assert.equal(normal(cleared).lineClearedByApp, cleared.lineClearedByApp);
    // And on the Scene, recorded from the page's working copy.
    const after = recordSceneFromWorking(made, { slots: [cleared] }, 5);
    assert.equal(after.slot.lineClearedByApp, cleared.lineClearedByApp);
    assert.equal(normalizeSavedScene(after)?.slot.lineClearedByApp, cleared.lineClearedByApp);
  });

  it('a clip made before the app cleared the line is not marked', () => {
    const cleared = { ...made, slot: normal(clearDaySlotLine(made.slot)) };
    assert.equal(clipLineStale(take, cleared), null);
    assert.deepEqual(takeStaleness(take, cleared), { still: [], clip: false });
    // Not a clip to make again either, whoever kept it.
    const kept: SavedScene = {
      ...cleared,
      takes: [take],
      keptTakeId: 't1',
      keptBy: { takeId: 't1', by: 'run' },
    };
    assert.equal(keptClipNeeded(kept, [kept]), false);
  });

  it('a line you type after the app cleared it marks the clips made before', () => {
    const cleared = normal(clearDaySlotLine(made.slot));
    const typed = normal({ ...cleared, line: 'Stay a while.' });
    assert.equal(typed.lineClearedByApp, undefined, 'the app’s record goes with your edit');
    assert.equal(clipLineStale(take, { slot: typed }), true);
    // A clip made after the clear (it said nothing) is marked too: it was made before your line.
    const silent = clipTake('t2', { ...made, slot: cleared });
    assert.equal(clipLineStale(silent, { slot: typed }), true);
    // Typed, then cleared again by you: yours — marked.
    const clearedByYou = normal({ ...typed, line: undefined });
    assert.equal(clearedByYou.lineClearedByApp, undefined);
    assert.equal(clipLineStale(take, { slot: clearedByYou }), true);
  });

  it('the same words typed again read as unchanged', () => {
    const cleared = normal(clearDaySlotLine(made.slot));
    const again = normal({ ...cleared, line: 'We were never here.' });
    assert.equal(clipLineStale(take, { slot: again }), false);
  });

  it('a line you cleared yourself (no record) marks clips recorded since', () => {
    const { line: _gone, ...rest } = made.slot;
    assert.equal(clipLineStale(take, { slot: normal(rest as DaySlot) }), true);
  });

  it('a clip recorded before the app’s clears were, on an empty line with no record: unknown', () => {
    const before = clipTake('t1', made, clipLineWordsHash(made.slot)); // a bare hash: 3a's record
    const { line: _gone, ...rest } = made.slot;
    assert.equal(clipLineStale(before, { slot: normal(rest as DaySlot) }), null);
    // A line typed since is yours: marked, old record or new.
    assert.equal(clipLineStale(before, { slot: normal({ ...made.slot, line: 'Tea, then.' }) }), true);
    assert.equal(clipLineStale(before, { slot: made.slot }), false);
  });

  it('a stored app-clear record that no longer matches the words is dropped', () => {
    const forged = normal({ ...made.slot, lineClearedByApp: clipLineWordsHash({}) });
    assert.equal(forged.lineClearedByApp, undefined);
    assert.equal(normal({ ...SLOT, lineClearedByApp: 'NOT A HASH' } as DaySlot).lineClearedByApp, undefined);
  });
});

describe('who kept the take (rule 2)', () => {
  const scene: SavedScene = {
    ...sceneOf(),
    takes: [
      { id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 1 },
      { id: 't2', promptId: 't2', imageUrl: '/t2.png', at: 2 },
    ],
  };

  it('your Keep and a run’s keep are recorded; keeping it again lets both go', () => {
    const mine = keepSceneTake(scene, 't1', 5, 'hand');
    assert.deepEqual(mine.keptBy, { takeId: 't1', by: 'hand' });
    assert.equal(sceneKeptBy(mine), 'hand');
    const run = keepSceneTake(mine, 't2', 6, 'run');
    assert.equal(sceneKeptBy(run), 'run');
    const unkept = keepSceneTake(run, 't2', 7, 'run');
    assert.equal(unkept.keptTakeId, undefined);
    assert.equal(unkept.keptBy, undefined);
    // Kept with no keeper said: unknown.
    assert.equal(sceneKeptBy(keepSceneTake(scene, 't1', 5)), undefined);
  });

  it('a record for another take than the kept one is unknown, and the normaliser drops it', () => {
    const moved: SavedScene = { ...scene, keptTakeId: 't2', keptBy: { takeId: 't1', by: 'run' } };
    assert.equal(sceneKeptBy(moved), undefined);
    assert.equal(keptAsYours(moved), true);
    assert.equal(normalizeSavedScene(moved)?.keptBy, undefined);
    const bad = normalizeSavedScene({ ...scene, keptTakeId: 't1', keptBy: { takeId: 't1', by: 'robot' } });
    assert.equal(bad?.keptBy, undefined);
    const good = normalizeSavedScene({ ...scene, keptTakeId: 't1', keptBy: { takeId: 't1', by: 'run' } });
    assert.deepEqual(good?.keptBy, { takeId: 't1', by: 'run' });
  });

  it('kept before the keeper was recorded reads as yours; a run’s as the run’s', () => {
    assert.equal(keptAsYours({ ...scene, keptTakeId: 't1' }), true);
    assert.equal(keptAsYours({ ...scene, keptTakeId: 't1', keptBy: { takeId: 't1', by: 'hand' } }), true);
    assert.equal(keptAsYours({ ...scene, keptTakeId: 't1', keptBy: { takeId: 't1', by: 'run' } }), false);
    assert.equal(keptAsYours(scene), false, 'nothing kept');
  });

  it('a take put back from the trash is kept by you', () => {
    const restored = restoreSceneTake(scene, { id: 't9', imageUrl: '/t9.png', at: 1 }, { keep: true, now: 9 });
    assert.equal(sceneKeptBy(restored!.scene), 'hand');
  });
});

describe('your stale kept take stays kept (rule 2)', () => {
  const was = sceneOf();
  const now = sceneOf({ sceneHints: 'reads the paper' });
  const kept = (scene: SavedScene, take: SceneTake, by?: 'hand' | 'run'): SavedScene => ({
    ...scene,
    takes: [take],
    keptTakeId: take.id,
    ...(by ? { keptBy: { takeId: take.id, by } } : {}),
  });
  const RUN = {
    id: 'r1',
    castId: 'mara',
    label: 'Run',
    state: 'running',
    items: [{ sceneId: 'cafe', include: true }],
    position: 0,
    maxTakes: 10,
    maxMinutes: 60,
    skipKept: true,
    startedAt: 1,
    auto: { keep: true, redo: 1, animate: true },
    log: [],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SceneRun;

  it('a stale still kept by hand: the run still renders the Scene (a fresh take beside it)', () => {
    const scene = kept(now, clipTake('t1', was), 'hand');
    assert.deepEqual(keptStaleOfYours(scene), { still: ['beat'], clip: false });
    assert.equal(sceneKeptForRun(scene), false);
    assert.deepEqual(nextRunStep(RUN, [scene], 2), { kind: 'scene', sceneId: 'cafe' });
  });

  it('kept by the run: unchanged 3a — not yours, its clip made again', () => {
    const scene = kept(now, clipTake('t1', was), 'run');
    assert.equal(keptStaleOfYours(scene), null);
    const lineNow = kept(sceneOf({ line: 'Tea, then.' }), clipTake('t1', was), 'run');
    assert.equal(keptClipNeeded(lineNow, [lineNow]), true);
    assert.equal(keptTakeNeedsClip(RUN, lineNow, [lineNow]), true);
    assert.deepEqual(nextRunStep(RUN, [lineNow], 2), { kind: 'animate', sceneId: 'cafe' });
    assert.equal(keptClipLeftAsYours(RUN, lineNow), false);
  });

  for (const by of ['hand', undefined] as const) {
    it(`a clip made before you changed the line, kept ${by ? 'by hand' : 'by an unknown keeper'}: not animated over`, () => {
      const scene = kept(sceneOf({ line: 'Tea, then.' }), clipTake('t1', was), by);
      assert.deepEqual(keptStaleOfYours(scene), { still: [], clip: true });
      assert.equal(sceneKeptForRun(scene), true, 'its still matches: no new take');
      assert.equal(keptClipNeeded(scene, [scene]), false);
      assert.equal(keptClipLeftAsYours(RUN, scene), true);
      assert.deepEqual(nextRunStep(RUN, [scene], 2), { kind: 'kept-stale', sceneId: 'cafe' });
      assert.deepEqual(runProgress(RUN, [scene]), { done: 0, total: 1 });
      // A run that doesn't animate leaves it alone, as any kept Scene.
      const still = { ...RUN, auto: { keep: true, redo: 1, animate: false } } as SceneRun;
      assert.deepEqual(nextRunStep(still, [scene], 2), { kind: 'done', reason: 'finished' });
      // Once that step is done, the run goes on.
      const done = { ...RUN, outcomes: { cafe: 'skipped' } } as SceneRun;
      assert.deepEqual(nextRunStep(done, [scene], 2), { kind: 'done', reason: 'finished' });
    });
  }

  it('What it did: the new take beside yours, by its place in the strip', () => {
    const scene = kept(now, clipTake('t1', was), 'hand');
    const withNew: SavedScene = {
      ...scene,
      takes: [...scene.takes, ...[2, 3, 4, 5, 6].map(n => ({ id: `t${n}`, promptId: `t${n}`, imageUrl: `/t${n}.png`, at: n }))],
    };
    const run = withRunStaleKept(RUN, withNew, 't6');
    assert.deepEqual(run.staleKept, { cafe: { takeId: 't1', still: ['beat'], newTakeId: 't6' } });
    assert.deepEqual(runStaleKeptEntries(run, [withNew]), [
      { sceneId: 'cafe', sceneName: 'Cafe', line: 'Cafe: your kept take was made before the beat changed; take 6 is new' },
    ]);
    // Kept another since: the line goes.
    assert.deepEqual(runStaleKeptEntries(run, [{ ...withNew, keptTakeId: 't6' }]), []);
    // Stored and read back.
    assert.deepEqual(normalizeSceneRun(JSON.parse(JSON.stringify(run)))?.staleKept, run.staleKept);
  });

  it('What it did: a clip left as you chose', () => {
    const scene = kept(sceneOf({ line: 'Tea, then.' }), clipTake('t1', was), 'hand');
    const run = withRunStaleKept(RUN, scene);
    assert.deepEqual(runStaleKeptEntries(run, [scene]).map(entry => entry.line), [
      'Cafe: your kept take’s clip was made before the line changed; not animated over your choice',
    ]);
  });

  it('nothing said for a matching take, a run’s take, or an empty run record', () => {
    assert.equal(withRunStaleKept(RUN, kept(was, clipTake('t1', was), 'hand')), RUN);
    assert.equal(withRunStaleKept(RUN, kept(now, clipTake('t1', was), 'run')), RUN);
    assert.deepEqual(runStaleKeptEntries(null, []), []);
  });

  it('a malformed stored entry is dropped', () => {
    const raw = {
      ...RUN,
      staleKept: {
        a: { takeId: 't1', still: ['beat', 'nonsense'] },
        b: { takeId: '', still: ['beat'] },
        c: { takeId: 't1' },
        d: 'x',
      },
    };
    assert.deepEqual(normalizeSceneRun(raw)?.staleKept, { a: { takeId: 't1', still: ['beat'] } });
  });

  it('the Scene’s working copy carries the keeper through a page round trip', () => {
    const scene = kept(now, clipTake('t1', was), 'hand');
    const back = recordSceneFromWorking(scene, sceneWorkingPatch(scene), 9);
    assert.deepEqual(back.keptBy, { takeId: 't1', by: 'hand' });
  });
});
