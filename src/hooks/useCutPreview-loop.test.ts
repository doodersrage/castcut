/**
 * Cut monitor room-tone / looped sound effect playback (#848).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectPlaybackPlan } from './useCutPreview';

describe('effectPlaybackPlan (#848)', () => {
  it('loops a looped effect until its set length, also after seeking into the middle', () => {
    const effect = { id: 'rt-1', url: '/room.wav', atSec: 10, level: 0.5, lengthSec: 60, loop: true };
    // 2 s file, 5 s into the 60 s scene -> still active, wrapped to 1 s in the file, full gain
    const mid = effectPlaybackPlan(effect, 5, 2);
    assert.equal(mid.active, true);
    assert.equal(mid.loop, true);
    assert.equal(mid.length, 60);
    assert.equal(mid.targetTime, 1);
    assert.equal(mid.tailFade, 1);

    // 59.5 s into the 60 s scene -> still active, faded over the last second to 0.5
    const end = effectPlaybackPlan(effect, 59.5, 2);
    assert.equal(end.active, true);
    assert.equal(end.tailFade, 0.5);

    // At 60 s -> stopped
    assert.equal(effectPlaybackPlan(effect, 60, 2).active, false);
  });

  it('does not let the 5 s unknown-duration guess cut a looped effect short', () => {
    const effect = { id: 'rt-2', url: '/room.wav', atSec: 0, level: 0.4, lengthSec: 60, loop: true };
    const plan = effectPlaybackPlan(effect, 12, Number.NaN);
    assert.equal(plan.active, true);
    assert.equal(plan.loop, true);
    assert.equal(plan.length, 60);
    assert.equal(plan.targetTime, null);
    assert.equal(plan.tailFade, 1);
  });

  it('still stops a non-looped effect at its file length', () => {
    const effect = { id: 'fx-1', url: '/door.wav', atSec: 0, level: 1, lengthSec: 60 };
    assert.equal(effectPlaybackPlan(effect, 1.5, 2).active, true);
    assert.equal(effectPlaybackPlan(effect, 1.5, 2).loop, false);
    assert.equal(effectPlaybackPlan(effect, 1.5, 2).targetTime, 1.5);
    assert.equal(effectPlaybackPlan(effect, 2, 2).active, false);
  });
});
