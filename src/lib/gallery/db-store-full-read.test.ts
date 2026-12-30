/**
 * The rest of the Gallery behind its first page: read also when the page had a change to save as
 * the Gallery opened, tried again after a failure, and said when it can't be read. Made-up rows.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const table = new Map<string, ComfyGalleryEntry>();
/** How many of the next reads of the whole table fail. */
let failures = 0;
const newestFirst = () => [...table.values()].sort((a, b) => b.queuedAt - a.queuedAt);
const query = (limit = Infinity) => ({
  toArray: async () => {
    if (limit === Infinity && failures > 0) {
      failures -= 1;
      throw new Error('the table did not answer');
    }
    return newestFirst().slice(0, limit);
  },
  first: async () => newestFirst()[0],
  limit: (count: number) => query(count),
});
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: { get: async () => undefined, put: async () => {}, delete: async () => {}, toArray: async () => [] },
      galleryEntries: {
        orderBy: () => ({ reverse: () => query() }),
        bulkPut: async (rows: ComfyGalleryEntry[]) => rows.forEach(row => table.set(row.id, row)),
        bulkDelete: async (ids: string[]) => ids.forEach(id => table.delete(id)),
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});
mock.module('../storage/auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage: () => undefined },
});
/** What the page does when it is idle, or after a while. */
let waiting: (() => void)[] = [];
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
    requestIdleCallback: (run: () => void) => waiting.push(run),
    setTimeout: (run: () => void) => waiting.push(run),
    clearTimeout: () => undefined,
  }),
});
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
};
const aWhile = async () => {
  for (const run of waiting.splice(0)) run();
  await settle();
};
const picture = (id: string, queuedAt: number) =>
  ({ id, promptId: id, prompt: id, status: 'completed', queuedAt }) as ComfyGalleryEntry;
const PAGE = 48;
let visit = 0;
/** The page opened anew: the store with nothing read. */
const open = async () =>
  (await import(`./db-store?visit=${(visit += 1)}`)) as typeof import('./db-store');

describe('the rest of the Gallery', () => {
  beforeEach(() => {
    table.clear();
    waiting = [];
    failures = 0;
    for (let i = 0; i < PAGE + 5; i += 1) table.set(`p${i}`, picture(`p${i}`, i));
  });

  it('is read after the first page', async () => {
    const store = await open();
    await store.hydrateGalleryStore();
    assert.deepEqual([store.galleryReadState(), store.getGalleryCache().length], ['part', PAGE]);
    await aWhile();
    assert.deepEqual([store.galleryReadState(), store.getGalleryCache().length], ['all', PAGE + 5]);
  });

  it('is read too when a change waited to be saved as the Gallery opened', async () => {
    const store = await open();
    store.setGalleryCache([picture('new', 999)]);
    await store.hydrateGalleryStore();
    await aWhile();
    assert.deepEqual([store.galleryReadState(), store.getGalleryCache().length], ['all', PAGE + 6]);
    assert.equal(table.size, PAGE + 6);
  });

  it('is asked for again after a failed read', async () => {
    const store = await open();
    failures = 1;
    await store.hydrateGalleryStore();
    await aWhile();
    assert.deepEqual([store.galleryReadState(), store.getGalleryCache().length], ['part', PAGE]);
    await aWhile();
    assert.deepEqual([store.galleryReadState(), store.getGalleryCache().length], ['all', PAGE + 5]);
  });

  it('is said to have failed when it fails again and again, and the page is told', async () => {
    const store = await open();
    failures = 3;
    await store.hydrateGalleryStore();
    let told = 0;
    window.addEventListener('comfyui-gallery-updated', () => (told += 1));
    await aWhile();
    await aWhile();
    assert.deepEqual([store.galleryReadState(), told], ['part', 0]);
    await aWhile();
    assert.deepEqual([store.galleryReadState(), told, waiting.length], ['failed', 1, 0]);
    assert.equal(store.getGalleryCache().length, PAGE);
    // Whoever needs all of it asks once more, and then it is all there.
    await store.awaitFullGalleryHydration();
    assert.deepEqual([store.galleryReadState(), store.getGalleryCache().length], ['all', PAGE + 5]);
  });
});
