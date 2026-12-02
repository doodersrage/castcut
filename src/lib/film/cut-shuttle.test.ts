import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cutShuttleTimeAt, nextCutShuttle } from './cut-shuttle';

describe('nextCutShuttle', () => {
  it('L: 1×, then 2×, then 4×, held there', () => {
    let shuttle = nextCutShuttle(null, 1);
    assert.deepEqual(shuttle, { dir: 1, speed: 1 });
    shuttle = nextCutShuttle(shuttle, 1);
    assert.deepEqual(shuttle, { dir: 1, speed: 2 });
    shuttle = nextCutShuttle(shuttle, 1);
    assert.deepEqual(shuttle, { dir: 1, speed: 4 });
    assert.deepEqual(nextCutShuttle(shuttle, 1), { dir: 1, speed: 4 });
  });
  it('J the same in reverse; the other way starts over at 1×', () => {
    assert.deepEqual(nextCutShuttle(null, -1), { dir: -1, speed: 1 });
    assert.deepEqual(nextCutShuttle({ dir: -1, speed: 1 }, -1), { dir: -1, speed: 2 });
    assert.deepEqual(nextCutShuttle({ dir: 1, speed: 4 }, -1), { dir: -1, speed: 1 });
    assert.deepEqual(nextCutShuttle({ dir: -1, speed: 2 }, 1), { dir: 1, speed: 1 });
  });
});

describe('cutShuttleTimeAt', () => {
  const base = { totalSec: 10, loop: null };
  it('moves at the speed, either way', () => {
    assert.deepEqual(cutShuttleTimeAt({ ...base, from: 4, elapsedSec: 1, rate: 2, dir: 1 }), {
      t: 6,
      wrapped: false,
      ended: false,
    });
    assert.deepEqual(cutShuttleTimeAt({ ...base, from: 4, elapsedSec: 1, rate: 2, dir: -1 }), {
      t: 2,
      wrapped: false,
      ended: false,
    });
  });
  it('stops at the film’s end going forward, its start in reverse', () => {
    assert.deepEqual(cutShuttleTimeAt({ ...base, from: 9, elapsedSec: 1, rate: 4, dir: 1 }), {
      t: 10,
      wrapped: false,
      ended: true,
    });
    assert.deepEqual(cutShuttleTimeAt({ ...base, from: 1, elapsedSec: 1, rate: 4, dir: -1 }), {
      t: 0,
      wrapped: false,
      ended: true,
    });
  });
  it('a loop wraps both ways', () => {
    const loop = { from: 2, to: 5 };
    assert.deepEqual(
      cutShuttleTimeAt({ ...base, loop, from: 4.5, elapsedSec: 1, rate: 1, dir: 1 }),
      { t: 2, wrapped: true, ended: false }
    );
    const back = cutShuttleTimeAt({ ...base, loop, from: 2.5, elapsedSec: 1, rate: 1, dir: -1 });
    assert.equal(back.wrapped, true);
    assert.ok(back.t < 5 && back.t > 4.99);
  });
});
