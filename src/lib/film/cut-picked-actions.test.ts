import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CUT_PICKED_ACTIONS,
  CUT_PICKED_REASONS,
  cutHasShotAfter,
  cutPickedActionReasons,
  type CutPickedActionState,
} from './cut-picked-actions';

const ready: CutPickedActionState = {
  busy: false,
  activeKey: 'day:a',
  activeIsClip: true,
  canSplit: true,
  takeCount: 3,
  hasShotAfter: true,
  renderable: true,
};

describe('cutPickedActionReasons', () => {
  it('lets every action apply on a clip with the playhead inside it', () => {
    const reasons = cutPickedActionReasons(ready);
    for (const action of CUT_PICKED_ACTIONS) assert.equal(reasons[action], null, action);
  });

  it('waits for the cut on every action while it is busy', () => {
    const reasons = cutPickedActionReasons({ ...ready, busy: true, activeKey: null });
    for (const action of CUT_PICKED_ACTIONS) {
      assert.equal(reasons[action], 'Waiting for the cut to finish.', action);
    }
  });

  it('asks for a pick with no shot picked, but Generate still applies (it goes at the end)', () => {
    const reasons = cutPickedActionReasons({
      ...ready,
      activeKey: null,
      activeIsClip: false,
      canSplit: false,
      takeCount: 0,
      hasShotAfter: false,
      renderable: false,
    });
    for (const action of CUT_PICKED_ACTIONS) {
      assert.equal(
        reasons[action],
        action === 'generate' ? null : CUT_PICKED_REASONS.pick,
        action
      );
    }
  });

  it('gives the still reason to split, speed, freeze and longer on a still', () => {
    const reasons = cutPickedActionReasons({ ...ready, activeIsClip: false, canSplit: false });
    for (const action of ['split', 'speed', 'freeze', 'extend'] as const) {
      assert.equal(
        reasons[action],
        'Split, speed, freeze and longer work on a clip — this shot is a still.',
        action
      );
    }
    assert.equal(reasons.duplicate, null);
    assert.equal(reasons.tryTakes, null);
  });

  it('asks to move the playhead in from a clip’s ends for split and speed only', () => {
    const reasons = cutPickedActionReasons({ ...ready, canSplit: false });
    assert.equal(reasons.split, CUT_PICKED_REASONS.playhead);
    assert.equal(reasons.speed, CUT_PICKED_REASONS.playhead);
    assert.equal(reasons.freeze, null);
    assert.equal(reasons.extend, null);
  });

  it('needs a second take to try, a render for a new take, and a next shot for a bridge', () => {
    const reasons = cutPickedActionReasons({
      ...ready,
      takeCount: 1,
      renderable: false,
      hasShotAfter: false,
    });
    assert.equal(reasons.tryTakes, CUT_PICKED_REASONS.noTakes);
    assert.equal(
      reasons.newTake,
      'Only a shot rendered here (Short, Story or Generate) can take a new take.'
    );
    assert.equal(reasons.bridge, 'A bridge needs a shot after this one in the film.');
    assert.equal(reasons.duplicate, null);
  });
});

describe('cutHasShotAfter', () => {
  it('finds a shot after the picked one', () => {
    assert.equal(cutHasShotAfter([null, 'a', 'b'], 'a'), true);
  });

  it('is false for the last shot, an unknown key or no key', () => {
    assert.equal(cutHasShotAfter([null, 'a', 'b'], 'b'), false);
    assert.equal(cutHasShotAfter(['a', 'b'], 'c'), false);
    assert.equal(cutHasShotAfter(['a', 'b'], null), false);
  });

  it('skips title cards and the keys it is told to skip (a bridge already there)', () => {
    assert.equal(cutHasShotAfter(['a', null], 'a'), false);
    assert.equal(
      cutHasShotAfter(['a', 'x:bridge'], 'a', key => key === 'x:bridge'),
      false
    );
    assert.equal(cutHasShotAfter(['a', 'x:bridge', 'b'], 'a', key => key === 'x:bridge'), true);
  });
});
