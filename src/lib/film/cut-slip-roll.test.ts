import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyCutShotEdits, withCutShotEdit, type CutShotEdits, type KeyedShot } from './cut-plan';
import { previewTimeline } from './cut-preview';
import {
  cutRollRange,
  cutRollStepCentis,
  cutSlipRange,
  cutTrimBlocked,
  rollCutPoint,
  slipCutClip,
  type CutTrimResult,
  type CutTrimShot,
} from './cut-slip-roll';

const clip = (key: string, over: Partial<CutTrimShot> = {}): CutTrimShot => ({
  key,
  kind: 'clip',
  fromSec: 1,
  durSec: 3,
  clipSec: 6,
  ...over,
});
const still = (key: string, durSec = 3): CutTrimShot => ({
  key,
  kind: 'still',
  fromSec: 0,
  durSec,
});

function patches(result: CutTrimResult) {
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return Object.fromEntries(result.patches.map(entry => [entry.key, entry.patch]));
}

describe('rollCutPoint', () => {
  it('moves the out of one clip and the in of the next together', () => {
    const result = rollCutPoint(clip('a'), clip('b'), 0.5);
    assert.ok(result.ok);
    assert.equal(result.deltaSec, 0.5);
    assert.deepEqual(patches(result), { a: { trimEndSec: 4.5 }, b: { trimStartSec: 1.5 } });
  });
  it('rolls back too; an in point back at 0 clears the trim', () => {
    assert.deepEqual(patches(rollCutPoint(clip('a'), clip('b'), -1)), {
      a: { trimEndSec: 3 },
      b: { trimStartSec: undefined },
    });
  });
  it('is held by the clips’ own ends and the shortest clip left', () => {
    // a can run on 2 s (to 6), b can start up to 2.5 s later (0.5 s left).
    assert.deepEqual(cutRollRange(clip('a'), clip('b')), { min: -1, max: 2 });
    const far = rollCutPoint(clip('a'), clip('b'), 9);
    assert.ok(far.ok);
    assert.equal(far.deltaSec, 2);
    // b can start at most 1 s sooner (its in is at 1).
    const back = rollCutPoint(clip('a'), clip('b'), -9);
    assert.ok(back.ok);
    assert.equal(back.deltaSec, -1);
  });
  it('a clip of unknown length can end sooner, not run on', () => {
    const range = cutRollRange(clip('a', { clipSec: null }), clip('b'));
    assert.equal(range.max, 0);
    assert.ok(range.min < 0);
  });
  it('a still’s hold takes up the difference, in tenths', () => {
    const result = rollCutPoint(still('a'), clip('b'), 0.47);
    assert.deepEqual(patches(result), { a: { holdSec: 3.4 }, b: { trimStartSec: 1.4 } });
    assert.deepEqual(patches(rollCutPoint(clip('a'), still('b', 2), 0.5)), {
      a: { trimEndSec: 4.5 },
      b: { holdSec: 1.5 },
    });
  });
  it('steps so a slowed or sped-up clip’s trim lands on a hundredth', () => {
    assert.equal(cutRollStepCentis([{ kind: 'clip' }, { kind: 'clip', speed: 2 }]), 1);
    assert.equal(cutRollStepCentis([{ kind: 'clip', speed: 0.5 }]), 2);
    assert.equal(cutRollStepCentis([{ kind: 'clip', speed: 0.25 }]), 4);
    assert.equal(cutRollStepCentis([{ kind: 'still' }, { kind: 'clip' }]), 10);
    // a at half speed: 3 s in the cut is 1.5 s of file; rolled 0.33 s → 0.32 (a step of 0.02).
    const slowed = rollCutPoint(clip('a', { speed: 0.5 }), clip('b'), 0.33);
    assert.ok(slowed.ok);
    assert.equal(slowed.deltaSec, 0.32);
    assert.deepEqual(patches(slowed), { a: { trimEndSec: 2.66 }, b: { trimStartSec: 1.32 } });
  });
  it('a continuous take’s join is not rolled, and says why', () => {
    for (const [before, after] of [
      [clip('a', { chainOut: true }), clip('b')],
      [clip('a'), clip('b', { chainIn: true })],
    ] as const) {
      const result = rollCutPoint(before, after, 0.5);
      assert.equal(result.ok, false);
      assert.match(result.ok ? '' : result.reason, /continuous take/);
    }
  });
  it('next to a still, not while Fit to the music sets the holds', () => {
    const result = rollCutPoint(still('a'), clip('b'), 0.5, { holdsLocked: true });
    assert.equal(result.ok, false);
    assert.ok(rollCutPoint(clip('a'), clip('b'), 0.5, { holdsLocked: true }).ok);
  });
  it('nothing to move is no edit', () => {
    const result = rollCutPoint(clip('a'), clip('b'), 0.004);
    assert.ok(result.ok);
    assert.equal(result.patches.length, 0);
  });

  it('the film’s length is unchanged, at any speed and next to stills', () => {
    const shots: KeyedShot[] = [
      { key: 'a', title: 'A', url: '/a.mp4', kind: 'clip' },
      { key: 'b', title: 'B', url: '/b.mp4', kind: 'clip' },
      { key: 'c', title: 'C', url: '/c.png', kind: 'still', holdSec: 3 },
      { key: 'd', title: 'D', url: '/d.mp4', kind: 'clip' },
    ];
    const clipSecs = [6, 6, null, 6];
    const order = shots.map(shot => shot.key);
    let edits: CutShotEdits = {
      order,
      shots: {
        a: { trimStartSec: 1, trimEndSec: 4, speed: 0.5 },
        b: { trimStartSec: 1, trimEndSec: 4, speed: 2 },
        d: { trimStartSec: 1, trimEndSec: 5 },
      },
    };
    const lay = () =>
      previewTimeline({
        shots: applyCutShotEdits(shots, edits),
        clipSecs,
        crossfadeSec: 0,
        titleCard: false,
        captions: false,
      });
    const asTrim = (key: string, at: ReturnType<typeof lay>): CutTrimShot => {
      const index = order.indexOf(key);
      const item = at.items.find(entry => entry.shot === index)!;
      return {
        key,
        kind: item.kind === 'clip' ? 'clip' : 'still',
        fromSec: item.fromSec,
        durSec: item.durSec,
        ...(item.speed ? { speed: item.speed } : {}),
        clipSec: clipSecs[index],
      };
    };
    const total = lay().totalSec;
    for (const [left, right, delta] of [
      ['a', 'b', 0.37],
      ['b', 'c', -0.66],
      ['c', 'd', 0.91],
      ['a', 'b', -1.13],
    ] as const) {
      const at = lay();
      const result = rollCutPoint(asTrim(left, at), asTrim(right, at), delta);
      assert.ok(result.ok && result.patches.length, `${left}|${right} rolled`);
      for (const { key, patch } of result.patches) edits = withCutShotEdit(edits, order, key, patch);
      assert.ok(Math.abs(lay().totalSec - total) < 1e-9, `${left}|${right}: ${lay().totalSec} vs ${total}`);
    }
  });
});

describe('slipCutClip', () => {
  it('moves the in and out together, the length kept', () => {
    assert.deepEqual(patches(slipCutClip(clip('a'), 1.5)), {
      a: { trimStartSec: 2.5, trimEndSec: 5.5 },
    });
    assert.deepEqual(patches(slipCutClip(clip('a'), -1)), {
      a: { trimStartSec: undefined, trimEndSec: 3 },
    });
  });
  it('stops at the clip’s start and end', () => {
    assert.deepEqual(cutSlipRange(clip('a')), { min: -1, max: 2 });
    const far = slipCutClip(clip('a'), 9);
    assert.ok(far.ok);
    assert.equal(far.deltaSec, 2);
    assert.deepEqual(patches(far), { a: { trimStartSec: 3, trimEndSec: 6 } });
  });
  it('a sped-up clip slips in file seconds over its file length', () => {
    // 3 s in the cut at 2× is 6 s of file: the whole clip, nothing to slip.
    assert.deepEqual(cutSlipRange(clip('a', { fromSec: 0, speed: 2 })), { min: 0, max: 0 });
  });
  it('refuses a still, a clip of unknown length and a continuous take, saying why', () => {
    for (const [shot, why] of [
      [still('a'), /Only a clip/],
      [clip('a', { clipSec: null }), /length isn’t known/],
      [clip('a', { chainIn: true }), /continuous take/],
      [clip('a', { chainOut: true }), /continuous take/],
    ] as const) {
      const result = slipCutClip(shot, 0.5);
      assert.equal(result.ok, false);
      assert.match(result.ok ? '' : result.reason, why);
    }
  });
});

describe('cutTrimBlocked', () => {
  it('a continuous take’s join edges stay; its other edges trim as usual', () => {
    assert.match(cutTrimBlocked({ chainOut: true }, 'end'), /continuous take/);
    assert.match(cutTrimBlocked({ chainIn: true }, 'start'), /continuous take/);
    assert.equal(cutTrimBlocked({ chainOut: true }, 'start'), '');
    assert.equal(cutTrimBlocked({ chainIn: true }, 'end'), '');
    assert.equal(cutTrimBlocked({}, 'end'), '');
  });
});
