/**
 * Two copies of a Shot meet (#961): the later one is taken whole with the takes it lacks. One of
 * those takes may be the chosen one: its choice comes along, and its shot stays in the film.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { SettingsCache } from '../settings/cache';
import { mergeSettingsCache } from '../storage/merge';
import { withMergedToolRecords } from '../storage/tool-record-merge';
import {
  createScene,
  keepSceneTake,
  normalizeSavedScenes,
  removeSceneTake,
  restoreSceneTake,
  sceneCutShots,
  type SavedScene,
  type SceneKeeper,
  type SceneTake,
} from './scenes';
import { keptTakeStaleness, sceneShotGroups } from './take-made-from';

const START = 1000;
const slot = {
  id: 'morning',
  label: 'Morning',
  location: 'harbour',
  sceneHints: 'she walks along the quay',
} as SavedScene['slot'];
const shot = createScene({ castId: 'nora', name: 'Quay', id: 'quay', slot, now: START });
const take = (id: string, extra: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/view/${id}.png`,
  at: START,
  madeFrom: sceneShotGroups(shot),
  ...extra,
});
const withTakes = (ids: string[], updatedAt = START): SavedScene => ({
  ...shot,
  takes: ids.map(id => take(id)),
  updatedAt,
});
const chosen = (id: string, at: number, by?: SceneKeeper, ids = [id]) =>
  keepSceneTake(withTakes(ids), id, at, by);
const changed = (scene: SavedScene, at: number, change: Partial<SavedScene['slot']>): SavedScene => ({
  ...scene,
  slot: { ...scene.slot, ...change },
  updatedAt: at,
});
const WORDS = { sceneHints: 'she walks along the quay slowly' };

type Tools = { scene: { scenes: SavedScene[]; removedSceneAt?: Record<string, number> } };
const tools = (scene: SavedScene, removedSceneAt?: Record<string, number>): Tools => ({
  scene: { scenes: [scene], ...(removedSceneAt ? { removedSceneAt } : {}) },
});
/** Both ways round, and once more with what came out: always the same Shot, as the app reads it. */
function joined(one: SavedScene | Tools, two: SavedScene | Tools, again = true): SavedScene {
  const [a, b] = [one, two].map(side => ('scene' in side ? side : tools(side))) as [Tools, Tools];
  const read = (merged: Tools) => normalizeSavedScenes(merged.scene.scenes)[0]!;
  const sorted = (scene: SavedScene) => ({
    ...scene,
    takes: [...scene.takes].sort((x, y) => x.id.localeCompare(y.id)),
  });
  const first = withMergedToolRecords(a, b);
  const others = [withMergedToolRecords(b, a)];
  if (again) others.push(withMergedToolRecords(first, a), withMergedToolRecords(b, first));
  for (const other of others) assert.deepEqual(sorted(read(other)), sorted(read(first)));
  return read(first);
}
const film = (scene: SavedScene) => sceneCutShots([scene], 'nora').map(entry => entry.url);

describe('a chosen take when two copies of its Shot meet', () => {
  for (const by of ['hand', 'run', undefined] as const)
    it(`words changed later where the take wasn’t known: still chosen (by: ${by ?? 'not said'})`, () => {
      const scene = joined(chosen('new', 2000, by), changed(shot, 3000, WORDS));
      assert.equal(scene.keptTakeId, 'new');
      assert.deepEqual(scene.keptBy, by && { takeId: 'new', by });
      assert.equal(scene.slot.sceneHints, WORDS.sceneHints);
      assert.equal(scene.updatedAt, 3000);
      assert.deepEqual(film(scene), ['/view/new.png']);
    });

  it('an empty Shot with the same id, made later', () => {
    const empty = createScene({ castId: 'nora', name: 'Quay', id: 'quay', slot, now: 3000 });
    assert.deepEqual(film(joined(chosen('new', 2000, 'hand'), empty)), ['/view/new.png']);
  });

  it('saved again by the page that never read it: still chosen', () => {
    const once = joined(chosen('new', 2000, 'hand'), changed(shot, 3000, WORDS));
    const again = joined(once, changed(shot, 4000, { sceneHints: 'she waits' }));
    assert.equal(again.keptTakeId, 'new');
    assert.equal(again.slot.sceneHints, 'she waits');
  });

  it('chosen at the very time of the other change', () => {
    const [there, here] = [tools(chosen('new', 3000)), tools(changed(shot, 3000, {}))];
    for (const merged of [withMergedToolRecords(there, here), withMergedToolRecords(here, there)])
      assert.equal(merged.scene.scenes[0]!.keptTakeId, 'new');
  });

  for (const [what, change, group] of [
    ['the words', WORDS, 'beat'],
    ['the camera', { poseCamera: { shot: 'head' } as SavedScene['slot']['poseCamera'] }, 'pose'],
    ['the place', { location: 'the old lighthouse' }, 'place'],
  ] as const)
    it(`it is marked as made before ${what} changed`, () => {
      const scene = joined(chosen('new', 2000, 'hand'), changed(shot, 3000, change));
      assert.equal(scene.keptTakeId, 'new');
      assert.deepEqual(keptTakeStaleness(scene).still, [group]);
    });

  it('one you chose stays over one a run chose later without knowing it', () => {
    const run = chosen('run-take', 3000, 'run');
    const scene = joined(chosen('mine', 2000, 'hand'), run);
    assert.equal(scene.keptTakeId, 'mine');
    assert.deepEqual(scene.keptBy, { takeId: 'mine', by: 'hand' });
    assert.deepEqual(scene.takes.map(({ id }) => id).sort(), ['mine', 'run-take']);
    // Not when either choice doesn't say whose it is.
    assert.equal(joined(chosen('mine', 2000), run).keptTakeId, 'run-take');
    const unsaid = chosen('run-take', 3000);
    assert.equal(joined(chosen('mine', 2000, 'hand'), unsaid).keptTakeId, 'run-take');
    // Nor over a run that had it.
    const knew = chosen('run-take', 3000, 'run', ['mine', 'run-take']);
    assert.equal(joined(chosen('mine', 2000, 'hand'), knew).keptTakeId, 'run-take');
  });
});

describe('no choice comes back that isn’t one', () => {
  it('the later copy has the take and no choice', () => {
    const letGo = keepSceneTake(chosen('new', 2000, 'hand'), 'new', 3000);
    assert.equal(letGo.keptTakeId, undefined);
    const scene = joined(chosen('new', 2000, 'hand'), letGo);
    assert.equal(scene.keptTakeId, undefined);
    // An old copy saved once more, and one changed since.
    assert.equal(joined(letGo, changed(shot, 1500, {})).keptTakeId, undefined);
    assert.equal(joined(letGo, changed(shot, 4000, WORDS)).keptTakeId, undefined);
  });

  it('two different choices: the later one, with its own mark', () => {
    const scene = joined(chosen('one', 2000, 'hand'), chosen('two', 3000, 'hand'));
    assert.equal(scene.keptTakeId, 'two');
    assert.deepEqual(scene.keptBy, { takeId: 'two', by: 'hand' });
  });

  // Over 200 removed takes the joined copy forgets the oldest: only this join is looked at then.
  const gone = (count: number) => ['new', ...Array.from({ length: count - 1 }, (_, i) => `old-${i}`)];
  for (const count of [1, 200, 201, 260]) {
    it(`the take was removed in the later copy (${count} removed)`, () => {
      const later = { ...shot, updatedAt: 3000, removedTakeIds: gone(count) };
      const scene = joined(chosen('new', 2000, 'hand'), later, count <= 200);
      assert.equal(scene.keptTakeId, undefined);
      assert.deepEqual(scene.takes, []);
    });
    it(`the take was removed in the earlier copy (${count} removed)`, () => {
      const odd = { ...chosen('new', 2000, 'hand'), removedTakeIds: gone(count) };
      assert.equal(joined(odd, changed(shot, 3000, WORDS), count <= 200).keptTakeId, undefined);
    });
  }

  it('a removed take stays removed, by its job’s id too', () => {
    const removed = removeSceneTake(chosen('new', 2000, 'hand'), 'new', 3000);
    assert.deepEqual(removed.removedTakeIds, [take('new').promptId]);
    const scene = joined(chosen('new', 2500, 'hand'), removed);
    assert.deepEqual(scene.takes, []);
    assert.equal(scene.keptTakeId, undefined);
  });

  it('a take removed and put back stays, chosen as it was', () => {
    const removed = removeSceneTake(chosen('new', 1500, 'hand'), 'new', 1600);
    const back = restoreSceneTake(removed, take('new'), { keep: true, now: 2000 })!;
    assert.notEqual(back.takeId, 'new');
    // Its old id stays on the removed list, and is its job's.
    assert.deepEqual(back.scene.removedTakeIds, ['new']);
    const scene = joined(back.scene, changed(shot, 3000, WORDS));
    assert.deepEqual(scene.takes.map(({ id, promptId }) => [id, promptId]), [[back.takeId, 'new']]);
    assert.equal(scene.keptTakeId, back.takeId);
    assert.deepEqual(film(scene), ['/view/new.png']);
  });

  for (const [when, at] of [['after', 2500], ['at the time of', 2000]] as const)
    it(`the Shot was deleted ${when} the choice and made again`, () => {
      const scene = joined(
        tools(chosen('new', 2000, 'hand')),
        tools(changed(shot, 3000, WORDS), { quay: at })
      );
      assert.equal(scene.keptTakeId, undefined);
    });

  it('chosen after an earlier deletion: it counts', () => {
    const made = tools(changed(shot, 3000, WORDS), { quay: 1500 });
    assert.equal(joined(tools(chosen('new', 2000, 'hand')), made).keptTakeId, 'new');
  });

  it('the choice names a take its own copy doesn’t have', () => {
    const odd = { ...withTakes(['other'], 2000), keptTakeId: 'on-its-way', checkingTakeIds: ['on-its-way'] };
    const { scenes } = withMergedToolRecords(tools(changed(shot, 3000, WORDS)), tools(odd)).scene;
    assert.equal(scenes[0]!.keptTakeId, undefined);
  });

  it('a mark for another take stays behind', () => {
    const earlier = { ...chosen('new', 2000), keptBy: { takeId: 'before', by: 'hand' as const } };
    const later = { ...changed(shot, 3000, WORDS), keptBy: { takeId: 'gone', by: 'run' as const } };
    const { scenes } = withMergedToolRecords(tools(later), tools(earlier)).scene;
    assert.equal(scenes[0]!.keptTakeId, 'new');
    assert.equal('keptBy' in scenes[0]!, false);
  });
});

describe('through the server’s save and the browser’s start', () => {
  const previous = process.env.PROMPT_DATA_DIR;
  let dir = '';
  let route: typeof import('../../app/api/storage/route');
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'castcut-merge-choice-'));
    process.env.PROMPT_DATA_DIR = dir;
    route = await import('../../app/api/storage/route');
  });
  after(() => {
    if (previous === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://localhost/api/storage';
  const settings = (scene: SavedScene) =>
    ({ updatedAt: scene.updatedAt, shared: {}, tools: tools(scene) }) as never as SettingsCache;
  const save = async (scene: SavedScene) => {
    const body = JSON.stringify({ namespace: 'settings-cache', data: settings(scene) });
    assert.equal((await route.POST(new Request(url, { method: 'POST', body }))).status, 200);
  };
  const onServer = async () => {
    const answer = await route.PUT(new Request(`${url}?namespace=settings-cache`, { method: 'PUT' }));
    return (await answer.json()).data as SettingsCache;
  };
  const shotIn = (cache: SettingsCache) =>
    normalizeSavedScenes((cache.tools as never as Tools).scene.scenes)[0]!;

  for (const order of ['the choice is saved first', 'the words are saved first'])
    it(`${order}: chosen and in the film on the server and in both browsers`, async () => {
      const there = chosen('new', 2000, 'hand');
      const here = changed(shot, 3000, WORDS);
      const saves = order.startsWith('the choice') ? [there, here] : [here, there];
      await save(shot);
      for (const scene of saves) await save(scene);
      const server = await onServer();
      const places = [server, ...saves.map(own => mergeSettingsCache(settings(own), server))];
      for (const scene of places.map(shotIn)) {
        assert.equal(scene.keptTakeId, 'new');
        assert.deepEqual(scene.keptBy, { takeId: 'new', by: 'hand' });
        assert.equal(scene.slot.sceneHints, WORDS.sceneHints);
        assert.deepEqual(film(scene), ['/view/new.png']);
      }
      assert.deepEqual(shotIn(server).takes.length, 1);
      // The next order starts from an empty server.
      process.env.PROMPT_DATA_DIR = mkdtempSync(join(dir, 'next-'));
    });
});
