/** #723: "Reload" in the other tab notice saves first, and stays when it can't. */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { holdPage } from '../app/page-hold';

const kv = new Map<string, unknown>();
let refuse = false;
let stuck = false;
let galleryRefused = false;
let slow = 0;
/** As IndexedDB: a request is answered after the writes asked for before it. */
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => T, ms = 0): Promise<T> => {
  const turn = queue.then(async () => {
    if (ms) await new Promise(resolve => setTimeout(resolve, ms));
    return work();
  });
  queue = turn.catch(() => undefined);
  return turn;
};
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: (key: string) =>
          inTurn(() => (kv.has(key) ? { key, value: kv.get(key) } : undefined)),
        put: ({ key, value }: { key: string; value: unknown }) =>
          stuck
            ? new Promise(() => undefined)
            : inTurn(() => {
                if (refuse) throw new Error('quota exceeded');
                kv.set(key, structuredClone(value));
              }, slow),
        delete: (key: string) => inTurn(() => void kv.delete(key)),
        toArray: () => inTurn(() => [...kv].map(([key, value]) => ({ key, value }))),
      },
    },
  },
});
mock.module('./auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage: () => undefined, cancelScheduledAutoPush: () => undefined },
});
let gallerySaves = 0;
mock.module('../gallery/db-store', {
  namedExports: {
    hydrateGalleryStore: async () => undefined,
    persistGalleryCache: async () => {
      gallerySaves += 1;
      storage.noteGallerySave(galleryRefused);
    },
  },
});

const local = new Map<string, string>();
const page = Object.assign(new EventTarget(), {
  localStorage: {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
    removeItem: (key: string) => void local.delete(key),
    key: (index: number) => [...local.keys()][index] ?? null,
    get length() {
      return local.size;
    },
  },
  setTimeout,
  clearTimeout,
});
Object.defineProperty(globalThis, 'window', { configurable: true, value: page });

let storage: typeof import('./browser-storage');

const KEY = 'castcut-scene-scripts-v1';
/** Copies of unsaved work the page left as it went. */
const leftBehind = () =>
  [...local.keys()].filter(key => key.startsWith(storage.UNSAVED_JOURNAL_PREFIX));
let reloads = 0;
const reload = () => {
  reloads += 1;
  page.dispatchEvent(new Event('pagehide'));
};

describe('reload once everything is saved (#723)', async () => {
  storage = await import('./browser-storage');
  const { reloadOnceSaved } = await import('./reload-saved');
  beforeEach(async () => {
    [refuse, stuck, galleryRefused, slow, reloads, gallerySaves] = [false, false, false, 0, 0, 0];
    kv.clear();
    local.clear();
    storage.resetBrowserStorageCache();
    storage.noteGallerySave(false);
    await storage.initBrowserStorage();
  });

  it('an edit made just before is stored, and no copy of unsaved work is left', async () => {
    storage.writeBrowserValue(KEY, ['edited']);
    assert.equal(await reloadOnceSaved(reload), 'reloaded');
    assert.deepEqual([kv.get(KEY), reloads, gallerySaves], [['edited'], 1, 1]);
    assert.deepEqual(leftBehind(), []);
  });

  it('waits for a save that is already on its way', async () => {
    slow = 500;
    storage.writeBrowserValue(KEY, ['edited']);
    const underway = storage.flushBrowserStorageNow();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(await reloadOnceSaved(reload), 'reloaded');
    assert.deepEqual(kv.get(KEY), ['edited']);
    assert.deepEqual(leftBehind(), []);
    await underway;
  });

  it('does not reload when the browser refuses the save', async () => {
    refuse = true;
    storage.writeBrowserValue(KEY, ['edited']);
    assert.equal(await reloadOnceSaved(reload), 'unsaved');
    assert.equal(reloads, 0);
    assert.deepEqual(storage.readBrowserValue(KEY), ['edited']);
  });

  it('does not reload while the Gallery’s last change is refused', async () => {
    galleryRefused = true;
    storage.writeBrowserValue('comfyui-gallery-v1', []);
    assert.equal(await reloadOnceSaved(reload), 'unsaved');
    assert.equal(reloads, 0);
  });

  it('does not reload when the browser never answers', async () => {
    stuck = true;
    storage.writeBrowserValue(KEY, ['edited']);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const done = reloadOnceSaved(reload);
      for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
      mock.timers.tick(10_000);
      assert.equal(await done, 'unsaved');
      assert.equal(reloads, 0);
    } finally {
      mock.timers.reset();
    }
  });

  it('does not reload while a run renders in this tab, or one started during the save', async () => {
    let letGo = holdPage();
    assert.equal(await reloadOnceSaved(reload), 'held');
    letGo();
    slow = 30;
    storage.writeBrowserValue(KEY, ['edited']);
    const done = reloadOnceSaved(reload);
    await new Promise(resolve => setTimeout(resolve, 5));
    letGo = holdPage();
    assert.equal(await done, 'held');
    assert.equal(reloads, 0);
    letGo();
    assert.equal(await reloadOnceSaved(reload), 'reloaded');
  });
});
