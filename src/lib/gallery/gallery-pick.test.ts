import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery';
import type { GalleryAdultCheckState } from './adult-check';
import { GALLERY_PICK_WAITING, galleryPickRefusal, galleryPickRefusalIn } from './gallery-pick';

function entry(id: string, state?: GalleryAdultCheckState, extra?: Partial<ComfyGalleryEntry>) {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `a still ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

// The pick runs in the page, the same with sign-in off or on: the marks it reads are the page's.
describe('the plate picker (Gallery pick mode)', () => {
  it('refuses a still waiting for its picture check', () => {
    const pending = entry('a', 'pending');
    assert.equal(galleryPickRefusalIn(pending, [pending]), GALLERY_PICK_WAITING);
    assert.equal(galleryPickRefusal(pending), GALLERY_PICK_WAITING, 'the card is not pickable');
  });

  it('refuses a withheld still', () => {
    const withheld = entry('b', 'withheld');
    assert.equal(galleryPickRefusalIn(withheld, [withheld]), GALLERY_PICK_WAITING);
    assert.equal(galleryPickRefusal(withheld), GALLERY_PICK_WAITING);
  });

  it('refuses a still made from one that is withheld or waiting', () => {
    for (const state of ['pending', 'withheld'] as const) {
      const parent = entry('p', state);
      const child = entry('c', 'passed', { parentGalleryEntryId: 'p' });
      assert.equal(galleryPickRefusalIn(child, [parent, child]), GALLERY_PICK_WAITING, state);
    }
  });

  it('offers a passed still, and one never marked', () => {
    const passed = entry('d', 'passed');
    const unmarked = entry('e');
    assert.equal(galleryPickRefusalIn(passed, [passed]), null);
    assert.equal(galleryPickRefusal(passed), null);
    assert.equal(galleryPickRefusalIn(unmarked, [unmarked]), null);
  });

  it('still refuses what is not a completed still', () => {
    assert.equal(galleryPickRefusal(entry('f', undefined, { status: 'running' })), 'Pick a completed still image.');
    assert.equal(galleryPickRefusal(null), 'Pick a completed still image.');
  });
});
