import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stickyBottomSpace } from './sticky-bottom';

describe('stickyBottomSpace', () => {
  const vh = 900;

  it('is nothing with no bars', () => {
    assert.deepEqual(stickyBottomSpace([], vh, 0), { height: 0, pinned: 0 });
  });

  it('a bar pinned at the bottom: its height, and the room it takes above the dock', () => {
    // Short's board bar on a desk: 76 px tall, 8 px above the bottom (no dock).
    const bar = { top: 816, bottom: 892, height: 76, pinnable: true };
    assert.deepEqual(stickyBottomSpace([bar], vh, 0), { height: 76, pinned: 84 });
  });

  it('above a phone dock: measured from the dock, not the screen bottom', () => {
    // The phone Shot bar sits right on a 57 px dock.
    const bar = { top: 787 - 72, bottom: 787, height: 72, pinnable: true };
    assert.deepEqual(stickyBottomSpace([bar], 844, 57), { height: 72, pinned: 72 });
  });

  it('a bar whose section has scrolled up sits in the page: not pinned, still measured', () => {
    const bar = { top: 300, bottom: 376, height: 76, pinnable: true };
    assert.deepEqual(stickyBottomSpace([bar], vh, 0), { height: 76, pinned: 0 });
  });

  it('a bar a breakpoint made an ordinary block counts for nothing', () => {
    const bar = { top: 816, bottom: 892, height: 76, pinnable: false };
    assert.deepEqual(stickyBottomSpace([bar], vh, 0), { height: 0, pinned: 0 });
  });

  it('the tallest bar wins', () => {
    const bars = [
      { top: 816, bottom: 892, height: 76, pinnable: true },
      { top: 400, bottom: 892, height: 492, pinnable: true },
    ];
    assert.deepEqual(stickyBottomSpace(bars, vh, 0), { height: 492, pinned: 500 });
  });

  it('a hidden bar (no height) counts for nothing', () => {
    assert.deepEqual(stickyBottomSpace([{ top: 0, bottom: 0, height: 0, pinnable: true }], vh, 0), {
      height: 0,
      pinned: 0,
    });
  });
});
