import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  sceneScriptSides,
  screenSideKey,
  screenSideOfTake,
  slotWithScreenSide,
  withScreenSideRead,
  withScreenSideSwapped,
} from './screen-sides';
import { poseLookLine } from '../pose/coaching';
import { takeCheckAdvisories, takeCheckMisses } from './episode-run';

/** Screen direction, the reduced version (item 5 of the Short brief, 2026-12-03). */
describe("a scene's screen direction", () => {
  const right = { lead: 'right' as const };

  it('her alone looks toward the other side; a two-shot keeps her on hers; a wide or a hand-placed pose as it is', () => {
    assert.deepEqual(slotWithScreenSide({ poseLook: 'partner' }, right), { poseLook: 'partner', poseLookSide: 'left' });
    assert.deepEqual(slotWithScreenSide({ poseLook: 'partner', poseLead: 'left' }, right), { poseLook: 'partner', poseLead: 'right' });
    const wide = { poseLook: 'camera' as const };
    assert.equal(slotWithScreenSide(wide, right), wide);
    const placed = { poseLook: 'partner' as const, posePhoto: { joints: [] } as never };
    assert.equal(slotWithScreenSide(placed, right), placed);
    // No side yet: as drafted.
    const alone = { poseLook: 'partner' as const };
    assert.equal(slotWithScreenSide(alone, undefined), alone);
  });

  it('read from the first kept two-person take: where her face was found; never over one kept or set', () => {
    assert.equal(screenSideOfTake({ poseLead: 'left' }, { face: 0.6, faceMiss: false }), 'left');
    // Found on the other side from where the shot put her (the first take sets the scene's side).
    assert.equal(screenSideOfTake({ poseLead: 'left' }, { face: 0.6, faceMiss: false, faceSide: 'right' }), 'right');
    assert.equal(screenSideOfTake({ poseLead: 'left' }, { face: 0.6, crossesLine: true }), 'right');
    assert.equal(screenSideOfTake({ poseLead: 'left' }, { face: 0.2, faceMiss: true }), null);
    assert.equal(screenSideOfTake({}, { face: 0.6 }), null);
    const key = screenSideKey({ scriptId: 's', sceneId: 'int-bar-night' })!;
    assert.deepEqual(withScreenSideRead({}, key, 'left'), { [key]: { lead: 'left' } });
    assert.equal(withScreenSideRead({ [key]: right }, key, 'left'), null);
    const swapped = withScreenSideSwapped({ [key]: { lead: 'left' } }, key, 'left');
    assert.deepEqual(swapped, { [key]: { lead: 'right', set: true } });
    assert.equal(withScreenSideRead(swapped, key, 'left'), null);
    // Stored and read back; a broken entry dropped.
    assert.deepEqual(sceneScriptSides({ ...swapped, bad: { lead: 'up' }, 'a|b': { lead: 'left', set: 'yes' } }), {
      ...swapped,
      'a|b': { lead: 'left' },
    });
  });

  it('a take that crosses the line is a note in its checks, never a miss', () => {
    const checks = { at: 1, face: 0.6, faceMiss: false, crossesLine: true };
    assert.deepEqual(takeCheckMisses(checks), []);
    assert.ok(takeCheckAdvisories(checks).some(note => /crosses the line/.test(note)));
  });

  it("her alone: the prompt says which edge the other person is past", () => {
    assert.match(poseLookLine('partner', 1, 'left'), /frame left/);
    assert.match(poseLookLine('partner', 1), /just outside the frame's edge/);
    assert.match(poseLookLine('partner', 2, 'left'), /turned toward each other/);
  });
});
