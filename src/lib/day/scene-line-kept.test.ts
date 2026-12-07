import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearDaySlotLine } from './planner';
import {
  createScene,
  hasWorkingSlot,
  recordSceneFromWorking,
  sceneWorkingPatch,
  scenesWithWorking,
  workingSlotDiffers,
  type SavedScene,
  type SceneToolCache,
} from './scenes';

/**
 * Loading a page never changes a Scene's line (2026-12-07): a Scene open on Scene whose working
 * copy was never put in (only `activeSceneId` stored) lost its whole shot — line, place, time —
 * to a blank afternoon as /scene or /script loaded; one whose working copy was left behind by an
 * edit elsewhere (a line written on Short) lost the new line the same way.
 */
const said = (scene: SavedScene) => scene.slot.line;
const scene = (takes: boolean): SavedScene => ({
  ...createScene({
    castId: 'mara',
    name: 'Cafe',
    id: 'cafe',
    slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'We were never here.' },
    now: 1,
  }),
  ...(takes
    ? { takes: [{ id: 't1', promptId: 't1', imageUrl: '/t1.png', at: 1 }], keptTakeId: 't1' }
    : {}),
});

describe('a Scene’s line as a page loads', () => {
  for (const takes of [true, false]) {
    it(`open with no working copy and no still (${takes ? 'a kept take' : 'no takes'}): kept`, () => {
      const open = scene(takes);
      const cache = { scenes: [open], activeSceneId: open.id } as SceneToolCache;
      assert.equal(hasWorkingSlot(cache.slots), false);
      assert.equal(recordSceneFromWorking(open, cache, 5), open);
      assert.equal(scenesWithWorking(cache, 5), null);
      // Stills there but no slot (an engine that has none for it): the same.
      const stilled = { ...cache, stills: [] } as SceneToolCache;
      assert.equal(recordSceneFromWorking(open, stilled, 5), open);
    });
  }

  it('open with its working copy put in, no still: unchanged', () => {
    const open = scene(false);
    const cache = { scenes: [open], ...sceneWorkingPatch(open) } as SceneToolCache;
    assert.equal(cache.stills?.length, 0);
    assert.equal(workingSlotDiffers(open, cache.slots), false);
    assert.equal(scenesWithWorking(cache, 5), null);
  });

  it('a working copy left behind (no line) differs, so the page puts the Scene’s shot back', () => {
    const open = scene(true);
    const stale = { ...open.slot };
    delete stale.line;
    assert.equal(workingSlotDiffers(open, [stale]), true);
    assert.equal(workingSlotDiffers(open, undefined), true);
    // What the page writes then ({ slots: [scene.slot] }) records nothing new: the line stays.
    const back = { scenes: [open], activeSceneId: open.id, slots: [open.slot] } as SceneToolCache;
    assert.equal(workingSlotDiffers(open, back.slots), false);
    assert.equal(scenesWithWorking(back, 5), null);
  });

  it('a line cleared on the page (a new still replacing one) is still recorded', () => {
    const open = scene(true);
    const cleared = clearDaySlotLine(open.slot);
    assert.equal(cleared.line, undefined);
    const after = recordSceneFromWorking(open, { slots: [cleared] }, 5);
    assert.notEqual(after, open);
    assert.equal(said(after), undefined);
    assert.equal(after.slot.location, 'cafe');
    // And a line typed on the page.
    const typed = recordSceneFromWorking(open, { slots: [{ ...open.slot, line: 'Stay.' }] }, 5);
    assert.equal(said(typed), 'Stay.');
  });
});
