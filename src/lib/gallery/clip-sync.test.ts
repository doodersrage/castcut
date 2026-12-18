import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  advanceClipPlayhead,
  clampClipLoop,
  clipLocalTime,
  clipNeedsSeek,
  clipPlayStart,
  clipTimelineLength,
  formatClipTime,
  setClipLoopPoint,
  stepClipFrame,
  toggleClipSolo,
} from './clip-sync';

const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);

describe('compare clips: the timeline and each clip’s place on it', () => {
  it('stop at the shortest: the timeline is the shortest clip; every clip shows the same moment', () => {
    assert.equal(clipTimelineLength([5, 3, 4], 'shortest'), 3);
    assert.equal(clipLocalTime(2.5, 5, 'shortest'), 2.5);
    assert.equal(clipLocalTime(2.5, 3, 'shortest'), 2.5);
  });

  it('loop the shorter ones: the timeline is the longest clip; a shorter clip starts again', () => {
    assert.equal(clipTimelineLength([5, 3, 4], 'loop'), 5);
    close(clipLocalTime(4.5, 3, 'loop'), 1.5);
    assert.equal(clipLocalTime(3, 3, 'loop'), 0);
    assert.equal(clipLocalTime(4.5, 5, 'loop'), 4.5);
  });

  it('no length until every clip’s length is known', () => {
    assert.equal(clipTimelineLength([5, null], 'shortest'), 0);
    assert.equal(clipTimelineLength([5, Number.NaN], 'loop'), 0);
    assert.equal(clipTimelineLength([5, Infinity], 'loop'), 0);
    assert.equal(clipTimelineLength([], 'loop'), 0);
  });

  it('a clip past its own end holds its last moment when it does not loop', () => {
    assert.equal(clipLocalTime(9, 3, 'shortest'), 3);
    assert.equal(clipLocalTime(-1, 3, 'loop'), 0);
    assert.equal(clipLocalTime(1, 0, 'loop'), 0);
  });

  it('a clip is moved back to the playhead only when it drifts', () => {
    assert.equal(clipNeedsSeek(1.0, 1.05), false);
    assert.equal(clipNeedsSeek(1.0, 1.2), true);
    assert.equal(clipNeedsSeek(Number.NaN, 0), true);
    // A looping clip wrapping round: far from the playhead, so it is moved.
    assert.equal(clipNeedsSeek(2.98, clipLocalTime(3.02, 3, 'loop')), true);
  });
});

describe('compare clips: playing, the loop range and frame steps', () => {
  it('plays to the end and stops there without a loop range', () => {
    assert.deepEqual(advanceClipPlayhead(1, 0.5, 3, null), { t: 1.5, playing: true });
    assert.deepEqual(advanceClipPlayhead(2.9, 0.5, 3, null), { t: 3, playing: false });
    assert.deepEqual(advanceClipPlayhead(1, 0.5, 0, null), { t: 0, playing: false });
  });

  it('Play at the end starts again from 0; inside a loop range from where it is', () => {
    assert.equal(clipPlayStart(3, 3, null), 0);
    assert.equal(clipPlayStart(1.2, 3, null), 1.2);
    assert.equal(clipPlayStart(1.2, 3, { start: 1, end: 2 }), 1.2);
    assert.equal(clipPlayStart(2.5, 3, { start: 1, end: 2 }), 1);
    assert.equal(clipPlayStart(0.2, 3, { start: 1, end: 2 }), 1);
  });

  it('inside a loop range it wraps to the range’s start and keeps playing', () => {
    const range = { start: 1, end: 2 };
    assert.deepEqual(advanceClipPlayhead(1.5, 0.25, 3, range), { t: 1.75, playing: true });
    const wrapped = advanceClipPlayhead(1.9, 0.25, 3, range);
    assert.equal(wrapped.playing, true);
    close(wrapped.t, 1.15);
    // A long frame gap (a busy tab) still lands inside the range.
    const far = advanceClipPlayhead(1.9, 3.3, 3, range);
    assert.ok(far.t >= 1 && far.t < 2, `${far.t} in the range`);
  });

  it('setting in and out points never makes an empty or backwards range', () => {
    const length = 4;
    const withIn = setClipLoopPoint(null, 'start', 1, length);
    assert.deepEqual(withIn, { start: 1, end: 4 });
    const withOut = setClipLoopPoint(withIn, 'end', 2.5, length);
    assert.deepEqual(withOut, { start: 1, end: 2.5 });
    // In after the out: from there to the end.
    assert.deepEqual(setClipLoopPoint(withOut, 'start', 3, length), { start: 3, end: 4 });
    // Out before the in: from the start to there.
    assert.deepEqual(setClipLoopPoint(withOut, 'end', 0.5, length), { start: 0, end: 0.5 });
    // Out at 0: no range at all.
    assert.equal(setClipLoopPoint(null, 'end', 0, length), null);
    assert.equal(setClipLoopPoint(null, 'start', 1, 0), null);
  });

  it('a loop range is kept inside a shorter timeline (the length rule changed)', () => {
    assert.deepEqual(clampClipLoop({ start: 1, end: 5 }, 3), { start: 1, end: 3 });
    assert.equal(clampClipLoop({ start: 3.5, end: 5 }, 3), null);
    assert.equal(clampClipLoop(null, 3), null);
  });

  it('frame steps land on frame boundaries and stay on the timeline', () => {
    close(stepClipFrame(0, 1, 16, 3), 1 / 16);
    close(stepClipFrame(1 / 16, -1, 16, 3), 0);
    assert.equal(stepClipFrame(0, -1, 16, 3), 0);
    // Paused between frames (0.51 s at 16 fps = frame 8.16): the next frame is 9.
    close(stepClipFrame(0.51, 1, 16, 3), 9 / 16);
    // The last frame of a 3 s clip at 16 fps is frame 47; no step past it.
    close(stepClipFrame(3, 1, 16, 3), 47 / 16);
    // No known rate: 24 fps.
    close(stepClipFrame(0, 1, Number.NaN, 3), 1 / 24);
  });
});

describe('compare clips: solo sound and the read-out', () => {
  it('one clip is heard at a time; pressing it again mutes all', () => {
    assert.equal(toggleClipSolo(null, 1), 1);
    assert.equal(toggleClipSolo(1, 2), 2);
    assert.equal(toggleClipSolo(2, 2), null);
  });

  it('time as m:ss.ff (frames within the second)', () => {
    assert.equal(formatClipTime(0, 16), '0:00.00');
    assert.equal(formatClipTime(1.5, 16), '0:01.08');
    assert.equal(formatClipTime(61 + 3 / 24, 24), '1:01.03');
  });
});
