/** Cast transfer: a bundle's pictures arrive with the adult mark this install can vouch for. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { castBundleGalleryEntry } from './bundle-client';

const entry = (prompt: string, adultCheck?: ComfyGalleryEntry['adultCheck']): ComfyGalleryEntry => ({
  id: 'e1',
  promptId: 'p1',
  prompt,
  comfyUrl: 'http://other-host:8188',
  status: 'completed',
  queuedAt: 1,
  images: [{ filename: 'p1.png', subfolder: '', type: 'output' }],
  ...(adultCheck ? { adultCheck } : {}),
});

describe('Cast transfer and the adult check (2026-12-06)', () => {
  it("a bundled 'passed' mark is not trusted: the picture is held for the re-check", () => {
    const added = castBundleGalleryEntry(
      entry('dancing in the kitchen', { state: 'passed', reason: 'clearly adult (95%)', at: 1 }),
      'cast-2',
      ''
    );
    assert.equal(added.adultCheck?.state, 'pending');
    assert.equal(added.adultCheck?.sweep, true);
    assert.equal(added.characterId, 'cast-2');
    assert.equal(added.comfyUrl, '');
  });

  it('unmarked adult words, or no words, are held for the check; plain words are read by the picture check; withheld stays withheld', () => {
    assert.equal(castBundleGalleryEntry(entry('naked on the bed'), 'c', '').adultCheck?.sweep, true);
    assert.equal(castBundleGalleryEntry(entry(''), 'c', '').adultCheck?.sweep, true);
    // Plain words: held only while its picture is read (picture-check.ts, 2026-12-07).
    const plain = castBundleGalleryEntry(entry('a lighthouse at dusk'), 'c', '').adultCheck;
    assert.equal(plain?.state, 'pending');
    assert.equal(plain?.classify, true);
    assert.equal(plain?.sweep, undefined);
    const withheld = castBundleGalleryEntry(
      entry('naked', { state: 'withheld', reason: 'read as not clearly adult', at: 1 }),
      'c',
      ''
    );
    assert.equal(withheld.adultCheck?.state, 'withheld');
  });
});
