/**
 * A Short written into its script gives a new time only to what the write changed (#716). Every
 * Scene of it used to get the current time, and an old browser's untouched Scenes then won over
 * another browser's newer ones.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { withMergedToolRecords } from '../storage/tool-record-merge';
import { dayAsShort } from './day-as-short';
import { normalizeSavedScenes, sceneRevOf, type SavedScene } from './scenes';

const day = {
  stillsCharacterId: 'mara',
  dayLength: 3,
  slots: [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', line: 'Coffee first.' },
    { id: 'afternoon', label: 'Afternoon', location: 'beach', sceneHints: 'walks along the water' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
  ],
  stills: [],
} as unknown as DayToolCache;
const edited = (id: string, sceneHints: string) =>
  ({ ...day, slots: day.slots!.map(s => (s.id === id ? { ...s, sceneHints } : s)) }) as DayToolCache;
const stored = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const made = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 1000 })!;
const script = stored({ ...made.script, shots: made.shots });
const scenes = normalizeSavedScenes(stored(made.scenes)).map(scene =>
  // One with a kept take: written again, its fields come out in another order.
  scene.fromDaySlot === 'afternoon'
    ? { ...scene, takes: [{ id: 'a1', promptId: 'a1', imageUrl: '/a1.png', at: 4 }], keptTakeId: 'a1' }
    : scene
) as SavedScene[];
const write = (board: DayToolCache, now: number, from = scenes) =>
  dayAsShort({ day: board, castId: 'mara', leadName: 'Mara', now, existing: { script, scenes: from }, cardBase: day })!;
const of = (list: readonly SavedScene[], slot: string) => list.find(s => s.fromDaySlot === slot)!;

describe('a Short written into its script: the times (#716)', () => {
  it('written again as it was: every Scene keeps its time and revision', () => {
    const out = write(day, 5000);
    for (const scene of scenes) {
      const now = out.scenes.find(entry => entry.id === scene.id)!;
      assert.equal(now.updatedAt, scene.updatedAt, scene.fromDaySlot);
      assert.equal(sceneRevOf(now), sceneRevOf(scene), scene.fromDaySlot);
    }
  });

  it('one moment edited: only its Scene gets the new time', () => {
    const out = write(edited('night', 'writes a letter'), 5000);
    assert.ok(of(out.scenes, 'night').updatedAt >= 5000);
    assert.equal(sceneRevOf(of(out.scenes, 'night')), sceneRevOf(of(scenes, 'night')) + 1);
    for (const slot of ['morning', 'afternoon'])
      assert.equal(of(out.scenes, slot).updatedAt, of(scenes, slot).updatedAt, slot);
  });

  it('two browsers edit different moments: both edits are in the merged Scenes, either way', () => {
    const a = write(edited('morning', 'makes tea'), 5000);
    const b = write(edited('night', 'writes a letter'), 9000);
    for (const [one, other] of [[a, b], [b, a]] as const) {
      const merged = withMergedToolRecords(
        { scene: { scenes: stored(one.scenes) } },
        { scene: { scenes: stored(other.scenes) } }
      ) as { scene: { scenes: SavedScene[] } };
      assert.equal(of(merged.scene.scenes, 'morning').slot.sceneHints, 'makes tea');
      assert.equal(of(merged.scene.scenes, 'night').slot.sceneHints, 'writes a letter');
    }
  });
});
