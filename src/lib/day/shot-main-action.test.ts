import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  shotClipRendering,
  shotMainAction,
  shotShouldMove,
  type ShotMainActionInput,
} from './shot-main-action';

const base: ShotMainActionInput = {
  hasShot: true,
  busy: false,
  kept: false,
  clipDone: false,
  shouldMove: true,
  hasNextShot: true,
};

describe('Shot picks one main action by state', () => {
  it('no shot open: New shot', () => {
    assert.equal(shotMainAction({ ...base, hasShot: false }), 'new-shot');
  });
  it('no kept take: the render button', () => {
    assert.equal(shotMainAction(base), 'take');
    assert.equal(shotMainAction({ ...base, hasNextShot: false }), 'take');
    assert.equal(shotMainAction({ ...base, shouldMove: false }), 'take');
  });
  it('a kept take, no clip, on a shot that should move: Animate', () => {
    assert.equal(shotMainAction({ ...base, kept: true }), 'animate');
    assert.equal(shotMainAction({ ...base, kept: true, hasNextShot: false }), 'animate');
  });
  it('a kept take with its clip: Next shot, or Cut on the last shot', () => {
    assert.equal(shotMainAction({ ...base, kept: true, clipDone: true }), 'next-shot');
    assert.equal(shotMainAction({ ...base, kept: true, clipDone: true, hasNextShot: false }), 'cut');
  });
  it('a kept take on a shot that stays still needs no clip: Next shot, or Cut', () => {
    assert.equal(shotMainAction({ ...base, kept: true, shouldMove: false }), 'next-shot');
    assert.equal(
      shotMainAction({ ...base, kept: true, shouldMove: false, hasNextShot: false }),
      'cut'
    );
  });
  it('while anything renders: none is solid', () => {
    for (const state of [
      { ...base },
      { ...base, kept: true },
      { ...base, kept: true, clipDone: true },
      { ...base, kept: true, clipDone: true, hasNextShot: false },
      { ...base, hasShot: false },
    ]) {
      assert.equal(shotMainAction({ ...state, busy: true }), null);
    }
  });
});

describe('a shot that should move', () => {
  it('every shot but a place-only one', () => {
    assert.equal(shotShouldMove({}), true);
    assert.equal(shotShouldMove(undefined), true);
    assert.equal(shotShouldMove({ placeOnly: false }), true);
    assert.equal(shotShouldMove({ placeOnly: true }), false);
  });
});

describe('a clip rendering on the Shot card', () => {
  it('queued or running', () => {
    assert.equal(shotClipRendering({ clipStatus: 'queued' }), true);
    assert.equal(shotClipRendering({ clipStatus: 'running' }), true);
    assert.equal(shotClipRendering({ clipStatus: 'completed' }), false);
    assert.equal(shotClipRendering({ clipStatus: 'error' }), false);
    assert.equal(shotClipRendering(undefined), false);
  });
});
