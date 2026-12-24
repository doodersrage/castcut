/**
 * #642: a Gallery change the browser's table refused is not saved until the table has it. The copy
 * written under the old key doesn't count, and nothing may drop the change meanwhile. The stores
 * here refuse on command: nothing fills a real one.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { COMFYUI_GALLERY_KEY } from './comfyui-gallery-storage-meta';

const kv = new Map<string, unknown>();
const table = new Map<string, ComfyGalleryEntry>();
let tableFails = false;
let galleryCopies = 0;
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
          if (key === COMFYUI_GALLERY_KEY) galleryCopies += 1;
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
let idle: (() => void) | null = null;
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 },
    requestIdleCallback: (run: () => void) => (idle = run),
    setTimeout,
    clearTimeout,
  }),
});

const picture = (id: string, queuedAt: number, over: Partial<ComfyGalleryEntry> = {}) =>
  ({ id, promptId: id, prompt: id, status: 'completed', queuedAt, ...over }) as ComfyGalleryEntry;
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('a Gallery change the browser refused', async () => {
  const storage = await import('../storage/browser-storage');
  const gallery = await import('./db-store');
  const tray = await import('../app/system-tray-messages');
  const { startSaveFailedNotice } = await import('../app/save-failed-notice');
  await storage.initBrowserStorage();
  table.set('old', picture('old', 2));
  table.set('older', picture('older', 1));
  await gallery.hydrateGalleryStore();
  const notices = () => tray.getSystemTrayMessages();
  const change = async (entries: ComfyGalleryEntry[]) => {
    gallery.setGalleryCache(entries);
    await gallery.persistGalleryCache();
    await storage.flushBrowserStorageNow();
  };
  const saveSomethingElse = async (value: number) => {
    storage.writeBrowserValue('something-else', value);
    await storage.flushBrowserStorageNow();
  };
  const press = async (label: string) => {
    notices()[0]!.buttons!.find(button => button.label === label)!.onClick();
    await settle();
  };
  const shown = () => gallery.getGalleryCache().map(entry => entry.id);

  let stop = () => {};
  beforeEach(async () => {
    tableFails = false;
    await change([picture('old', 2), picture('older', 1)]);
    stop = startSaveFailedNotice();
    galleryCopies = 0;
    assert.equal(notices().length, 0);
  });
  afterEach(() => {
    stop();
    tray.clearSystemTrayMessages();
  });

  it('keeps the notice through other saves, until Retry puts it in the Gallery', async () => {
    tableFails = true;
    await change([picture('new', 3), ...gallery.getGalleryCache()]);
    assert.equal(notices().length, 1);
    await saveSomethingElse(1);
    await saveSomethingElse(2);
    assert.equal(notices().length, 1);
    assert.ok(storage.getBrowserStorageHealth().lastError);
    assert.equal(galleryCopies, 1, 'the old copy isn’t written again with every other save');

    await press('Retry');
    assert.match(notices()[0]!.text, /Still not saved/);
    tableFails = false;
    await press('Retry');
    assert.ok(table.has('new'));
    assert.equal(notices().length, 0);
    assert.equal(storage.getBrowserStorageHealth().lastError, null);
  });

  it('clears by itself once the next Gallery change is saved', async () => {
    tableFails = true;
    await change([picture('new', 3), ...gallery.getGalleryCache()]);
    tableFails = false;
    await change([picture('newer', 4), ...gallery.getGalleryCache()]);
    assert.ok(table.has('new') && table.has('newer'));
    assert.equal(notices().length, 0);
  });

  it('survives another tab’s Gallery message, which still brings in that tab’s changes', async () => {
    tableFails = true;
    await change([picture('new', 3), picture('old', 2, { reviewNote: 'mine' })]);
    table.set('theirs', picture('theirs', 5));
    await gallery.reloadGalleryFromDb();
    assert.deepEqual(shown().sort(), ['new', 'old', 'theirs']);
    assert.equal(gallery.getGalleryEntryById('old')?.reviewNote, 'mine');

    tableFails = false;
    await press('Retry');
    assert.deepEqual([...table.keys()].sort(), ['new', 'old', 'theirs']);
    assert.equal(table.get('old')?.reviewNote, 'mine');
    assert.equal(notices().length, 0);
  });

  it('and past 5,000 files, none is dropped for its place in the list (#697)', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => picture(`p${i}`, 9000 - i));
    await change([...many, picture('last', 1)]);
    tableFails = true;
    await change([...gallery.getGalleryCache(), picture('unsaved', 0)]);
    table.set('theirs', picture('theirs', 5));
    await gallery.reloadGalleryFromDb();
    for (const id of ['last', 'unsaved', 'theirs']) assert.ok(shown().includes(id), id);
    tableFails = false;
    await press('Retry');
    assert.equal(table.size, 5003);
    for (const id of ['last', 'unsaved', 'theirs']) assert.ok(table.has(id), id);
  });

  it('survives the rest of the Gallery loading in the background', async () => {
    tableFails = true;
    await change([picture('new', 3), ...gallery.getGalleryCache()]);
    assert.ok(idle);
    idle();
    await settle();
    assert.ok(shown().includes('new'));
    tableFails = false;
    await press('Retry');
    assert.ok(table.has('new') && table.has('older'));
  });
});
