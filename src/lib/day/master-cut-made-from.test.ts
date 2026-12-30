import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  keptAsYours,
  keptStaleOfYours,
  keptTakeStaleness,
  madeBeforeText,
  masterCutMadeFrom,
  keptMasterCutHolds,
  masterCutStands,
  masterTakePrint,
  staleGroups,
  masterTakeStale,
  normalizeTakeCutFrom,
  staleMarkText,
  takeIsMasterCut,
  takeStaleness,
} from './take-made-from';
import {
  createScene,
  keepSceneTake,
  normalizeSavedScene,
  withKeptNewTake,
  type SavedScene,
  type SceneTake,
} from './scenes';
import type { DaySlot } from './planner';
import { bestSceneTake } from './episode-run';
import {
  nextRunStep,
  normalizeSceneRun,
  runStaleKeptEntries,
  sceneKeptForRun,
  withRunStaleKept,
  type SceneRun,
} from './scene-run';

/** The adult check's list holds none of these takes. */
const CLEAR = () => 'clear' as const;

/**
 * The user's rule (2026-12-07): "record master cuts too. A shot cut from a master records what the
 * shot was and which master take it came from, so it's marked when either changes."
 */
const WIDE_SLOT = {
  id: 'evening',
  label: 'Stairwell',
  location: 'stairwell',
  sceneHints: 'they meet on the stairs',
} as DaySlot;
const CLOSE_SLOT = { ...WIDE_SLOT, sceneHints: 'she looks up at him' } as DaySlot;

const take = (id: string, extra: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at: 1,
  ...extra,
});

const wideWith = (kept: SceneTake, others: SceneTake[] = []): SavedScene => ({
  ...createScene({ castId: 'mara', id: 'wide', name: '7A · Establishing', slot: WIDE_SLOT }),
  takes: [...others, kept],
  keptTakeId: kept.id,
});

const close = (slot: Partial<DaySlot> = {}): SavedScene =>
  createScene({
    castId: 'mara',
    id: 'close',
    name: '7B',
    slot: { ...CLOSE_SLOT, ...slot } as DaySlot,
    mood: { dayMood: 'everyday' },
    now: 1,
  });

const WIDE_TAKE = take('wide-1');
/** What changed in a shot since its kept take was made. */
const staleGroupsOf = (scene: SavedScene) =>
  staleGroups(scene.takes.find(entry => entry.id === scene.keptTakeId), scene);
const WIDE = wideWith(WIDE_TAKE);

/** The close cut from the wide as it is now, and kept (as Shoot from the masters keeps it). */
function cutKept(by: 'hand' | 'run' = 'run', shot: SavedScene = close()): SavedScene {
  return withKeptNewTake(
    shot,
    {
      id: 'master-lead-head-1',
      imageUrl: '/cut.png',
      ...masterCutMadeFrom(shot, WIDE),
    },
    2,
    by
  );
}

describe('a shot cut from a master records what it was made from', () => {
  it('the shot’s groups (as a rendered take) and the master take with its print', () => {
    const shot = close();
    const made = masterCutMadeFrom(shot, WIDE);
    assert.deepEqual(made.cutFrom, {
      scene: 'wide',
      take: 'wide-1',
      print: masterTakePrint(WIDE_TAKE),
    });
    const scene = cutKept();
    const kept = scene.takes.find(entry => entry.id === scene.keptTakeId)!;
    assert.deepEqual(kept.madeFrom, made.madeFrom);
    assert.deepEqual(kept.cutFrom, made.cutFrom);
    // Saved and read back.
    const back = normalizeSavedScene(JSON.parse(JSON.stringify(scene)))!;
    assert.deepEqual(back.takes.find(entry => entry.id === kept.id)?.cutFrom, made.cutFrom);
  });

  it('no master take: the shot only', () => {
    const noKept = { ...WIDE, keptTakeId: undefined };
    const made = masterCutMadeFrom(close(), noKept);
    assert.ok(made.madeFrom);
    assert.equal(made.cutFrom, undefined);
  });

  it('unchanged: not marked', () => {
    const scene = cutKept();
    const scenes = [WIDE, scene];
    assert.deepEqual(keptTakeStaleness(scene, scenes), { still: [], clip: false });
    assert.equal(masterTakeStale(scene.takes.at(-1), scenes), false);
    assert.equal(sceneKeptForRun(scene, scenes), true);
  });

  it('the shot changed: marked as a rendered take is', () => {
    const scene = cutKept();
    const edited = { ...scene, slot: { ...scene.slot, sceneHints: 'she turns away' } };
    const stale = keptTakeStaleness(edited, [WIDE, edited]);
    assert.deepEqual(stale.still, ['beat']);
    assert.equal(staleMarkText(stale.still), 'Made before the beat changed');
  });
});

describe('a master take that changed marks its cuts', () => {
  const scene = cutKept();
  const cutTake = scene.takes.at(-1)!;

  it('the master rendered again (a new take kept)', () => {
    const redone = wideWith(take('wide-2'), [WIDE_TAKE]);
    assert.equal(masterTakeStale(cutTake, [redone, scene]), true);
    const stale = keptTakeStaleness(scene, [redone, scene]);
    assert.deepEqual(stale.still, ['master']);
    assert.equal(staleMarkText(stale.still), 'Made before the master take changed');
    assert.equal(sceneKeptForRun(scene, [redone, scene]), false, 'a run cuts it again');
  });

  it('another take kept on the master (replaced)', () => {
    const older = take('wide-0');
    const replaced = { ...wideWith(WIDE_TAKE, [older]), keptTakeId: 'wide-0' };
    assert.equal(masterTakeStale(cutTake, [replaced, scene]), true);
  });

  it('the kept master take’s picture replaced (a finish)', () => {
    const finished = wideWith({ ...WIDE_TAKE, imageUrl: '/wide-1-finished.png' });
    assert.equal(masterTakeStale(cutTake, [finished, scene]), true);
  });

  it('the master gone, or its take let go', () => {
    assert.equal(masterTakeStale(cutTake, [scene]), true);
    assert.equal(masterTakeStale(cutTake, [{ ...WIDE, keptTakeId: undefined }, scene]), true);
  });

  it('a clip made on the master later does not mark it (the cut is of the still)', () => {
    const animated = wideWith({ ...WIDE_TAKE, clipUrl: '/wide-1.mp4', clipPromptId: 'c1' });
    assert.equal(masterTakeStale(cutTake, [animated, scene]), false);
  });

  it('both changed: both named', () => {
    const redone = wideWith(take('wide-2'));
    const edited = { ...scene, slot: { ...scene.slot, sceneHints: 'she turns away' } };
    const stale = takeStaleness(cutTake, edited, undefined, [redone, edited]);
    assert.deepEqual(stale.still, ['beat', 'master']);
    assert.equal(madeBeforeText(stale.still), 'made before the beat and the master take changed');
  });

  it('without the Cast’s Scenes the master is not compared', () => {
    const redone = wideWith(take('wide-2'));
    assert.equal(masterTakeStale(cutTake, undefined), null);
    assert.deepEqual(keptTakeStaleness(scene).still, []);
    assert.ok(redone);
  });

  it('a take that isn’t a cut has nothing to compare', () => {
    assert.equal(masterTakeStale(take('t1'), [WIDE]), null);
  });

  it('a run ranks a fresh take above the cut whose master changed', () => {
    const redone = wideWith(take('wide-2'));
    const fresh = take('t9', { madeFrom: masterCutMadeFrom(scene, redone).madeFrom, at: 0 });
    const withFresh = { ...scene, takes: [...scene.takes, fresh] };
    const pick = bestSceneTake(withFresh, () => undefined, CLEAR, undefined, [redone, withFresh]);
    assert.equal(pick?.take.id, 't9');
    const onlyCut = bestSceneTake(scene, () => undefined, CLEAR, undefined, [redone, scene]);
    assert.deepEqual(onlyCut?.stale, ['master']);
  });
});

describe('old master cuts and malformed records', () => {
  it('a cut made before this was recorded is unknown: never marked', () => {
    const old = withKeptNewTake(close(), { id: 'master-lead-head-0', imageUrl: '/cut0.png' }, 2);
    const kept = old.takes.at(-1)!;
    assert.equal(kept.cutFrom, undefined);
    assert.equal(kept.madeFrom, undefined);
    const redone = wideWith(take('wide-2'));
    assert.equal(masterTakeStale(kept, [redone, old]), null);
    assert.deepEqual(keptTakeStaleness(old, [redone, old]), { still: [], clip: false });
    assert.equal(sceneKeptForRun(old, [redone, old]), true);
  });

  it('a malformed record reads as unknown', () => {
    for (const raw of [
      null,
      'wide',
      [],
      { scene: 'wide', take: 'wide-1' },
      { scene: 'wide', take: 'wide-1', print: 'NOT A HASH!' },
      { scene: '', take: 'wide-1', print: 'abc' },
      { scene: 'wide', take: 7, print: 'abc' },
      { scene: 'x'.repeat(200), take: 'wide-1', print: 'abc' },
    ]) {
      assert.equal(normalizeTakeCutFrom(raw), undefined, JSON.stringify(raw));
    }
    const stored = normalizeSavedScene({
      ...close(),
      takes: [{ ...take('master-lead-head-1'), cutFrom: { scene: 'wide', print: 'abc' } }],
    })!;
    assert.equal(stored.takes[0]!.cutFrom, undefined);
    assert.equal(masterTakeStale(stored.takes[0], [stored]), null);
  });
});

describe('a cut you kept by hand stays kept when its master changed', () => {
  const RUN = normalizeSceneRun({
    id: 'r1',
    castId: 'mara',
    label: 'Run',
    state: 'running',
    items: [{ sceneId: 'close', include: true }],
    position: 0,
    maxTakes: 10,
    maxMinutes: 60,
    skipKept: true,
    startedAt: 1,
    auto: { keep: true, redo: 1, animate: false },
    log: [],
    createdAt: 1,
    updatedAt: 1,
  }) as SceneRun;

  it('yours and stale: the run renders it, keeps the new take beside it, says so', () => {
    const mine = cutKept('hand');
    const redone = wideWith(take('wide-2'));
    const scenes = [redone, mine];
    assert.deepEqual(keptStaleOfYours(mine, scenes)?.still, ['master']);
    assert.deepEqual(nextRunStep(RUN, scenes, 5), { kind: 'scene', sceneId: 'close' });
    const beside = { ...mine, takes: [...mine.takes, take('master-lead-head-2')] };
    const said = withRunStaleKept(RUN, beside, 'master-lead-head-2', [redone, beside]);
    assert.deepEqual(said.staleKept?.close, {
      takeId: 'master-lead-head-1',
      still: ['master'],
      newTakeId: 'master-lead-head-2',
    });
    // Stored and read back.
    assert.deepEqual(
      normalizeSceneRun(JSON.parse(JSON.stringify(said)))?.staleKept,
      said.staleKept
    );
    assert.deepEqual(
      runStaleKeptEntries(said, [beside]).map(entry => entry.line),
      ['7B: your kept take was made before the master take changed; take 2 is new']
    );
  });

  it('kept by a run: not yours — the run may replace it', () => {
    const runs = cutKept('run');
    const redone = wideWith(take('wide-2'));
    assert.equal(keptStaleOfYours(runs, [redone, runs]), null);
    assert.equal(sceneKeptForRun(runs, [redone, runs]), false);
  });

  it('kept by hand after the master changed: it stays kept, the mark stays on it', () => {
    const redone = wideWith(take('wide-2'));
    // Let go, then kept again by your hand (Keep toggles).
    const cut = cutKept('run');
    const again = keepSceneTake(
      keepSceneTake(cut, cut.keptTakeId!, 8),
      'master-lead-head-1',
      9,
      'hand'
    );
    assert.equal(again.keptTakeId, 'master-lead-head-1');
    assert.equal(again.keptBy?.by, 'hand');
    assert.deepEqual(keptTakeStaleness(again, [redone, again]).still, ['master']);
    assert.deepEqual(keptStaleOfYours(again, [redone, again])?.still, ['master']);
  });
});

/**
 * The user's answer (2026-12-08): "Cuts from 'Shoot from the masters' and from Short runs count as
 * the run's keeps, so they can be re-cut when the master changes. A cut I then keep by hand becomes
 * mine and is left alone. … I'd treat [existing cuts] as the run's unless I've changed their kept
 * take since."
 */
describe('who keeps a cut from a master', () => {
  const redone = wideWith(take('wide-2'));

  it('a cut is told by its id or its cut-from record', () => {
    assert.equal(takeIsMasterCut(take('master-both-waist-1')), true);
    assert.equal(
      takeIsMasterCut(take('p1', { cutFrom: { scene: 'wide', take: 'wide-1', print: 'abc' } })),
      true
    );
    assert.equal(takeIsMasterCut(take('p1')), false);
  });

  it('Shoot from the masters and a run keep their cuts as the run’s: cut again when the master changes', () => {
    const runs = cutKept('run');
    assert.equal(runs.keptBy?.by, 'run');
    assert.equal(keptAsYours(runs), false);
    assert.equal(keptStaleOfYours(runs, [redone, runs]), null);
    assert.equal(sceneKeptForRun(runs, [redone, runs]), false);
  });

  it('a cut you keep by hand is yours', () => {
    const mine = cutKept('hand');
    assert.equal(keptAsYours(mine), true);
    assert.deepEqual(keptStaleOfYours(mine, [redone, mine])?.still, ['master']);
  });

  it('an existing cut with no keeper recorded is the run’s', () => {
    // Kept before the keeper was recorded: no keptBy at all.
    const { keptBy: _by, ...rest } = cutKept('run');
    const unknown: SavedScene = rest;
    assert.equal(unknown.keptBy, undefined);
    assert.equal(keptAsYours(unknown), false);
    assert.equal(keptStaleOfYours(unknown, [redone, unknown]), null);
    assert.equal(sceneKeptForRun(unknown, [redone, unknown]), false, 'a run cuts it again');
    // Saved and read back: still the run's.
    const back = normalizeSavedScene(JSON.parse(JSON.stringify(unknown)))!;
    assert.equal(keptAsYours(back), false);
    // Before cuts recorded their master (no cutFrom): its id says it is a cut.
    const old = withKeptNewTake(close(), { id: 'master-lead-head-0', imageUrl: '/c.png' }, 2);
    const { keptBy: _oldBy, ...oldUnknown } = old;
    assert.equal(keptAsYours(oldUnknown), false);
    // Read from its id alone when the takes aren't given.
    assert.equal(keptAsYours({ keptTakeId: 'master-lead-head-0' }), false);
  });

  it('a keeper recorded for another take is unknown: a cut kept now is still the run’s', () => {
    const scene = { ...cutKept('run'), keptBy: { takeId: 'p-old', by: 'hand' as const } };
    assert.equal(keptAsYours(scene), false);
  });

  it('you changed its kept take since: a take that isn’t a cut, keeper unknown, stays yours (3a)', () => {
    const cut = cutKept('run');
    const yours = keepSceneTake({ ...cut, takes: [...cut.takes, take('p2')] }, 'p2', 9);
    assert.equal(yours.keptBy, undefined);
    assert.equal(keptAsYours(yours), true);
    assert.equal(keptAsYours(keepSceneTake(yours, 'p2', 10)), false, 'nothing kept');
  });
});

describe('Shoot from the masters: which kept cuts it leaves (masterCutStands)', () => {
  const PREFIX = 'master-lead-head-';
  const redone = wideWith(take('wide-2', { at: 50 }));
  const WIDE_NOW = redone.takes.at(-1)!;

  it('its own cut, master unchanged: left; master changed: cut again', () => {
    const runs = cutKept('run');
    assert.equal(masterCutStands(runs, PREFIX, WIDE_TAKE, [WIDE, runs]), true);
    assert.equal(masterCutStands(runs, PREFIX, WIDE_NOW, [redone, runs]), false);
  });

  it('a cut you kept by hand: left alone, even when its master changed', () => {
    const mine = cutKept('hand');
    assert.equal(masterCutStands(mine, PREFIX, WIDE_NOW, [redone, mine]), true);
    // Even when the shot's cut would now be another (a repeat goes closer).
    assert.equal(masterCutStands(mine, 'master-both-waist-', WIDE_NOW, [redone, mine]), true);
  });

  it('an existing cut, keeper unknown: the run’s — cut again when the master changed', () => {
    const { keptBy: _by, ...rest } = cutKept('run');
    const unknown: SavedScene = rest;
    assert.equal(masterCutStands(unknown, PREFIX, WIDE_NOW, [redone, unknown]), false);
    // Cut before the master take was recorded: newer than the master take stands, as before.
    const old = withKeptNewTake(close(), { id: 'master-lead-head-0', imageUrl: '/c.png' }, 60);
    const { keptBy: _oldBy, ...oldRest } = old;
    assert.equal(masterCutStands(oldRest, PREFIX, WIDE_NOW, [redone, oldRest]), true);
    assert.equal(masterCutStands(oldRest, PREFIX, { at: 70 }, [redone, oldRest]), false);
  });

  // The owner's answer 2026-12-10 ("only new cuts"): the partner's close line is cut as their
  // close-up now (#112); a shot already cut keeps its cut until its wide or the shot changes —
  // its framing or who is in frame (masterCutShotChanged), not the beat's words.
  describe('a cut planned another way before (#112)', () => {
    const NOW = 'master-partner-head-';
    const line = close({ partnerLine: 'Not yet.', poseCamera: { shot: 'head' } } as Partial<DaySlot>);
    const kept = cutKept('run', line);
    const changed = (slot: Partial<DaySlot>, extra: Partial<SavedScene> = {}) =>
      ({ ...kept, ...extra, slot: { ...kept.slot, ...slot } }) as SavedScene;

    it('left while its master take and its shot are the same', () => {
      assert.equal(masterCutStands(kept, NOW, WIDE_TAKE, [WIDE, kept]), true);
      assert.equal(keptMasterCutHolds(kept, WIDE_TAKE, [WIDE, kept]), true);
    });

    it('the beat’s words changed: still left (they don’t move the crop)', () => {
      const reworded = changed({ sceneHints: 'he leans on the rail' });
      assert.deepEqual(staleGroupsOf(reworded), ['beat']);
      assert.equal(masterCutStands(reworded, NOW, WIDE_TAKE, [WIDE, reworded]), true);
    });

    it('its framing or who is in frame changed: cut again', () => {
      const reframed = changed({ poseCamera: { shot: 'waist' } });
      assert.equal(masterCutStands(reframed, 'master-both-waist-', WIDE_TAKE, [WIDE, reframed]), false);
      const twoInFrame = changed({}, { allowCompanions: true });
      assert.equal(masterCutStands(twoInFrame, NOW, WIDE_TAKE, [WIDE, twoInFrame]), false);
    });

    it('its master take changed: cut again', () => {
      assert.equal(masterCutStands(kept, NOW, WIDE_NOW, [redone, kept]), false);
    });

    it('cut before shots were recorded, newer than the master take: left (not redone on a guess)', () => {
      const old = withKeptNewTake(line, { id: 'master-both-waist-0', imageUrl: '/c.png' }, 60);
      const { keptBy: _oldBy, ...oldRest } = old;
      assert.equal(masterCutStands(oldRest, NOW, WIDE_NOW, [redone, oldRest]), true);
    });

    it('kept by hand: left even when its shot changed', () => {
      const mine = cutKept('hand', line);
      const reframed = { ...mine, slot: { ...mine.slot, poseCamera: { shot: 'waist' } } } as SavedScene;
      assert.equal(masterCutStands(reframed, 'master-both-waist-', WIDE_NOW, [redone, reframed]), true);
    });
  });

  it('a kept take that isn’t a cut, or none: cut', () => {
    const rendered = keepSceneTake({ ...close(), takes: [take('p1')] }, 'p1', 3, 'hand');
    assert.equal(masterCutStands(rendered, PREFIX, WIDE_TAKE, [WIDE, rendered]), false);
    assert.equal(masterCutStands(close(), PREFIX, WIDE_TAKE, [WIDE]), false);
  });
});
