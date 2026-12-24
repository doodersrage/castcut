/**
 * The clean-ups before the browser's stored data is read, or when it couldn't be (#697): "nothing
 * uses it" would only mean "not known", so nothing may go. One stand-in database, as the app
 * starts it.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

type Reads = 'waiting' | 'work' | 'fail' | 'one hot key fails';
let reads: Reads = 'waiting';
const table = new Map<string, ComfyGalleryEntry>();
const answer = async <T>(value: T): Promise<T> => {
  if (reads === 'waiting') return new Promise(() => {});
  if (reads === 'fail') throw new Error('UnknownError');
  return value;
};
const query = () => ({
  toArray: async () => [...table.values()],
  first: async () => [...table.values()][0],
  limit: () => query(),
});
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async (key: string) => {
          if (reads === 'one hot key fails' && key === 'comfy-prompt-tool-settings-tools-v1') {
            throw new Error('UnknownError');
          }
          return answer(undefined);
        },
        toArray: () => answer([]),
        put: async () => {},
        bulkPut: async () => {},
        delete: async () => {},
      },
      galleryEntries: {
        orderBy: () => ({ reverse: query }),
        bulkPut: async (entries: ComfyGalleryEntry[]) => {
          for (const entry of entries) table.set(entry.id, entry);
        },
        bulkDelete: async (ids: string[]) => {
          for (const id of ids) table.delete(id);
        },
        clear: async () => table.clear(),
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});
mock.module('../storage/auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage: () => undefined },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
    setTimeout: () => 0,
    clearTimeout: () => {},
  }),
});

const DAY = 86_400_000;
const entry = (id: string, at: number, extra: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id,
    promptId: `job-${id}`,
    prompt: '',
    status: 'completed',
    queuedAt: at,
    completedAt: at,
    images: [],
    ...extra,
  }) as unknown as ComfyGalleryEntry;
// Newest first; the favourites are the oldest, at the end of the list.
const entries = [
  ...Array.from({ length: 5000 }, (_, i) => entry(`e${i}`, 9000 - i)),
  ...Array.from({ length: 3 }, (_, i) => entry(`fav${i}`, 3 - i, { favorite: true })),
];

describe('clean-ups and saved work that isn’t loaded (#697)', async () => {
  const storage = await import('../storage/browser-storage');
  const keep = await import('./protected-ids');
  const start = (next: Reads) => {
    reads = next;
    storage.resetBrowserStorageCache();
    return storage.initBrowserStorage();
  };
  const nothingGoes = () => {
    assert.equal(keep.partitionGalleryForArchivePurge(entries, []).purgeable.length, 0);
    assert.equal(keep.capGalleryForSavedWork(entries, 5000, []).evicted.length, 0);
  };
  beforeEach(() => table.clear());

  it('while it loads, nothing goes, and the message says so', () => {
    void start('waiting');
    nothingGoes();
    assert.match(keep.nothingToPurgeMessage(entries.length), /still loading/);
  });

  for (const broken of ['fail', 'one hot key fails'] as const) {
    it(`when it couldn’t be read (${broken}), nothing goes, and the message says that`, async () => {
      await start(broken);
      nothingGoes();
      assert.equal(
        keep.nothingToPurgeMessage(entries.length),
        "Your saved work couldn't be read, so nothing was removed. Reload the page and try again."
      );
    });
  }

  it('once it is loaded, what nothing uses is free', async () => {
    await start('work');
    assert.equal(keep.partitionGalleryForArchivePurge(entries, []).purgeable.length, 5000);
  });

  it('files saved before loading are still in the database after it, whatever their place', async () => {
    void start('waiting');
    const store = await import('./db-store');
    await store.hydrateGalleryStore();
    store.setGalleryCache(entries);
    await start('work');
    // A progress update, then the write to the database.
    store.setGalleryCache(store.getGalleryCache());
    await store.persistGalleryCache();
    assert.equal(table.size, entries.length);
    assert.ok(['fav0', 'fav1', 'fav2'].every(id => table.has(id)));
  });

  it('no stored graph is dropped for its age or size', async () => {
    const { getGalleryEntryById } = await import('./db-store');
    const { saveComfyGallery } = await import('./comfyui-gallery');
    const old = entry('old', Date.now() - 90 * DAY, { workflowJson: '{"1":{}}' });
    void start('waiting');
    saveComfyGallery([old], { syncRemote: false });
    assert.equal(getGalleryEntryById('old')?.workflowJson, old.workflowJson);
    await start('work');
    saveComfyGallery([old], { syncRemote: false });
    assert.equal(getGalleryEntryById('old')?.workflowJson, undefined);
  });
});
