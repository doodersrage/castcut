/**
 * A Scene card never shows a take the adult check holds — a legacy 'unchecked' take filed on the
 * scene before 2026-12-06 included — until its re-check passes it. Display only (2026-12-06).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneThumbUrl, shownSceneTakes } from './scenes';
import { heldGalleryPromptIds } from '../gallery/adult-check';

const takes = [
  { id: 'a', promptId: 'a', imageUrl: '/view/a.png', at: 1 },
  { id: 'b', promptId: 'b', imageUrl: '/view/b.png', at: 2 },
  { id: 'c', imageUrl: '/view/c.png', at: 3 },
];
const gallery = [
  { promptId: 'a', adultCheck: { state: 'passed' as const, at: 1 } },
  { promptId: 'b', adultCheck: { state: 'unchecked' as const, at: 1 } },
  { promptId: 'c', adultCheck: { state: 'withheld' as const, cause: 'unchecked' as const, at: 1 } },
  { promptId: 'd', adultCheck: { state: 'pending' as const, at: 1 } },
  { promptId: 'e' },
];

describe('Scene takes held by the adult check', () => {
  it('held ids: pending, withheld and legacy unchecked', () => {
    assert.deepEqual([...heldGalleryPromptIds(gallery)].sort(), ['b', 'c', 'd']);
  });

  it('the takes list leaves held takes out; the stored list is untouched', () => {
    const held = heldGalleryPromptIds(gallery);
    assert.deepEqual(shownSceneTakes(takes, held).map(take => take.id), ['a']);
    assert.equal(takes.length, 3);
    assert.deepEqual(shownSceneTakes(takes, new Set()).map(take => take.id), ['a', 'b', 'c']);
  });

  it("the scene tile never shows a held take, even the kept one", () => {
    const held = heldGalleryPromptIds(gallery);
    assert.equal(sceneThumbUrl({ takes, keptTakeId: 'b' }, held), '/view/a.png');
    assert.equal(sceneThumbUrl({ takes, keptTakeId: 'a' }, held), '/view/a.png');
    assert.equal(sceneThumbUrl({ takes: takes.slice(1), keptTakeId: 'b' }, held), undefined);
    // Passed on re-check: shown again.
    assert.equal(sceneThumbUrl({ takes, keptTakeId: 'b' }, new Set(['c'])), '/view/b.png');
  });
});
