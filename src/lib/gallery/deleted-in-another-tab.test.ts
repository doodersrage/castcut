/**
 * #677: a picture deleted in one tab stays deleted, whatever another tab still has of it. This
 * page is one tab, on stand-in stores that refuse on command; the other tab writes to the stores
 * they share.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const kv = new Map<string, unknown>();
const table = new Map<string, ComfyGalleryEntry>();
let tableFails = false;
const newestFirst = () => [...table.values()].sort((a, b) => b.queuedAt - a.queuedAt);
const query = (limit = Infinity) => ({
  toArray: async () => newestFirst().slice(0, limit),
  first: async () => newestFirst()[0],
  limit: (count: number) => query(count),
});
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async (key: string) => (kv.has(key) ? { key, value: kv.get(key) } : undefined),
        put: async ({ key, value }: { key: string; value: unknown }) => {
          kv.set(key, value);
        },
        delete: async (key: string) => void kv.delete(key),
        toArray: async () => [...kv].map(([key, value]) => ({ key, value })),
      },
      galleryEntries: {
        orderBy: () => ({ reverse: () => query() }),
        bulkPut: async (entries: ComfyGalleryEntry[]) => {
          for (const entry of entries) table.set(entry.id, entry);
        },
        bulkDelete: async (ids: string[]) => {
          for (const id of ids) table.delete(id);
        },
        clear: async () => table.clear(),
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => {
        if (tableFails) throw new Error('quota exceeded');
        return run();
      },
    },
  },
});
// No pushes to a server that isn't there: their retry would keep the test process running.
mock.module('../storage/auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage: () => undefined },
});
/** The browser storage both tabs share. */
const shared = new Map<string, string>();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => shared.get(key) ?? null,
      setItem: (key: string, value: string) => void shared.set(key, value),
      removeItem: (key: string) => void shared.delete(key),
      key: (index: number) => [...shared.keys()][index] ?? null,
      get length() {
        return shared.size;
      },
    },
    requestIdleCallback: () => 0,
    setTimeout,
    clearTimeout,
  }),
});

const DELETED_KEY = 'prompt-studio.gallery-deleted-ids';
const picture = (id: string, queuedAt: number, over: Partial<ComfyGalleryEntry> = {}) =>
  ({ id, promptId: id, prompt: id, status: 'completed', queuedAt, ...over }) as ComfyGalleryEntry;

describe('a picture deleted in another tab', async () => {
  const storage = await import('../storage/browser-storage');
  const gallery = await import('./db-store');
  const deleted = await import('./deleted-ids');
  await storage.initBrowserStorage();
  await gallery.hydrateGalleryStore();
  const shown = () => gallery.getGalleryCache().map(entry => entry.id);
  const change = async (entries: ComfyGalleryEntry[]) => {
    gallery.setGalleryCache(entries);
    await gallery.persistGalleryCache();
  };
  const otherTabDeletes = (id: string) => {
    const list = JSON.parse(shared.get(DELETED_KEY) ?? '{"ids":[]}') as { ids: string[] };
    shared.set(
      DELETED_KEY,
      JSON.stringify({ ids: [...list.ids, id], updatedAt: Date.now() })
    );
    table.delete(id);
  };

  beforeEach(async () => {
    tableFails = false;
    deleted.clearGalleryDeletedIds();
    await change([picture('kept', 3), picture('edited', 2), picture('other', 1)]);
  });

  /** This tab edits a picture, and the browser refuses to save it. */
  const refusedEdit = async () => {
    tableFails = true;
    await change([
      picture('kept', 3),
      picture('edited', 2, { reviewNote: 'mine' }),
      picture('other', 1),
    ]);
    assert.equal(table.get('edited')?.reviewNote, undefined);
  };

  it('is left out of this tab’s unsaved changes when that tab says so', async () => {
    await refusedEdit();
    otherTabDeletes('edited');
    await gallery.reloadGalleryFromDb();
    assert.deepEqual(shown().sort(), ['kept', 'other']);
    tableFails = false;
    await gallery.persistGalleryCache();
    assert.deepEqual([...table.keys()].sort(), ['kept', 'other']);
  });

  it('is not written again by a retry that comes before that tab’s message', async () => {
    await refusedEdit();
    otherTabDeletes('edited');
    tableFails = false;
    await gallery.persistGalleryCache();
    assert.deepEqual([...table.keys()].sort(), ['kept', 'other']);
    assert.deepEqual(shown().sort(), ['kept', 'other']);
  });

  it('stays on the deletion list when this tab deletes something else', async () => {
    otherTabDeletes('edited');
    assert.deepEqual(deleted.rememberGalleryDeletedIds(['other']).sort(), ['edited', 'other']);
    const stored = JSON.parse(shared.get(DELETED_KEY)!) as { ids: string[] };
    assert.deepEqual(stored.ids.sort(), ['edited', 'other']);
  });

  it('a list replaced here (the server’s copy chosen) is that list', () => {
    deleted.rememberGalleryDeletedIds(['edited']);
    deleted.saveGalleryDeletedIds(['from-server']);
    assert.deepEqual(deleted.loadGalleryDeletedIds(), ['from-server']);
  });
});
