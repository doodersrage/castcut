/**
 * #790 — a deleted Shot, Cut version or take is remembered for good: past the old limits (500 per
 * list, 200 takes per Shot), a copy that was away for the deletions brings nothing back, in the
 * browser's merges and the server's. Made-up entries only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deleteCutVersionPatch, type CutToolCache, type CutVersion } from '../film/cut-room';
import { mergeSettingsCache, mergeStartupServerSettings } from '../storage/merge';
import { withMergedSettingsRecords } from '../storage/tool-record-merge';
import {
  createScene,
  deleteScenePatch,
  normalizeSavedScene,
  normalizeSavedScenes,
  removeSceneTake,
  type SavedScene,
  type SceneToolCache,
} from './scenes';

type Tools = { scene?: Partial<SceneToolCache>; cut?: Partial<CutToolCache> };

const shot = (id: string, updatedAt = 10, takes: SavedScene['takes'] = []): SavedScene => ({
  ...createScene({
    castId: 'nora',
    name: id,
    id,
    slot: { id: 'evening', label: 'Evening' },
    now: updatedAt,
  }),
  takes,
});
const take = (id: string) => ({ id, promptId: id, imageUrl: `/view?filename=${id}.png`, at: 1 });
const list = <T>(count: number, make: (n: number) => T): T[] =>
  Array.from({ length: count }, (_, n) => make(n));
const idsOf = (entries: ReadonlyArray<{ id: string }> | undefined) =>
  (entries ?? []).map(entry => entry.id);

/** The merges a stale copy goes through, whichever side is the pushing or the newer one. */
const merges: Record<string, (current: Tools, stale: Tools) => Tools> = {
  'a stale push to the server': (current, stale) =>
    withMergedSettingsRecords({ tools: stale }, { tools: current }).tools,
  'a push over a stale server copy': (current, stale) =>
    withMergedSettingsRecords({ tools: current }, { tools: stale }).tools,
  'the browser, its own copy stale and saved last': (current, stale) =>
    mergeSettingsCache({ updatedAt: 9, tools: stale }, { updatedAt: 5, tools: current }).tools,
  'the browser, the server copy stale and saved last': (current, stale) =>
    mergeSettingsCache({ updatedAt: 5, tools: current }, { updatedAt: 9, tools: stale }).tools,
  'the startup pull of a stale browser': (current, stale) =>
    mergeStartupServerSettings({ tools: stale }, { tools: stale }, { tools: current }).tools,
};

describe('deletions kept for good (#790)', () => {
  for (const [name, merge] of Object.entries(merges)) {
    it(`800 deleted Shots stay deleted: ${name}`, () => {
      const all = list(810, n => shot(`shot-${n}`));
      let scene: SceneToolCache = { scenes: all };
      for (let n = 0; n < 800; n += 1) {
        scene = { ...scene, ...deleteScenePatch(scene, `shot-${n}`, 100 + n) };
      }
      const merged = merge({ scene }, { scene: { scenes: all } }).scene!;
      assert.deepEqual(idsOf(merged.scenes), idsOf(all.slice(800)));
      assert.equal(Object.keys(merged.removedSceneAt ?? {}).length, 800);
    });

    it(`800 deleted Cut versions stay deleted: ${name}`, () => {
      const all: CutVersion[] = list(803, n => ({ id: `v-${n}`, name: `Cut ${n}`, savedAt: 10 }));
      let cut: Pick<CutToolCache, 'versions' | 'removedVersionAt'> = { versions: all };
      for (let n = 0; n < 800; n += 1) {
        cut = { ...cut, ...deleteCutVersionPatch(cut, `v-${n}`, 100 + n) };
      }
      const merged = merge({ cut }, { cut: { versions: all } }).cut!;
      assert.deepEqual(idsOf(merged.versions), ['v-800', 'v-801', 'v-802']);
      assert.equal(Object.keys(merged.removedVersionAt ?? {}).length, 800);
    });

    it(`450 takes removed from one Shot stay removed: ${name}`, () => {
      const takes = list(452, n => take(`t-${n}`));
      let current = shot('a', 10, takes);
      for (let n = 0; n < 450; n += 1) current = removeSceneTake(current, `t-${n}`, 100 + n);
      assert.equal(current.removedTakeIds?.length, 450);
      // The stale copy older than the removals, then edited since (it is the newer copy then).
      for (const staleAt of [10, 9_000]) {
        const merged = merge(
          { scene: { scenes: [current] } },
          { scene: { scenes: [shot('a', staleAt, takes)] } }
        ).scene!.scenes![0]!;
        assert.deepEqual(idsOf(merged.takes), ['t-450', 't-451']);
        assert.equal(merged.removedTakeIds?.length, 450);
        // And read back from storage.
        assert.equal(normalizeSavedScene(merged)?.removedTakeIds?.length, 450);
      }
    });

    it(`both copies hold 200 take marks, none is lost: ${name}`, () => {
      const older = { ...shot('a', 10), removedTakeIds: list(200, n => `old-${n}`) };
      const newer = { ...shot('a', 20), removedTakeIds: list(200, n => `new-${n}`) };
      const merged = merge({ scene: { scenes: [newer] } }, { scene: { scenes: [older] } });
      assert.deepEqual(
        [...(merged.scene!.scenes![0]!.removedTakeIds ?? [])].sort(),
        [...older.removedTakeIds, ...newer.removedTakeIds].sort()
      );
    });

    it(`a deletion wins over a copy from a clock behind or ahead: ${name}`, () => {
      // Deleted at 1000 by this device; the Shot was last saved by one a little off.
      for (const savedAt of [990, 1_000, 1_060]) {
        const scenes = [shot('a', savedAt)];
        const scene = { scenes, ...deleteScenePatch({ scenes }, 'a', 1_000) };
        assert.deepEqual(merge({ scene }, { scene: { scenes } }).scene!.scenes, [], `${savedAt}`);
      }
    });

    it(`a Shot saved again after its deletion stays: ${name}`, () => {
      const scenes = [shot('a', 10)];
      const deleted = { scenes, ...deleteScenePatch({ scenes }, 'a', 1_000) };
      const back = { ...deleted, scenes: [shot('a', 1_001)] };
      assert.deepEqual(idsOf(merge({ scene: back }, { scene: deleted }).scene!.scenes), ['a']);
    });
  }

  it('deleted in batches, each saved to the server, then a device away for all of it saves', () => {
    const all = list(2_210, n => shot(`shot-${n}`));
    let scene: SceneToolCache = { scenes: all };
    let server: { tools: Tools } = { tools: { scene } };
    for (let n = 0; n < 2_200; n += 1) {
      scene = { ...scene, ...deleteScenePatch(scene, `shot-${n}`, 100 + n) };
      if (n % 100 === 99) server = withMergedSettingsRecords({ tools: { scene } }, server);
    }
    const saved = withMergedSettingsRecords({ tools: { scene: { scenes: all } } }, server);
    assert.deepEqual(idsOf(saved.tools.scene.scenes), idsOf(all.slice(2_200)));
  });

  it('saves with no marks, or marks that cannot be read, still load and merge', () => {
    for (const marks of [undefined, null, 'x', 7, ['a'], { a: 'x', b: null, c: Number.NaN }]) {
      const old = { ...shot('a'), takes: [take('t1')], removedTakeIds: marks };
      assert.deepEqual(idsOf(normalizeSavedScenes([old])[0]?.takes), ['t1']);
      for (const merge of Object.values(merges)) {
        const bad = { scene: { scenes: [old], removedSceneAt: marks } } as unknown as Tools;
        const merged = merge(bad, { scene: { scenes: [shot('b')] } }).scene!;
        assert.deepEqual(idsOf(merged.scenes).sort(), ['a', 'b']);
      }
    }
    const mixed = { ...shot('a'), takes: [take('t1')], removedTakeIds: [null, 4, '', 't0', 't0'] };
    assert.deepEqual(normalizeSavedScene(mixed)?.removedTakeIds, ['t0']);
  });
});
