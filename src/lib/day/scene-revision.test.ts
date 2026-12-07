import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dayAsShort, shortScenesUnedited } from './day-as-short';
import {
  addScenePatch,
  createScene,
  deleteScenePatch,
  keepSceneTake,
  NO_SCENE_PATCH,
  normalizeSavedScene,
  normalizeSavedScenes,
  normalizeSceneWorkingBase,
  openScenePatch,
  recordSceneFromWorking,
  removeSceneTake,
  resolveRenderingTakes,
  resolveSceneChecks,
  restoreSceneTake,
  sceneRevOf,
  sceneRevised,
  sceneShotFingerprint,
  scenesWithWorking,
  sceneWorkingBaseOf,
  sceneWorkingPatch,
  setSceneTakeNotes,
  setSceneTakeReview,
  swapSceneForCast,
  upsertScene,
  withKeptNewTake,
  type SavedScene,
  type SceneToolCache,
} from './scenes';
import type { DayToolCache } from '../play/settings';
import { placeShortPackage } from '../film/short-package';

/**
 * Scene revision design, step 1 (2026-12-07): every Scene save raises its revision, the shot's
 * content has a fingerprint, and the working copy records which Scene (revision, shot) it was put
 * in from. Nothing decides anything from them yet: old data reads as before.
 */
const take = (id: string) => ({ id, promptId: id, imageUrl: `/${id}.png`, at: 1 });
const cafe = (extra: Partial<SavedScene> = {}): SavedScene => ({
  ...createScene({
    castId: 'mara',
    name: 'Cafe',
    id: 'cafe',
    slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'We were never here.' },
    mood: { dayMood: 'romantic' },
    outfit: { footwear: 'boots' },
    now: 1,
  }),
  takes: [take('t1'), take('t2')],
  keptTakeId: 't1',
  ...extra,
});
const working = (scene: SavedScene): SceneToolCache =>
  ({ scenes: [scene], ...sceneWorkingPatch(scene) }) as SceneToolCache;

describe('a Scene’s revision as stored', () => {
  it('an old Scene (no revision) loads exactly as before, read as 0', () => {
    const { rev: _rev, ...old } = cafe();
    const loaded = normalizeSavedScene(old, 5)!;
    assert.equal('rev' in loaded, false);
    assert.equal(sceneRevOf(loaded), 0);
    assert.deepEqual(normalizeSavedScene(loaded, 5), loaded);
  });

  it('keeps a revision, and drops a malformed one', () => {
    assert.equal(normalizeSavedScene(cafe({ rev: 7 }))!.rev, 7);
    for (const bad of [-1, 0, Number.NaN, 2.5, Infinity, '3', null, {}]) {
      const loaded = normalizeSavedScene({ ...cafe(), rev: bad })!;
      assert.equal('rev' in loaded, false, String(bad));
      assert.equal(sceneRevOf(loaded), 0);
    }
  });

  it('a new Scene starts at 0', () => {
    assert.equal(sceneRevOf(createScene({ castId: 'mara', name: 'x' })), 0);
    assert.equal('rev' in createScene({ castId: 'mara', name: 'x' }), false);
  });
});

describe('every save raises the revision', () => {
  const gallery = [{ promptId: 'p9', status: 'completed', imageUrl: '/p9.png' }];
  const saves: Array<[string, (scene: SavedScene) => SavedScene, boolean]> = [
    // [save, the scene after it, whether the shot itself changed]
    [
      'the shot edited on the page',
      scene =>
        recordSceneFromWorking(scene, {
          ...working(scene),
          slots: [{ ...scene.slot, line: 'Again.' }],
        }),
      true,
    ],
    [
      'the mood changed on the page',
      scene => recordSceneFromWorking(scene, { ...working(scene), dayMood: 'sport' }),
      true,
    ],
    [
      'the outfit changed on the page',
      scene => recordSceneFromWorking(scene, { ...working(scene), footwear: 'sandals' }),
      true,
    ],
    [
      'a take landing on the card',
      scene =>
        recordSceneFromWorking(scene, {
          ...working(scene),
          stills: [{ slotId: 'evening', promptId: 'p3', imageUrl: '/p3.png', status: 'completed' }],
        }),
      false,
    ],
    ['a take kept', scene => keepSceneTake(scene, 't2', 9), false],
    ['the kept take let go', scene => keepSceneTake(scene, 't1', 9), false],
    ['a take cut from the master', scene => withKeptNewTake(scene, take('m1'), 9), false],
    ['a take reviewed', scene => setSceneTakeReview(scene, 't2', 'rejected', 9), false],
    ['a take rated', scene => setSceneTakeNotes(scene, 't2', { stars: 4 }, 9), false],
    ['a take removed', scene => removeSceneTake(scene, 't2', 9), false],
    ['a take restored', scene => restoreSceneTake(scene, take('old'), { now: 9 })!.scene, false],
    [
      'a take left rendering lands',
      scene => resolveRenderingTakes({ ...scene, renderingTakeIds: ['p9'] }, gallery, 9),
      false,
    ],
    [
      'a take left at the check passes',
      scene => resolveSceneChecks({ ...scene, checkingTakeIds: ['p9'] }, gallery, 9),
      false,
    ],
    [
      'renamed (saved through upsertScene)',
      scene => upsertScene([scene], { ...scene, name: 'Bar', updatedAt: 9 })[0]!,
      false,
    ],
  ];
  for (const from of [0, 4]) {
    for (const [what, save, shotChanged] of saves) {
      it(`${what} (from revision ${from})`, () => {
        const before = cafe(from ? { rev: from } : {});
        const start = before;
        const after = save(start);
        assert.notEqual(after, start);
        assert.equal(sceneRevOf(after), from + 1);
        assert.equal(
          sceneShotFingerprint(after) !== sceneShotFingerprint(before),
          shotChanged,
          'the fingerprint changes with the shot only'
        );
        // Saved into the list again: counted once.
        assert.equal(sceneRevOf(upsertScene([start], after)[0]), from + 1);
      });
    }
  }

  it('a save that changes nothing leaves the revision', () => {
    const scene = cafe({ rev: 3 });
    assert.equal(recordSceneFromWorking(scene, working(scene)), scene);
    assert.equal(keepSceneTake(scene, 'nope'), scene);
    assert.equal(setSceneTakeReview(scene, 't2', null), scene);
    assert.equal(upsertScene([scene], { ...scene })[0]!.rev, 3);
  });

  it('never goes back: an older copy saved over a newer one keeps the newer revision', () => {
    const scene = cafe({ rev: 5 });
    const { rev: _rev, ...older } = scene;
    assert.equal(upsertScene([scene], older)[0]!.rev, 5);
    assert.equal(upsertScene([scene], { ...older, name: 'Bar' })[0]!.rev, 6);
    // Another device's later copy keeps its own revision.
    assert.equal(upsertScene([scene], { ...scene, name: 'Bar', rev: 9 })[0]!.rev, 9);
    assert.equal(sceneRevised(undefined, scene), scene);
  });

  it('the working copy recorded with checks and renders still on the card: one revision', () => {
    const scene = cafe({ rev: 2 });
    const cache = {
      ...working(scene),
      stills: [
        { slotId: 'evening', promptId: 'p5', status: 'running' },
      ],
    } as SceneToolCache;
    const saved = scenesWithWorking(cache, 9)!;
    assert.deepEqual(saved[0]!.renderingTakeIds, ['p5']);
    assert.equal(saved[0]!.rev, 3);
    assert.equal(sceneShotFingerprint(saved[0]!), sceneShotFingerprint(scene));
  });

  it('Short: a card edit put back, and a Scene the script rewrote, are saves', () => {
    const synced = cafe({
      rev: 1,
      shortSynced: { id: 'evening', label: 'Evening', location: 'bar' },
      fromScript: { scriptId: 's1', sceneId: 'a', shotId: 'a-moment' },
    });
    assert.equal(shortScenesUnedited([synced], 's1', 9)![0]!.rev, 2);
    const day = {
      stillsCharacterId: 'mara',
      dayLength: 4,
      slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' }],
    } as unknown as DayToolCache;
    const first = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 1000 })!;
    assert.equal(sceneRevOf(first.scenes[0]), 0, 'made new');
    const edited = {
      ...day,
      slots: [{ ...day.slots![0]!, sceneHints: 'drinks coffee' }],
    } as unknown as DayToolCache;
    const again = dayAsShort({
      day: edited,
      castId: 'mara',
      leadName: 'Mara',
      now: 2000,
      existing: { script: first.script, scenes: first.scenes },
    })!;
    assert.equal(sceneRevOf(again.scenes[0]), 1);
    const same = dayAsShort({
      day: edited,
      castId: 'mara',
      leadName: 'Mara',
      now: 2000,
      existing: { script: again.script, scenes: again.scenes },
    })!;
    assert.equal(sceneRevOf(same.scenes[0]), 1, 'nothing changed: no new revision');
  });

  it('a short package’s Scenes start again at 0 here', () => {
    const scene = cafe({ rev: 6 });
    const placed = placeShortPackage(
      {
        script: { id: 's1', castId: 'mara', name: 'S', source: '', createdAt: 1, updatedAt: 1 },
        scenes: [scene],
        cast: [],
      } as never,
      {
        castIds: new Map(),
        scriptIdTaken: () => false,
        sceneIdTaken: () => false,
        newScriptId: () => 'x',
        newSceneId: () => 'y',
        now: 9,
      }
    );
    assert.equal('rev' in placed.scenes[0]!, false);
  });
});

describe('the shot’s fingerprint', () => {
  it('the same whatever the key order', () => {
    const scene = cafe();
    const reordered = Object.fromEntries(Object.entries(scene).reverse()) as SavedScene;
    reordered.slot = Object.fromEntries(
      Object.entries(scene.slot).reverse()
    ) as SavedScene['slot'];
    assert.equal(sceneShotFingerprint(reordered), sceneShotFingerprint(scene));
    assert.match(sceneShotFingerprint(scene), /^[0-9a-z]{1,12}$/);
  });

  it('not changed by takes, checks, reviews, renders, name, times or revision', () => {
    const scene = cafe();
    const busy = cafe({
      name: 'Other',
      takes: [take('x'), { ...take('y'), review: 'rejected', stars: 2, note: 'meh' }],
      keptTakeId: 'x',
      checkingTakeIds: ['c1'],
      renderingTakeIds: ['r1'],
      removedTakeIds: ['t9'],
      createdAt: 50,
      updatedAt: 60,
      rev: 12,
    });
    assert.equal(sceneShotFingerprint(busy), sceneShotFingerprint(scene));
  });

  it('changed by the line, the place, the mood and the outfit', () => {
    const base = sceneShotFingerprint(cafe());
    const variants: SavedScene[] = [
      cafe({ slot: { ...cafe().slot, line: 'Another line.' } }),
      cafe({ slot: { ...cafe().slot, location: 'bar' } }),
      cafe({ slot: { ...cafe().slot, id: 'night' } }),
      cafe({ dayMood: 'sport' }),
      cafe({ outfit: { footwear: 'sandals' } }),
    ];
    for (const variant of variants) assert.notEqual(sceneShotFingerprint(variant), base);
  });

  it('the working copy just put in reads as its Scene; an outfit of none reads as nothing worn', () => {
    const scene = cafe();
    assert.equal(sceneShotFingerprint(working(scene)), sceneShotFingerprint(scene));
    const { outfit: _outfit, ...bare } = scene;
    assert.equal(sceneShotFingerprint(bare as SavedScene), sceneShotFingerprint(cafe({ outfit: {} })));
  });
});

describe('the working copy’s base record', () => {
  const cache = (scenes: SavedScene[], open?: SavedScene): SceneToolCache =>
    ({
      scenes,
      ...(open ? sceneWorkingPatch(open) : {}),
      openByCast: open ? { mara: open.id } : {},
    }) as SceneToolCache;

  it('an old tools.scene (no base) reads as none; a malformed one is dropped', () => {
    assert.equal(normalizeSceneWorkingBase(undefined), undefined);
    const good = { sceneId: 'cafe', rev: 2, shot: 'abc123' };
    assert.deepEqual(normalizeSceneWorkingBase(good), good);
    assert.deepEqual(normalizeSceneWorkingBase({ ...good, rev: 0 }), { ...good, rev: 0 });
    for (const bad of [
      null,
      'cafe',
      { ...good, sceneId: '' },
      { ...good, shot: '' },
      { ...good, shot: 'NOT A HASH' },
      { ...good, rev: -1 },
      { ...good, rev: 1.5 },
      { ...good, rev: '2' },
      { sceneId: 'cafe', shot: 'abc' },
    ]) {
      assert.equal(normalizeSceneWorkingBase(bad), undefined, JSON.stringify(bad));
    }
    // An old tools.scene records as before.
    const scene = cafe();
    const { workingBase: _base, ...old } = working(scene);
    assert.equal(scenesWithWorking(old as SceneToolCache), null);
  });

  it('every put-in records the Scene, its revision and its shot', () => {
    const a = cafe({ rev: 3 });
    const b = cafe({ id: 'bar', name: 'Bar', rev: 8, slot: { ...cafe().slot, location: 'bar' } });
    const expect = (scene: SavedScene) => sceneWorkingBaseOf(scene);
    assert.deepEqual(sceneWorkingPatch(a).workingBase, {
      sceneId: 'cafe',
      rev: 3,
      shot: sceneShotFingerprint(a),
    });
    assert.deepEqual(openScenePatch(cache([a, b], a), 'bar')!.workingBase, expect(b));
    const added = createScene({ castId: 'mara', name: 'New', id: 'new' });
    assert.deepEqual(addScenePatch(cache([a], a), added).workingBase, expect(added));
    assert.equal(addScenePatch(cache([a], a), added).workingBase!.rev, 0);
    const swapped = swapSceneForCast(cache([a, { ...b, castId: 'theo' }], a), 'theo');
    assert.deepEqual(swapped.workingBase, expect({ ...b, castId: 'theo' }));
    const deleted = deleteScenePatch(cache([a, b], a), 'cafe');
    assert.deepEqual(deleted.workingBase, expect(b));
    // None open: cleared.
    assert.equal('workingBase' in NO_SCENE_PATCH, true);
    assert.equal(NO_SCENE_PATCH.workingBase, undefined);
    assert.equal(swapSceneForCast(cache([a], a), 'nobody').workingBase, undefined);
    assert.equal('workingBase' in swapSceneForCast(cache([a], a), 'nobody'), true);
  });

  it('opening a Scene whose checks go back on the card: the base is the copy saved', () => {
    const a = cafe({ rev: 1 });
    const b = cafe({ id: 'bar', rev: 4, checkingTakeIds: ['c1'] });
    const patch = openScenePatch(cache([a, b], a), 'bar')!;
    const stored = patch.scenes!.find(scene => scene.id === 'bar')!;
    assert.equal(stored.checkingTakeIds, undefined);
    assert.equal(stored.rev, 5);
    assert.deepEqual(patch.workingBase, sceneWorkingBaseOf(stored));
  });

  it('a Scene with no revision is put in at revision 0', () => {
    const { rev: _rev, ...old } = cafe();
    const scenes = normalizeSavedScenes([old]);
    assert.equal(sceneWorkingPatch(scenes[0]!).workingBase!.rev, 0);
  });
});
