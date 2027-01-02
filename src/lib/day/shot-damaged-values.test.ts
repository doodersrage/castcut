import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scrubPlayToolCachesOnCastChange } from '../play/cast-change';
import { buildPlayJobIndex } from '../play/queue-jobs';
import type { ToolSettingsCache } from '../settings/cache';
import {
  addScenePatch,
  createScene,
  recordSceneFromWorking,
  sceneWorkingPatch,
  settleWorking,
  upsertScene,
  type SavedScene,
} from './scenes';

const take = (id: string) => ({ id, promptId: id, imageUrl: `/${id}.png`, createdAt: 5 });
const shot = (castId: string, id: string, change: Record<string, unknown> = {}) =>
  ({ ...createScene({ castId, name: id, id, now: 10 }), ...change }) as SavedScene;
const nora = shot('nora', 'scene-a', { takes: [take('n1')] });
const mateo = shot('mateo', 'scene-b', { takes: [take('m1')] });

/** What a damaged or hand-edited backup may hold where a list belongs. */
const NOT_LISTS = [{}, { length: 1 }, { 0: nora }, 5, 0, 'x', '', false];
const as = (value: unknown) => value as SavedScene[];

const queueIds = (scenes: unknown) => [
  ...buildPlayJobIndex({ scene: { scenes: as(scenes), activeSceneId: 'scene-a' } }).keys(),
];

/** Scene's settings after the Cast changes from nora, whose Shot is open, to mateo. */
const afterCastChange = (scenes: unknown) => {
  const scene = { ...sceneWorkingPatch(nora), scenes: as(scenes), activeSceneId: 'scene-a' };
  const tools = { scene } as unknown as ToolSettingsCache;
  return scrubPlayToolCachesOnCastChange(tools, 'nora', 'mateo').scene!;
};

describe('damaged values in a saved Shot (#782)', () => {
  it('Queue labels: takes that is not a list reads as none', () => {
    for (const takes of NOT_LISTS) {
      assert.deepEqual(queueIds([{ ...nora, takes }, mateo]), ['m1']);
    }
  });

  it('Queue labels: an empty entry in scenes is skipped', () => {
    assert.deepEqual(queueIds([null, nora, mateo]), ['n1', 'm1']);
  });

  it('Queue labels: scenes that is not a list reads as none', () => {
    for (const scenes of NOT_LISTS) assert.deepEqual(queueIds(scenes), []);
  });

  it('changing the Cast: an empty entry is skipped, and every other one stays', () => {
    const noId = { name: 'No id', castId: 'nora', takes: [take('t1')], fromLater: 1 };
    const noCast = { ...shot('', 'no-cast'), takes: [take('t2')] };
    const scene = afterCastChange([null, nora, noId, noCast, mateo]);
    assert.equal(scene.activeSceneId, 'scene-b');
    assert.deepEqual(
      scene.scenes!.map(entry => entry.takes.map(({ id }) => id)),
      [['n1'], ['t1'], ['t2'], ['m1']]
    );
    assert.deepEqual(scene.scenes![1], noId);
    assert.deepEqual(scene.scenes![2], noCast);
  });

  it('changing the Cast: scenes that is not a list is left alone', () => {
    for (const scenes of NOT_LISTS) {
      const scene = afterCastChange(scenes);
      assert.equal(scene.scenes, scenes);
      assert.equal(scene.activeSceneId, 'scene-a');
    }
  });

  it('changing the Cast: a healthy list with nothing to save is not written again', () => {
    const scenes = [nora, mateo];
    assert.equal(afterCastChange(scenes).scenes, scenes);
  });

  it('settleWorking: an empty entry among the Shots does not stop the open one from being saved (#782)', () => {
    const working = {
      ...sceneWorkingPatch(nora),
      slots: [{ ...nora.slot, line: 'Updated line' }],
      scenes: as([null, nora, mateo]),
      activeSceneId: 'scene-a',
    };
    const res = settleWorking(working as never, 99);
    assert.ok(res.scenes);
    assert.equal(res.scenes![1]!.slot.line, 'Updated line');
    assert.equal(res.scenes![2]!.id, 'scene-b');
  });

  it('Shots that are no list stop the save: no Shot is saved over them (#782)', () => {
    const unreadable = /saved Shots can’t be read/;
    for (const scenes of NOT_LISTS) {
      const cache = { ...sceneWorkingPatch(nora), scenes: as(scenes), activeSceneId: 'scene-a' };
      assert.throws(() => settleWorking(cache as never, 99), unreadable);
      assert.throws(() => addScenePatch(cache as never, mateo, 99), unreadable);
      assert.throws(() => upsertScene(as(scenes), mateo), unreadable);
    }
    for (const none of [undefined, null]) assert.equal(upsertScene(as(none), mateo).length, 1);
  });

  it('an open Shot with no card data is saved, and its takes stay (#782)', () => {
    const noCard = { ...nora, slot: undefined } as unknown as SavedScene;
    const cache = { slots: [], stills: [], scenes: [noCard, mateo], activeSceneId: 'scene-a' };
    const { scenes } = settleWorking(cache as never, 99);
    assert.deepEqual((scenes ?? cache.scenes).map(entry => entry.takes.map(t => t.id)), [['n1'], ['m1']]);
  });

  it('recordSceneFromWorking: open Shot missing slot data does not crash (#782)', () => {
    const noSlot = { ...nora, slot: undefined } as unknown as SavedScene;
    assert.equal(recordSceneFromWorking(noSlot, { slots: [] } as never, 99), noSlot);
  });
});
