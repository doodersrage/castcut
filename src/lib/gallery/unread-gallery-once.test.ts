/** #722: one passing error of the Gallery's table doesn't stop the page from saving. */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

const kv = new Map<string, unknown>([['kept', 1]]);
const table = new Map<string, ComfyGalleryEntry>();
/** How many of the next reads fail. */
let failing = 0;
const read =
  <T>(value: () => T) =>
  async (): Promise<T> => {
    if (failing > 0) {
      failing -= 1;
      throw new Error('UnknownError');
    }
    return value();
  };
const rows = () => ({
  toArray: read(() => [...table.values()]),
  first: read(() => [...table.values()][0]),
  limit: rows,
});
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

it('the first page read, then one background read fails: read again, and saves are kept', async () => {
  const browser = installSyncTestBrowser();
  const storage = await import('../storage/browser-storage');
  const gallery = await import('./db-store');
  for (const id of ['t1', 't2']) table.set(id, take(id));
  await storage.initBrowserStorage();
  await gallery.hydrateGalleryStore();
  // The rest of the table is read in the background.
  failing = 1;
  await gallery.awaitFullGalleryHydration();
  assert.equal(failing, 0);
  assert.equal(storage.isSavedWorkUnread(), false);
  storage.writeBrowserValue('kept', 'saved');
  await storage.flushBrowserStorageNow();
  assert.equal(kv.get('kept'), 'saved');
  browser.restore();
});
