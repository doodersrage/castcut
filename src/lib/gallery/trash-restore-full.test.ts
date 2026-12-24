/**
 * #446: a full Gallery trims its oldest entry at once, which can be the one just restored. The
 * real Gallery and Recently deleted, in a stand-in browser.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { cancelScheduledAutoPush } from '../storage/auto-storage-sync';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { loadComfyGallery, saveComfyGallery } from './comfyui-gallery';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { MAX_GALLERY_ENTRIES } from './comfyui-gallery-storage-meta';
import { addToTrash, galleryEntryTrashItem, loadTrash } from './trash';
import { restoreGalleryTrashItem } from './trash-restore';
import { undoGalleryDeletes } from './trash-undo';

const g = globalThis as unknown as Record<string, unknown>;
const saved = { window: g.window, fetch: g.fetch, BroadcastChannel: g.BroadcastChannel };

const entry = (n: number): ComfyGalleryEntry =>
  ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    promptId: `p-${n}`,
    prompt: `render ${n}`,
    comfyUrl: '',
    status: 'completed',
    queuedAt: n + 1,
    completedAt: n + 1,
    images: [],
  }) as ComfyGalleryEntry;

describe('Restore with the Gallery full (#446)', () => {
  before(() => {
    const values = new Map<string, string>();
    g.BroadcastChannel = undefined;
    g.fetch = async () => new Response('{}');
    g.window = {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
      },
      setTimeout: () => 0,
      clearTimeout: () => {},
      addEventListener: () => {},
      dispatchEvent: () => true,
    };
    resetBrowserStorageCache();
  });
  after(() => {
    cancelScheduledAutoPush();
    Object.assign(g, saved);
  });

  it('stays in Recently deleted, and says why; with room it comes back', async () => {
    const newer = Array.from({ length: MAX_GALLERY_ENTRIES }, (_, n) => entry(n + 1));
    saveComfyGallery(newer, { syncRemote: false });
    const item = galleryEntryTrashItem(entry(0));
    addToTrash([item]);
    const said: string[] = [];
    await undoGalleryDeletes([item.id], {
      restore: restoreGalleryTrashItem,
      toast: input => said.push(input.text),
      warn: () => {},
    });
    assert.deepEqual(loadTrash().map(kept => kept.id), [item.id]);
    assert.deepEqual(said, [
      "Brought back 0 of 1. 1 couldn't be restored because the Gallery is full; make room there, then restore from Recently deleted.",
    ]);

    saveComfyGallery(newer.slice(10), { syncRemote: false });
    const back = await restoreGalleryTrashItem(item.id);
    assert.ok(loadComfyGallery().some(kept => kept.id === back?.id));
    assert.deepEqual(loadTrash(), []);
  });
});
