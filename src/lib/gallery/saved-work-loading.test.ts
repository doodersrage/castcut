/**
 * The clean-ups before the browser's stored data is read (#697): "nothing uses it" would only mean
 * "not loaded yet", so nothing may go.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

// A database that hasn't answered yet.
const waiting = () => new Promise(() => {});
mock.module('../app/db', {
  namedExports: { appDb: { kv: { get: waiting, toArray: waiting, bulkPut: waiting } } },
});

const entries = Array.from(
  { length: 5003 },
  (_, i) =>
    ({
      id: `e${i}`,
      promptId: `job-${i}`,
      prompt: '',
      status: 'completed',
      queuedAt: i,
      images: [],
    }) as unknown as ComfyGalleryEntry
);

describe('before the saved work is loaded', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  before(async () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
        addEventListener() {},
        dispatchEvent: () => true,
      },
    });
    const { resetBrowserStorageCache } = await import('../storage/browser-storage');
    resetBrowserStorageCache();
  });
  after(() => {
    if (had) Object.defineProperty(globalThis, 'window', had);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  it('Purge rest and the size limit remove nothing, and say why', async () => {
    const { capGalleryForSavedWork, nothingToPurgeMessage, partitionGalleryForArchivePurge } =
      await import('./protected-ids');
    assert.equal(partitionGalleryForArchivePurge(entries, []).purgeable.length, 0);
    assert.equal(capGalleryForSavedWork(entries, 5000, []).evicted.length, 0);
    assert.match(nothingToPurgeMessage(entries.length), /still loading/);
  });

  it('the Gallery’s store drops none of them either', async () => {
    const { getGalleryCache, setGalleryCache } = await import('./db-store');
    setGalleryCache(entries);
    assert.equal(getGalleryCache().length, entries.length);
  });
});
