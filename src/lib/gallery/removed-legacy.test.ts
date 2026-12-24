import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

// The Gallery's old localStorage copy, with IndexedDB off.
const storage = new Map<string, unknown>();
mock.module('../app/db', { namedExports: { appDb: null } });
(globalThis as unknown as { window: unknown }).window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
};

const entry = (id: string): ComfyGalleryEntry => ({
  id,
  promptId: id,
  prompt: id,
  comfyUrl: 'http://127.0.0.1:8188',
  status: 'completed',
  queuedAt: 1,
  completedAt: 2,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
});

describe('the old localStorage copy of the Gallery', async () => {
  const real = await import('../storage/browser-storage');
  mock.module('../storage/browser-storage', {
    namedExports: {
      ...real,
      readBrowserValue: (key: string) => storage.get(key) ?? null,
      readBrowserValueOfAnyTab: () => null,
      writeBrowserValue: (key: string, value: unknown) => void storage.set(key, value),
      removeBrowserKey: (key: string) => void storage.delete(key),
    },
  });
  const { loadComfyGallery } = await import('./comfyui-gallery');
  const { getGalleryCache, primeGalleryCacheSync, setGalleryCache } = await import('./db-store');
  const { rememberGalleryDeletedIds } = await import('./deleted-ids');
  const ids = (entries: ComfyGalleryEntry[]) => entries.map(item => item.id);

  beforeEach(() => {
    storage.clear();
    setGalleryCache([]);
    storage.set('comfyui-gallery-v1', [entry('removed'), entry('kept')]);
  });

  it('still lists what was not removed', () => {
    assert.deepEqual(ids(loadComfyGallery()), ['removed', 'kept']);
  });

  it('never lists a removed picture when the Gallery is empty', () => {
    rememberGalleryDeletedIds(['removed']);
    assert.deepEqual(ids(loadComfyGallery()), ['kept']);
  });

  it('never loads a removed picture when the Gallery is opened again', () => {
    rememberGalleryDeletedIds(['removed']);
    primeGalleryCacheSync();
    assert.deepEqual(ids(getGalleryCache()), ['kept']);
  });
});
