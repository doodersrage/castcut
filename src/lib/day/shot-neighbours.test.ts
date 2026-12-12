import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextShotOf, shotNeighbours, shotScriptOrder } from './shot-neighbours';
import type { SavedScene } from './scenes';

/** The shots either side while a take is chosen (Scene brief item 1, 2026-12-03). */
const shot = (id: string, sceneId: string, shotId: string, createdAt: number, extra: Partial<SavedScene> = {}): SavedScene =>
  ({
    id,
    castId: 'mara',
    name: id,
    slot: { id: 'morning', label: 'Morning' },
    takes: [],
    fromScript: { scriptId: 'sc', sceneId, shotId },
    createdAt,
    updatedAt: createdAt,
    ...extra,
  }) as SavedScene;

const script = {
  id: 'sc',
  source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nINT. BAR - NIGHT\n\nShe waits.\n',
  shots: [
    { id: 'k1', sceneId: 'int-kitchen-morning', madeSceneId: 'a' },
    { id: 'k2', sceneId: 'int-kitchen-morning', madeSceneId: 'b' },
    { id: 'b1', sceneId: 'int-bar-night', madeSceneId: 'c' },
  ],
};

describe('the shots either side of a shot', () => {
  // Made out of order (c first): the script's order still decides.
  const a = shot('a', 'int-kitchen-morning', 'k1', 3, {
    takes: [{ id: 'a1', imageUrl: '/a1.png', at: 1 }, { id: 'a2', imageUrl: '/a2.png', at: 2 }],
    keptTakeId: 'a1',
  });
  const b = shot('b', 'int-kitchen-morning', 'k2', 2);
  const c = shot('c', 'int-bar-night', 'b1', 1, { takes: [{ id: 'c1', imageUrl: '/c1.png', at: 1 }] });
  const loose = { ...shot('loose', '', '', 4), fromScript: undefined } as SavedScene;
  const scenes = [c, b, a, loose];

  it("in its script's order: the kept still before, the newest take after", () => {
    assert.deepEqual(shotNeighbours(b, scenes, [script]), {
      before: { id: 'a', name: 'a', thumb: '/a1.png', kept: true },
      after: { id: 'c', name: 'c', thumb: '/c1.png', kept: false },
    });
    // The first shot has only an after; the last only a before; one with no take, no picture.
    assert.deepEqual(shotNeighbours(a, scenes, [script]), { after: { id: 'b', name: 'b', kept: false } });
    assert.equal(shotNeighbours(c, scenes, [script])?.after, undefined);
    assert.deepEqual(shotScriptOrder(b, scenes, [script])?.map(scene => scene.id), ['a', 'b', 'c']);
  });

  it('a loose shot, or one whose script is gone, shows nothing extra', () => {
    assert.equal(shotNeighbours(loose, scenes, [script]), null);
    assert.equal(shotNeighbours(b, scenes, []), null);
  });

  it("another Cast's Scenes of the same script id are not neighbours", () => {
    const other = { ...shot('x', 'int-kitchen-morning', 'k9', 2.5), castId: 'mateo' } as SavedScene;
    assert.deepEqual(shotScriptOrder(b, [...scenes, other], [script])?.map(scene => scene.id), ['a', 'b', 'c']);
  });
});

describe('the next shot (Next shot, the ] key)', () => {
  const a = shot('a', 'int-kitchen-morning', 'k1', 3);
  const b = shot('b', 'int-kitchen-morning', 'k2', 2);
  const c = shot('c', 'int-bar-night', 'b1', 1);
  const loose1 = { ...shot('l1', '', '', 4), fromScript: undefined } as SavedScene;
  const loose2 = { ...shot('l2', '', '', 5), fromScript: undefined } as SavedScene;
  const scenes = [c, loose2, b, a, loose1];

  it("a script's shot: the next in its script's order; none after the last", () => {
    assert.equal(nextShotOf(a, scenes, [script])?.id, 'b');
    assert.equal(nextShotOf(b, scenes, [script])?.id, 'c');
    assert.equal(nextShotOf(c, scenes, [script]), undefined);
  });

  it('a loose shot (or one whose script is gone): the next made', () => {
    assert.equal(nextShotOf(loose1, scenes, [script])?.id, 'l2');
    assert.equal(nextShotOf(loose2, scenes, [script]), undefined);
    assert.equal(nextShotOf(c, scenes, [])?.id, 'b');
  });

  it('no shot open: none', () => {
    assert.equal(nextShotOf(undefined, scenes, [script]), undefined);
  });
});

describe("a short's moment opened on Scene (Scene brief item 3)", () => {
  it('is its own Scene: the one its short keeps for the card; none for a board with no short', async () => {
    const { shortMomentSceneOf } = await import('./scene-links');
    const card = { ...shot('card', 'int-bar-night', 'b1', 1), fromDaySlot: 'evening' } as SavedScene;
    const copy = { ...shot('copy', '', '', 2), fromScript: undefined, fromDaySlot: undefined } as unknown as SavedScene;
    const day = { shortLink: { castId: 'mara', scriptId: 'sc', fingerprint: '', syncedAt: 0 } };
    assert.equal(shortMomentSceneOf(day, 'evening', 'mara', [copy, card])?.id, 'card');
    assert.equal(shortMomentSceneOf({}, 'evening', 'mara', [copy, card]), undefined);
    assert.equal(shortMomentSceneOf(day, 'evening', 'mateo', [copy, card]), undefined);
    assert.equal(shortMomentSceneOf(day, 'morning', 'mara', [copy, card]), undefined);
  });
});
