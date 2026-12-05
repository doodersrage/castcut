import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneJoinIn, sceneJoinOut } from '../day/continuous-take';
import { normalizeDaySlotStills } from '../day/planner';
import { normalizeSavedScene, type SavedScene } from '../day/scenes';
import { applyCutShotEdits, type KeyedShot } from './cut-plan';
import { cutExtraShots } from './cut-room';
import { JOIN_NEXT_DROP_SEC, joinFrameEndSec, normalizeJoinFrame } from './join-frame';

const scene = (id: string, extra: Partial<SavedScene> = {}): SavedScene =>
  ({
    id,
    castId: 'cast',
    name: id,
    slot: {},
    takes: [{ id: `${id}-take`, imageUrl: '/still.png', clipUrl: `/${id}.mp4`, at: 1 }],
    keptTakeId: `${id}-take`,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) as SavedScene;

describe('a join frame', () => {
  it('reads only a whole frame index and a sane rate', () => {
    assert.deepEqual(normalizeJoinFrame(42, 24), { frame: 42, fps: 24 });
    assert.deepEqual(normalizeJoinFrame(7, 23.976), { frame: 7, fps: 23.976 });
    for (const [frame, fps] of [
      [undefined, 24],
      [42, undefined],
      [4.5, 24],
      [-1, 24],
      [42, 0],
      ['42', 24],
      [42, Number.NaN],
    ]) {
      assert.equal(normalizeJoinFrame(frame, fps), undefined, `${frame} @ ${fps}`);
    }
  });

  it('cuts at the end of the frame, never past the next one’s start', () => {
    // (6 + 1)/24 = 0.291666…: to the millisecond that is 0.292, after frame 7 starts.
    assert.ok(joinFrameEndSec({ frame: 6, fps: 24 }) <= 7 / 24);
    assert.ok(joinFrameEndSec({ frame: 6, fps: 24 }) > 7 / 24 - 1e-5);
    assert.ok(joinFrameEndSec({ frame: 10, fps: 16 }) <= 11 / 16);
    // The next clip leaves out its first frame and keeps its second.
    assert.ok(JOIN_NEXT_DROP_SEC > 0 && JOIN_NEXT_DROP_SEC <= 1 / 24);
  });
});

describe('a scene’s join on a frame', () => {
  const a = scene('a');
  const chain = { sceneId: 'a', clipUrl: '/a.mp4', atSec: 1.75 };

  it('cuts a continuous take by its index when it was kept, and drops the copy', () => {
    const b = scene('b', {
      continuousTake: true,
      takes: [{ id: 'b-take', imageUrl: '/f.png', clipUrl: '/b.mp4', at: 1, chainFrom: { ...chain, frame: 42, fps: 24 } }],
    });
    assert.deepEqual(sceneJoinOut(a, [a, b]), { endSec: joinFrameEndSec({ frame: 42, fps: 24 }), byFrame: true });
    assert.deepEqual(sceneJoinIn(b, [a, b]), { dropSec: JOIN_NEXT_DROP_SEC });
  });

  it('joins a chain saved by time alone as it always did', () => {
    const b = scene('b', {
      continuousTake: true,
      takes: [{ id: 'b-take', imageUrl: '/f.png', clipUrl: '/b.mp4', at: 1, chainFrom: chain }],
    });
    assert.deepEqual(sceneJoinOut(a, [a, b]), {
      endSec: Math.round((1.75 + 1 / 24) * 1000) / 1000,
      byFrame: false,
    });
    assert.deepEqual(sceneJoinIn(b, [a, b]), { dropSec: 0 });
  });

  it('joins a Continue on its frame while its take and the clip it came from are kept', () => {
    const link = { sceneId: 'a', takeId: 'a-take', clipUrl: '/a.mp4', frame: 40, fps: 24, startTakeId: 'c-take' };
    const c = scene('c', { continuesFrom: link });
    assert.deepEqual(sceneJoinOut(a, [a, c]), { endSec: joinFrameEndSec({ frame: 40, fps: 24 }), byFrame: true });
    assert.deepEqual(sceneJoinIn(c, [a, c]), { dropSec: JOIN_NEXT_DROP_SEC });
    // Another take kept here, or a new clip kept there: no join.
    const other = scene('c', { continuesFrom: link, takes: [...c.takes, { id: 'new', imageUrl: '/n.png', clipUrl: '/n.mp4', at: 2 }], keptTakeId: 'new' });
    assert.equal(sceneJoinIn(other, [a, other]), undefined);
    const redone = scene('a', { takes: [{ id: 'a-take', imageUrl: '/s.png', clipUrl: '/a2.mp4', at: 1 }] });
    assert.equal(sceneJoinOut(redone, [redone, c]), undefined);
    // A Continue saved before the frame was kept: no join, as before.
    const old = scene('c', { continuesFrom: { sceneId: 'a', takeId: 'a-take' } });
    assert.equal(sceneJoinOut(a, [a, old]), undefined);
    assert.equal(sceneJoinIn(old, [a, old]), undefined);
  });

  it('keeps the frame through a save, and reads an old or broken one as before', () => {
    const saved = normalizeSavedScene({
      ...scene('b'),
      continuousTake: true,
      takes: [{ id: 'b-take', imageUrl: '/f.png', clipUrl: '/b.mp4', at: 1, chainFrom: { ...chain, frame: 42, fps: 24 } }],
      continuesFrom: { sceneId: 'a', takeId: 'a-take', clipUrl: '/a.mp4', frame: 40, fps: 24, startTakeId: 'b-take' },
    });
    assert.deepEqual(saved?.takes[0]?.chainFrom, { ...chain, frame: 42, fps: 24 });
    assert.deepEqual(saved?.continuesFrom, { sceneId: 'a', takeId: 'a-take', clipUrl: '/a.mp4', frame: 40, fps: 24, startTakeId: 'b-take' });
    const old = normalizeSavedScene({
      ...scene('b'),
      takes: [{ id: 'b-take', imageUrl: '/f.png', clipUrl: '/b.mp4', at: 1, chainFrom: chain }],
      continuesFrom: { sceneId: 'a', takeId: 'a-take' },
    });
    assert.deepEqual(old?.takes[0]?.chainFrom, chain);
    assert.deepEqual(old?.continuesFrom, { sceneId: 'a', takeId: 'a-take' });
    const broken = normalizeSavedScene({
      ...scene('b'),
      takes: [{ id: 'b-take', imageUrl: '/f.png', clipUrl: '/b.mp4', at: 1, chainFrom: { ...chain, frame: 'x', fps: 24 } }],
      continuesFrom: { sceneId: 'a', takeId: 'a-take', clipUrl: '/a.mp4', frame: 40 },
    });
    assert.deepEqual(broken?.takes[0]?.chainFrom, chain);
    assert.deepEqual(broken?.continuesFrom, { sceneId: 'a', takeId: 'a-take' });
  });
});

describe('a Short still’s clip chain', () => {
  it('keeps the frame, and reads one saved before or broken as before', () => {
    const chain = { sceneId: 'a', clipUrl: '/a.mp4', atSec: 1.75 };
    const stills = normalizeDaySlotStills([
      { slotId: 'morning', imageUrl: '/m.png', clipChain: { ...chain, frame: 42, fps: 24 } },
      { slotId: 'afternoon', imageUrl: '/m.png', clipChain: chain },
      { slotId: 'evening', imageUrl: '/m.png', clipChain: { ...chain, frame: 42, fps: 'x' } },
    ] as never);
    const of = (id: string) => stills.find(still => still.slotId === id);
    const [kept, old, broken] = [of('morning'), of('afternoon'), of('evening')];
    assert.deepEqual(kept?.clipChain, { ...chain, frame: 42, fps: 24 });
    assert.deepEqual(old?.clipChain, chain);
    assert.deepEqual(broken?.clipChain, chain);
  });
});

describe('a Cut bridge’s joins', () => {
  const shots: KeyedShot[] = [
    { key: 'a', title: 'A', url: '/a.mp4', kind: 'clip' },
    { key: 'b', title: 'B', url: '/b.mp4', kind: 'clip' },
  ];
  const bridge = (extra: Record<string, unknown> = {}) =>
    cutExtraShots(
      [{ key: 'x:br', kind: 'bridge', from: 'a', to: 'b', status: 'ready', url: '/br.mp4', ...extra }],
      [],
      () => ''
    )[0]!;
  const order = { order: ['a', 'x:br', 'b'] };

  it('ends the shot before on its frame and drops the copies at both ends', () => {
    const [a, br, b] = applyCutShotEdits([shots[0]!, bridge({ fromFrame: 42, fromFps: 24 }), shots[1]!], order);
    assert.equal(a!.trimEndSec, joinFrameEndSec({ frame: 42, fps: 24 }));
    assert.equal(a!.chainOut, true);
    assert.equal(br!.trimStartSec, JOIN_NEXT_DROP_SEC);
    assert.equal(br!.chainIn, true);
    assert.equal(br!.chainOut, true);
    assert.equal(b!.trimStartSec, JOIN_NEXT_DROP_SEC);
    assert.equal(b!.chainIn, true);
  });

  it('joins a bridge saved before the frame was kept as it did', () => {
    const [a, br, b] = applyCutShotEdits([shots[0]!, bridge(), shots[1]!], order);
    assert.equal(a!.trimEndSec, undefined);
    assert.equal(br!.trimStartSec, undefined);
    assert.equal(b!.trimStartSec, undefined);
    assert.equal(a!.chainOut, undefined);
  });

  it('leaves a sped-up shot, or a next shot trimmed at its start, as cut', () => {
    const [a, , b] = applyCutShotEdits([shots[0]!, bridge({ fromFrame: 42, fromFps: 24 }), shots[1]!], {
      ...order,
      shots: { a: { speed: 2 }, b: { trimStartSec: 0.5 } },
    });
    assert.equal(a!.chainOut, undefined);
    assert.equal(b!.trimStartSec, 0.5);
    assert.equal(b!.chainIn, undefined);
  });
});
