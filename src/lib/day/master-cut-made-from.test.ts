import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  keptStaleOfYours,
  keptTakeStaleness,
  madeBeforeText,
  masterCutMadeFrom,
  masterTakePrint,
  masterTakeStale,
  normalizeTakeCutFrom,
  staleMarkText,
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
    const pick = bestSceneTake(withFresh, () => undefined, undefined, [redone, withFresh]);
    assert.equal(pick?.take.id, 't9');
    const onlyCut = bestSceneTake(scene, () => undefined, undefined, [redone, scene]);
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
