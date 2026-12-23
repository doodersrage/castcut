/** #722: the Gallery's own table can't be read: nothing here replaces it, or anything else. */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

const kv = new Map<string, unknown>([['kept', 1]]);
const table = new Map<string, ComfyGalleryEntry>();
const rows = () => {
  const fail = async () => {
    throw new Error('UnknownError');
  };
  return { toArray: fail, first: fail, limit: rows };
};
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async () => undefined,
        put: async ({ key, value }: { key: string; value: unknown }) => void kv.set(key, value),
        delete: async (key: string) => void kv.delete(key),
        toArray: async () => [...kv].map(([key, value]) => ({ key, value })),
      },
      galleryEntries: {
        orderBy: () => ({ reverse: rows }),
        bulkPut: async (list: ComfyGalleryEntry[]) => {
          for (const entry of list) table.set(entry.id, entry);
        },
        bulkDelete: async (ids: string[]) => ids.forEach(id => table.delete(id)),
        clear: async () => table.clear(),
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});
mock.module('../storage/auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage: () => undefined },
});

const take = (id: string) =>
  ({ id, promptId: `job-${id}`, prompt: '', status: 'completed', queuedAt: 1, images: [] }) as never;

it('no save, of a file or of anything else, until the page is loaded again', async () => {
  const browser = installSyncTestBrowser();
  const storage = await import('../storage/browser-storage');
  const gallery = await import('./db-store');
  for (const id of ['t1', 't2']) table.set(id, take(id));
  await storage.initBrowserStorage();
  assert.equal(storage.isSavedWorkUnread(), false);
  await gallery.hydrateGalleryStore();
  assert.equal(storage.isSavedWorkUnread(), true);

  gallery.setGalleryCache([take('t3')]);
  await gallery.persistGalleryCache();
  storage.writeBrowserValue('kept', 2);
  await storage.flushBrowserStorageNow();
  assert.deepEqual([...table.keys()], ['t1', 't2']);
  assert.equal(kv.get('kept'), 1);

  // On purpose ("Reset local data"): it goes.
  await storage.withDeliberateSaves(() => gallery.clearGalleryDb());
  assert.equal(table.size, 0);
  browser.restore();
});
