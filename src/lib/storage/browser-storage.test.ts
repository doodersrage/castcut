import assert from 'node:assert/strict';
import { afterEach, before, describe, it, mock } from 'node:test';

// NOTE: `../app/db` exports `appDb`, a Dexie-style wrapper with a `.kv` table
// (get/put/delete/toArray) plus `.kv.clear()`. We mock it with a tiny
// in-memory implementation so we can control "Dexie available" vs.
// "no Dexie" (SSR / unit-test) states across tests.
type KvRecord = { key: string; value: unknown };

function makeFakeAppDb() {
  const store = new Map<string, unknown>();
  return {
    store,
    kv: {
      async get(key: string): Promise<KvRecord | undefined> {
        return store.has(key) ? { key, value: store.get(key) } : undefined;
      },
      async put(record: KvRecord): Promise<void> {
        store.set(record.key, record.value);
      },
      async delete(key: string): Promise<void> {
        store.delete(key);
      },
      async toArray(): Promise<KvRecord[]> {
        return [...store.entries()].map(([key, value]) => ({ key, value }));
      },
      async clear(): Promise<void> {
        store.clear();
      },
    },
  };
}

let currentAppDb: ReturnType<typeof makeFakeAppDb> | null = null;

mock.module('../app/db', {
  namedExports: {
    get appDb() {
      return currentAppDb;
    },
  },
});

mock.module('../gallery/comfyui-gallery-storage-meta', {
  namedExports: {
    COMFYUI_GALLERY_KEY: 'comfyui-gallery-v1',
  },
});

const mergeSessionLoraIdsByModelMock = mock.fn(
  (
    a: Partial<Record<string, string[]>> | undefined,
    b: Partial<Record<string, string[]>> | undefined
  ) => ({ ...(a ?? {}), ...(b ?? {}) })
);

mock.module('../model/lora-map', {
  namedExports: {
    mergeSessionLoraIdsByModel: mergeSessionLoraIdsByModelMock,
  },
});

mock.module('./durable-sync-keys', {
  namedExports: {
    DURABLE_BROWSER_SYNC_KEYS: new Set(['comfy-prompt-tool-settings-v1']),
  },
});

// Fake localStorage: minimal Storage-like implementation backed by a Map.
function makeFakeLocalStorage() {
  const data = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) as string) : null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    clear(): void {
      data.clear();
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    get length(): number {
      return data.size;
    },
    _data: data,
  };
}

type TimerCall = { id: number; delay: number; fired: boolean; cb: () => void };
let timerCalls: TimerCall[] = [];
let nextTimerId = 1;

function installFakeWindow() {
  const localStorage = makeFakeLocalStorage();
  const listeners: Record<string, Array<() => void>> = {};
  const fakeWindow: Record<string, unknown> = {
    localStorage,
    dispatchEvent(_event: Event) {
      return true;
    },
    addEventListener(type: string, cb: () => void) {
      listeners[type] = listeners[type] ?? [];
      listeners[type].push(cb);
    },
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: fakeWindow,
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      addEventListener() {
        /* not exercised directly in these tests */
      },
      visibilityState: 'visible',
    },
  });
  return { localStorage, listeners };
}

function uninstallFakeWindow() {
  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).document;
}

// Fake setTimeout/clearTimeout: records scheduling without waiting on real
// timers. Tests that need the debounced persist to actually run call
// flushTimers() to synchronously invoke pending callbacks.
let originalSetTimeout: typeof setTimeout;
let originalClearTimeout: typeof clearTimeout;

function installFakeTimers() {
  originalSetTimeout = globalThis.setTimeout;
  originalClearTimeout = globalThis.clearTimeout;
  timerCalls = [];
  nextTimerId = 1;
  (globalThis as unknown as { setTimeout: unknown }).setTimeout = ((
    cb: () => void,
    delay: number
  ) => {
    const id = nextTimerId++;
    timerCalls.push({ id, delay, fired: false, cb });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = ((id: number) => {
    const entry = timerCalls.find(t => t.id === id);
    if (entry) {
      entry.fired = true; // treat cleared as "consumed" so flushTimers skips it
    }
  }) as typeof clearTimeout;
}

function uninstallFakeTimers() {
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
}

async function flushTimers(): Promise<void> {
  // Fire all pending, not-yet-fired timers (in scheduling order), allowing
  // async callbacks (which themselves call `initBrowserStorage().then(...)`)
  // to settle between rounds.
  let progressed = true;
  while (progressed) {
    progressed = false;
    const pending = timerCalls.filter(t => !t.fired);
    for (const entry of pending) {
      entry.fired = true;
      entry.cb();
      progressed = true;
    }
    // Let any queued microtasks/promises from the callbacks resolve.
    await new Promise(resolve => setImmediate(resolve));
  }
}

describe('browser-storage', () => {
  before(() => {
    // node:test module mocks must be registered before the first import of
    // the module under test; importing lazily inside `before` ensures the
    // mock.module() calls above have already run.
  });

  afterEach(() => {
    uninstallFakeWindow();
    uninstallFakeTimers();
    currentAppDb = null;
    mergeSessionLoraIdsByModelMock.mock.resetCalls();
  });

  it('isBrowserStorageReady / getBrowserStorageHealth report SSR-safe defaults with no window', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    // No appDb configured (currentAppDb is null) and no window: ready flips
    // true immediately per resetBrowserStorageCache's `!appDb` shortcut.
    assert.equal(mod.isBrowserStorageReady(), true);
    const health = mod.getBrowserStorageHealth();
    assert.equal(health.ready, true);
    assert.equal(health.lastSavedAt, null);
    assert.equal(health.dirtyCount, 0);
  });

  it('readBrowserValue/readBrowserString return null when there is no window (SSR)', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    assert.equal(mod.readBrowserValue('anything'), null);
    assert.equal(mod.readBrowserString('anything'), null);
  });

  it('writeBrowserValue/removeBrowserKey/flushBrowserStorage are no-ops when there is no window', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    // Should not throw despite no window being present.
    mod.writeBrowserValue('some-key', { a: 1 });
    mod.removeBrowserKey('some-key');
    mod.flushBrowserStorage();
    await mod.flushBrowserStorageNow();
    assert.equal(mod.readBrowserValue('some-key'), null);
  });

  it('writeBrowserValue stores into the cache and mirrors to localStorage for a plain key', async () => {
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    mod.writeBrowserValue('plain-key', { hello: 'world' });
    assert.deepEqual(mod.readBrowserValue('plain-key'), { hello: 'world' });

    // Mirrored to localStorage synchronously (mirrorToLocalStorageIfAllowed
    // runs inside writeBrowserValue itself, not only on persist).
    const raw = (globalThis.window as unknown as { localStorage: Storage }).localStorage.getItem(
      'plain-key'
    );
    assert.equal(raw, JSON.stringify({ hello: 'world' }));
  });

  it('writeBrowserString stores a string value retrievable via readBrowserString', async () => {
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    mod.writeBrowserString('str-key', 'hello');
    assert.equal(mod.readBrowserString('str-key'), 'hello');
  });

  it('readBrowserString stringifies non-string cached values', async () => {
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    mod.writeBrowserValue('num-key', 42);
    assert.equal(mod.readBrowserString('num-key'), '42');
  });

  it('readBrowserValue falls back to a legacy localStorage entry when not cached, and caches it', async () => {
    const { localStorage } = installFakeWindow();
    installFakeTimers();
    localStorage.setItem('legacy-key', JSON.stringify({ legacy: true }));
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    assert.deepEqual(mod.readBrowserValue('legacy-key'), { legacy: true });
  });

  it('readBrowserValue returns null for an IDB-only key when appDb is configured and not in the CRITICAL mirror set', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    // 'comfy-prompt-tool-settings-v1' is in IDB_ONLY_KEYS and not in the
    // critical localStorage mirror set.
    assert.equal(mod.IDB_ONLY_KEYS.has('comfy-prompt-tool-settings-v1'), true);
    assert.equal(mod.readBrowserValue('comfy-prompt-tool-settings-v1'), null);
  });

  it('removeBrowserKey deletes the cached value and the legacy localStorage mirror for a non-IDB-only key', async () => {
    const { localStorage } = installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    mod.writeBrowserValue('to-remove', 'value');
    // NOTE: writeLegacyLocalStorageValue stores string values AS-IS (no
    // JSON.stringify wrapping) -- only non-string values get JSON.stringify'd.
    assert.equal(localStorage.getItem('to-remove'), 'value');

    mod.removeBrowserKey('to-remove');
    assert.equal(mod.readBrowserValue('to-remove'), null);
    assert.equal(localStorage.getItem('to-remove'), null);
  });

  it('withLocalWritesPreserved keeps keys this tab edited since the pull started', async () => {
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    mod.writeBrowserValue('old-key', 'old local');
    const pullStartedAt = Date.now() + 1;
    // Pulled values land under a suppressed push; the edit arrives mid-pull.
    mod.withSuppressedDurableSyncPush(() => mod.writeBrowserValue('pulled-key', 'server'));
    const originalNow = Date.now;
    Date.now = () => pullStartedAt + 10;
    try {
      mod.writeBrowserValue('edited-key', 'local edit');
    } finally {
      Date.now = originalNow;
    }

    const kept = mod.withLocalWritesPreserved(pullStartedAt, () =>
      mod.withSuppressedDurableSyncPush(() => {
        mod.writeBrowserValue('edited-key', 'server');
        mod.writeBrowserValue('old-key', 'server');
        mod.writeBrowserValue('pulled-key', 'server 2');
      })
    );

    assert.equal(kept, 1);
    assert.equal(mod.readBrowserValue('edited-key'), 'local edit');
    assert.equal(mod.readBrowserValue('old-key'), 'server');
    assert.equal(mod.readBrowserValue('pulled-key'), 'server 2');
    // Outside the guard, writes apply as usual.
    mod.writeBrowserValue('edited-key', 'later');
    assert.equal(mod.readBrowserValue('edited-key'), 'later');
  });

  it('withSuppressedDurableSyncPush runs the callback and returns its value', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    const result = mod.withSuppressedDurableSyncPush(() => 5 + 5);
    assert.equal(result, 10);
  });

  it('withSuppressedDurableSyncPush restores the suppression count even if the callback throws', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    assert.throws(() => {
      mod.withSuppressedDurableSyncPush(() => {
        throw new Error('boom');
      });
    }, /boom/);
    // No direct way to observe suppressDurableSyncPush from outside; this
    // test just confirms the finally-block path doesn't itself throw and
    // that subsequent calls still work normally (i.e. the counter wasn't
    // left in a broken state).
    const result = mod.withSuppressedDurableSyncPush(() => 'ok');
    assert.equal(result, 'ok');
  });

  it('flushBrowserStorage with no window is a no-op and does not throw', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    mod.flushBrowserStorage();
  });

  it('flushBrowserStorageNow persists dirty keys through appDb.kv.put when appDb is configured', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('persist-key', { n: 1 });
    await mod.flushBrowserStorageNow();

    const record = await currentAppDb.kv.get('persist-key');
    assert.deepEqual(record?.value, { n: 1 });

    const health = mod.getBrowserStorageHealth();
    assert.equal(typeof health.lastSavedAt, 'number');
    assert.equal(health.dirtyCount, 0);
  });

  it('flushBrowserStorageNow persists to localStorage only when appDb is unavailable', async () => {
    const { localStorage } = installFakeWindow();
    installFakeTimers();
    currentAppDb = null;
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('no-idb-key', 'plain-value');
    await mod.flushBrowserStorageNow();

    // NOTE: string values are written to localStorage as-is, not JSON-encoded.
    assert.equal(localStorage.getItem('no-idb-key'), 'plain-value');
  });

  it('removeBrowserKey followed by flushBrowserStorageNow deletes the record from appDb', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('doomed-key', 'x');
    await mod.flushBrowserStorageNow();
    assert.ok(await currentAppDb.kv.get('doomed-key'));

    mod.removeBrowserKey('doomed-key');
    await mod.flushBrowserStorageNow();
    assert.equal(await currentAppDb.kv.get('doomed-key'), undefined);
  });

  it('schedulePersistDirtyKeys via writeBrowserValue schedules a debounced timer that flushes on fire', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('debounced-key', 'debounced-value');
    // Not yet persisted to appDb -- only scheduled.
    assert.equal(await currentAppDb.kv.get('debounced-key'), undefined);
    assert.ok(timerCalls.some(t => t.delay === 350 && !t.fired));

    await flushTimers();
    const record = await currentAppDb.kv.get('debounced-key');
    assert.equal(record?.value, 'debounced-value');
  });

  it('initBrowserStorage hydrates HOT_KV_KEYS and remaining records from appDb.kv', async () => {
    currentAppDb = makeFakeAppDb();
    currentAppDb.store.set('comfyui-settings-v4', { theme: 'dark' });
    currentAppDb.store.set('some-other-key', 'other-value');
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    await mod.initBrowserStorage();

    assert.deepEqual(mod.readBrowserValue('comfyui-settings-v4'), { theme: 'dark' });
    assert.equal(mod.readBrowserValue('some-other-key'), 'other-value');
    assert.equal(mod.isBrowserStorageReady(), true);
  });

  it('a raw localStorage key is left where it is, and an old IndexedDB copy never overwrites it', async () => {
    // An older version moved the key into IndexedDB with its first value ("v1"); the page has
    // since written "v2" straight to localStorage.
    currentAppDb = makeFakeAppDb();
    currentAppDb.store.set('wardrobe-kit-recent-ids', ['v1']);
    currentAppDb.store.set('castcut-server-run-seq:run-a', 3);
    const { localStorage } = installFakeWindow();
    localStorage.setItem('wardrobe-kit-recent-ids', JSON.stringify(['v2']));
    localStorage.setItem('castcut-server-run-seq:run-a', '9');
    localStorage.setItem('plate-check-v1', '{"a":1}');
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    await mod.initBrowserStorage();
    await flushTimers();

    assert.equal(localStorage.getItem('wardrobe-kit-recent-ids'), JSON.stringify(['v2']));
    assert.equal(localStorage.getItem('castcut-server-run-seq:run-a'), '9');
    // Never moved: still in localStorage, and no IndexedDB copy is made of it.
    assert.equal(localStorage.getItem('plate-check-v1'), '{"a":1}');
    assert.equal(currentAppDb.store.has('plate-check-v1'), false);
    // The old copies are dropped, so a later load can't put them back either.
    assert.equal(currentAppDb.store.has('wardrobe-kit-recent-ids'), false);
    assert.equal(currentAppDb.store.has('castcut-server-run-seq:run-a'), false);
  });

  it('a raw localStorage key an older version moved away is put back from its IndexedDB copy', async () => {
    currentAppDb = makeFakeAppDb();
    currentAppDb.store.set('castcut.poseLibrary.v1', [{ id: 'p1' }]);
    currentAppDb.store.set('comfy-gallery-manage-v1', '1');
    const { localStorage } = installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    await mod.initBrowserStorage();
    await flushTimers();

    assert.equal(localStorage.getItem('castcut.poseLibrary.v1'), JSON.stringify([{ id: 'p1' }]));
    assert.equal(localStorage.getItem('comfy-gallery-manage-v1'), '1');
    assert.equal(currentAppDb.store.has('castcut.poseLibrary.v1'), false);
    assert.equal(currentAppDb.store.has('comfy-gallery-manage-v1'), false);
  });

  it('an ordinary legacy localStorage key is still moved into IndexedDB', async () => {
    currentAppDb = makeFakeAppDb();
    const { localStorage } = installFakeWindow();
    localStorage.setItem('some-legacy-key', JSON.stringify({ a: 1 }));
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    await mod.initBrowserStorage();
    await flushTimers();

    assert.deepEqual(currentAppDb.store.get('some-legacy-key'), { a: 1 });
    assert.deepEqual(mod.readBrowserValue('some-legacy-key'), { a: 1 });
  });

  it('initBrowserStorage is idempotent: a second call while ready resolves immediately without re-reading appDb', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();

    await mod.initBrowserStorage();
    assert.equal(mod.isBrowserStorageReady(), true);

    // Mutate the backing store directly (bypassing the module) -- if a
    // second initBrowserStorage() call re-hydrated, this would appear;
    // since ready===true it should short-circuit and not pick it up.
    currentAppDb.store.set('added-after-ready', 'sneaky');
    await mod.initBrowserStorage();
    assert.equal(mod.readBrowserValue('added-after-ready'), null);
  });

  it('whenBrowserStorageReady resolves immediately with no window', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.whenBrowserStorageReady();
    // No throw = success; nothing else externally observable here.
  });

  it('whenBrowserStorageReady triggers initBrowserStorage when not yet ready', async () => {
    currentAppDb = makeFakeAppDb();
    currentAppDb.store.set('comfy-onboarding-v2', 'seen');
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    // With appDb configured, resetBrowserStorageCache leaves ready=false.
    assert.equal(mod.isBrowserStorageReady(), false);

    await mod.whenBrowserStorageReady();
    assert.equal(mod.isBrowserStorageReady(), true);
    assert.equal(mod.readBrowserValue('comfy-onboarding-v2'), 'seen');
  });

  it('clearBrowserKvStore clears the in-memory cache and calls appDb.kv.clear when available', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('clear-me', 'x');
    await mod.flushBrowserStorageNow();
    assert.ok(await currentAppDb.kv.get('clear-me'));

    await mod.clearBrowserKvStore();
    // The appDb backing store and in-memory cache are cleared...
    assert.equal(await currentAppDb.kv.get('clear-me'), undefined);
    // NOTE: clearBrowserKvStore does NOT remove the legacy localStorage
    // mirror it left behind during the earlier flush. Since 'clear-me' is a
    // plain (non-IDB-only) key, readBrowserValue's fallback-to-localStorage
    // path recovers and re-caches it -- this is real, if surprising,
    // behavior of the source, not a test bug.
    assert.equal(mod.readBrowserValue('clear-me'), 'x');
  });

  it('clearBrowserKvStore with no window still clears the in-memory cache without throwing', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.clearBrowserKvStore();
  });

  it('reloadBrowserStorageKeys with no window or empty key list is a no-op', async () => {
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.reloadBrowserStorageKeys([]);
    installFakeWindow();
    await mod.reloadBrowserStorageKeys([]);
  });

  it('reloadBrowserStorageKeys skips keys that are currently dirty (unflushed local writes win)', async () => {
    currentAppDb = makeFakeAppDb();
    currentAppDb.store.set('shared-key', 'remote-value');
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('shared-key', 'local-dirty-value');
    await mod.reloadBrowserStorageKeys(['shared-key']);

    // Still the locally-written dirty value -- the reload should have
    // skipped it because it's dirty.
    assert.equal(mod.readBrowserValue('shared-key'), 'local-dirty-value');
  });

  for (const readsFail of [false, true]) {
    it(`another tab’s message keeps a change IndexedDB refused${readsFail ? ', and the stored row when reads fail too' : ''} (#642)`, async () => {
      const db = makeFakeAppDb();
      currentAppDb = db;
      db.store.set('comfy-prompt-tool-settings-v1', { shared: { place: 'old' } });
      installFakeWindow();
      installFakeTimers();
      const mod = await import('./browser-storage');
      mod.resetBrowserStorageCache();
      await mod.initBrowserStorage();
      const { get, put } = db.kv;
      const refuse = async () => {
        throw new Error('quota exceeded');
      };
      db.kv.put = refuse;
      if (readsFail) db.kv.get = refuse;
      const mine = { shared: { place: 'mine' } };
      mod.writeBrowserValue('comfy-prompt-tool-settings-v1', mine);
      await mod.flushBrowserStorageNow();

      await mod.reloadBrowserStorageKeys(['comfy-prompt-tool-settings-v1']);
      assert.deepEqual(mod.readBrowserValue('comfy-prompt-tool-settings-v1'), mine);
      Object.assign(db.kv, { get, put });
      await mod.flushBrowserStorageNow();
      assert.deepEqual(db.store.get('comfy-prompt-tool-settings-v1'), mine);
      assert.equal(mod.getBrowserStorageHealth().lastError, null);
    });
  }

  it('another tab’s message keeps a change that is being written, should the write be refused', async () => {
    const db = makeFakeAppDb();
    currentAppDb = db;
    db.store.set('shared-key', 'old');
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();
    let refuse = (_error: Error) => {};
    const { put } = db.kv;
    db.kv.put = () => new Promise((_resolve, reject) => (refuse = reject));
    mod.writeBrowserValue('shared-key', 'mine');
    const flushed = mod.flushBrowserStorageNow();
    await new Promise(resolve => setImmediate(resolve));
    await mod.reloadBrowserStorageKeys(['shared-key']);
    refuse(new Error('quota exceeded'));
    await flushed;
    db.kv.put = put;
    await mod.flushBrowserStorageNow();
    assert.equal(db.store.get('shared-key'), 'mine');
  });

  it('reloadBrowserStorageKeys reloads a clean (non-dirty) key from appDb', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('reload-key', 'first-value');
    await mod.flushBrowserStorageNow();
    assert.equal(mod.readBrowserValue('reload-key'), 'first-value');

    // Simulate another tab updating the record directly in appDb.
    await currentAppDb.kv.put({ key: 'reload-key', value: 'second-value-from-other-tab' });

    await mod.reloadBrowserStorageKeys(['reload-key']);
    assert.equal(mod.readBrowserValue('reload-key'), 'second-value-from-other-tab');
  });

  it('getBrowserStorageHealth reflects a write error recorded during persist (lastError set, health event dispatched)', async () => {
    currentAppDb = {
      kv: {
        async get() {
          return undefined;
        },
        async put() {
          throw new Error('quota exceeded');
        },
        async delete() {
          /* noop */
        },
        async toArray() {
          return [];
        },
        async clear() {
          /* noop */
        },
      },
      // no `store` field needed for this test
    } as unknown as ReturnType<typeof makeFakeAppDb>;
    const { listeners } = installFakeWindow();
    installFakeTimers();
    let dispatchedCount = 0;
    (globalThis.window as unknown as { dispatchEvent: () => void }).dispatchEvent = () => {
      dispatchedCount += 1;
      return true;
    };
    void listeners; // not directly asserted on; dispatchEvent override covers the health signal
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('failing-key', 'value');
    await mod.flushBrowserStorageNow();

    const health = mod.getBrowserStorageHealth();
    assert.equal(health.lastError, 'quota exceeded');
    assert.ok(dispatchedCount > 0);
  });

  it('pickNewerStorageValue precedence via reloadBrowserStorageKeys: newer updatedAt wins over an older cached entry', async () => {
    currentAppDb = makeFakeAppDb();
    installFakeWindow();
    installFakeTimers();
    const mod = await import('./browser-storage');
    mod.resetBrowserStorageCache();
    await mod.initBrowserStorage();

    mod.writeBrowserValue('timed-key', { updatedAt: 100, v: 'old' });
    await mod.flushBrowserStorageNow();

    await currentAppDb.kv.put({ key: 'timed-key', value: { updatedAt: 200, v: 'new' } });
    await mod.reloadBrowserStorageKeys(['timed-key']);

    assert.deepEqual(mod.readBrowserValue('timed-key'), { updatedAt: 200, v: 'new' });
  });

  describe('the unsaved-writes journal', () => {
    // A page whose pending writes were journaled as it hid, and the journal as it was then.
    async function pageThatHides(change: (mod: typeof import('./browser-storage')) => void) {
      currentAppDb = makeFakeAppDb();
      currentAppDb.store.set('comfyui-settings-v4', { updatedAt: 1, theme: 'dark' });
      const page = installFakeWindow();
      installFakeTimers();
      const mod = await import('./browser-storage');
      mod.resetBrowserStorageCache();
      await mod.initBrowserStorage();
      change(mod);
      for (const listener of page.listeners.pagehide ?? []) listener();
      const journal = [...page.localStorage._data.entries()].filter(([key]) =>
        key.startsWith(mod.UNSAVED_JOURNAL_PREFIX)
      );
      return { mod, page, journal };
    }

    // The next load: IndexedDB as `stored`, localStorage holding the journal.
    async function nextLoad(
      mod: typeof import('./browser-storage'),
      journal: Array<[string, string]>,
      stored: unknown
    ) {
      currentAppDb = makeFakeAppDb();
      if (stored !== undefined) currentAppDb.store.set('comfyui-settings-v4', stored);
      const page = installFakeWindow();
      for (const [key, value] of journal) page.localStorage.setItem(key, value);
      mod.resetBrowserStorageCache();
      await mod.initBrowserStorage();
      return page;
    }

    it('journals a write still pending as the page hides, and drops the journal once it lands', async () => {
      const { mod, page, journal } = await pageThatHides(mod =>
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: 2, theme: 'light' })
      );
      assert.equal(journal.length, 1);
      assert.deepEqual(JSON.parse(journal[0]![1]).writes, [
        { key: 'comfyui-settings-v4', value: { updatedAt: 2, theme: 'light' } },
      ]);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(currentAppDb!.store.get('comfyui-settings-v4'), { updatedAt: 2, theme: 'light' });
      assert.equal(
        [...page.localStorage._data.keys()].some(key => key.startsWith(mod.UNSAVED_JOURNAL_PREFIX)),
        false
      );
    });

    it('a write IndexedDB refused stays journaled until one lands', async () => {
      const { mod, page, journal } = await pageThatHides(mod => {
        const put = currentAppDb!.kv.put;
        currentAppDb!.kv.put = async () => {
          currentAppDb!.kv.put = put;
          throw new Error('quota exceeded');
        };
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: 2, theme: 'light' });
      });
      assert.equal(journal.length, 1);
      await new Promise(resolve => setImmediate(resolve));
      // The flush failed: the journal stays, and the next hide writes it again.
      const journaled = () =>
        [...page.localStorage._data.keys()].filter(key => key.startsWith(mod.UNSAVED_JOURNAL_PREFIX));
      assert.equal(journaled().length, 1);
      page.localStorage._data.clear();
      for (const listener of page.listeners.pagehide ?? []) listener();
      assert.equal(journaled().length, 1);
      // A write that lands clears it.
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(currentAppDb!.store.get('comfyui-settings-v4'), { updatedAt: 2, theme: 'light' });
      assert.equal(journaled().length, 0);
    });

    // Two saves of one key, the second sent before the first has landed (the Short's Scenes, then
    // its link, 3 ms apart). Each put waits to be settled, in the order they were sent.
    async function twoSavesOfOneKey() {
      currentAppDb = makeFakeAppDb();
      const db = currentAppDb;
      const puts: Array<{ land: () => void; fail: () => void }> = [];
      db.kv.put = record =>
        new Promise<void>((resolve, reject) => {
          puts.push({
            land: () => {
              db.store.set(record.key, record.value);
              resolve();
            },
            fail: () => reject(new Error('quota exceeded')),
          });
        });
      const page = installFakeWindow();
      installFakeTimers();
      const mod = await import('./browser-storage');
      mod.resetBrowserStorageCache();
      await mod.initBrowserStorage();
      const settle = () => new Promise(resolve => setImmediate(resolve));
      for (const theme of ['first', 'second']) {
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: puts.length + 2, theme });
        void mod.flushBrowserStorageNow();
        await settle();
      }
      assert.equal(puts.length, 2);
      const hide = () => {
        for (const listener of page.listeners.pagehide ?? []) listener();
      };
      const journaled = () =>
        [...page.localStorage._data.entries()]
          .filter(([key]) => key.startsWith(mod.UNSAVED_JOURNAL_PREFIX))
          .flatMap(([, value]) => JSON.parse(value).writes);
      return { puts, settle, hide, journaled };
    }
    const SECOND = [{ key: 'comfyui-settings-v4', value: { updatedAt: 3, theme: 'second' } }];

    it('an earlier save of the key landing leaves the later one to journal', async () => {
      const { puts, settle, hide, journaled } = await twoSavesOfOneKey();
      puts[0]!.land();
      await settle();
      hide();
      assert.deepEqual(journaled(), SECOND);
      puts[1]!.land();
      await settle();
      assert.deepEqual(journaled(), []);
    });

    it('an earlier save of the key landing keeps the journal of the later one', async () => {
      const { puts, settle, hide, journaled } = await twoSavesOfOneKey();
      hide();
      assert.deepEqual(journaled(), SECOND);
      puts[0]!.land();
      await settle();
      assert.deepEqual(journaled(), SECOND);
      puts[1]!.land();
      await settle();
      assert.deepEqual(journaled(), []);
    });

    it('an earlier save of the key failing says nothing of the later one', async () => {
      const { puts, settle, hide, journaled } = await twoSavesOfOneKey();
      puts[0]!.fail();
      await settle();
      hide();
      assert.deepEqual(journaled(), SECOND);
      puts[1]!.land();
      await settle();
      assert.deepEqual(journaled(), []);
      hide();
      assert.deepEqual(journaled(), [], 'nothing left to journal');
    });

    it('the later save failing keeps it journaled', async () => {
      const { puts, settle, hide, journaled } = await twoSavesOfOneKey();
      hide();
      puts[0]!.land();
      await settle();
      puts[1]!.fail();
      await settle();
      assert.deepEqual(journaled(), SECOND);
    });

    it('nothing pending, nothing journaled', async () => {
      const { journal } = await pageThatHides(() => {});
      assert.equal(journal.length, 0);
    });

    it('the next load replays a write the page lost, into IndexedDB, and removes the journal', async () => {
      const { mod, journal } = await pageThatHides(mod =>
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: 2, theme: 'light' })
      );
      await new Promise(resolve => setImmediate(resolve));
      // The page went before IndexedDB had it.
      const page = await nextLoad(mod, journal, { updatedAt: 1, theme: 'dark' });
      assert.deepEqual(mod.readBrowserValue('comfyui-settings-v4'), { updatedAt: 2, theme: 'light' });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(currentAppDb!.store.get('comfyui-settings-v4'), { updatedAt: 2, theme: 'light' });
      assert.equal(page.localStorage._data.size, 0);
    });

    it('replays a removal too', async () => {
      const { mod, journal } = await pageThatHides(mod => mod.removeBrowserKey('comfyui-settings-v4'));
      await new Promise(resolve => setImmediate(resolve));
      await nextLoad(mod, journal, { updatedAt: 1, theme: 'dark' });
      assert.equal(mod.readBrowserValue('comfyui-settings-v4'), null);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(currentAppDb!.store.has('comfyui-settings-v4'), false);
    });

    it('a value another tab saved later wins over the journal', async () => {
      const { mod, journal } = await pageThatHides(mod =>
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: 2, theme: 'light' })
      );
      await new Promise(resolve => setImmediate(resolve));
      const later = { updatedAt: Date.now() + 60_000, theme: 'sepia' };
      const page = await nextLoad(mod, journal, later);
      assert.deepEqual(mod.readBrowserValue('comfyui-settings-v4'), later);
      assert.equal(page.localStorage._data.size, 0);
    });

    it('so does one saved after the edit but before the page hid', async () => {
      const { mod, journal } = await pageThatHides(mod =>
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: 2, theme: 'light' })
      );
      await new Promise(resolve => setImmediate(resolve));
      await nextLoad(mod, journal, { updatedAt: 3, theme: 'sepia' });
      assert.deepEqual(mod.readBrowserValue('comfyui-settings-v4'), { updatedAt: 3, theme: 'sepia' });
    });

    it('a journal is not migrated into IndexedDB as a key of its own', async () => {
      const { mod, journal } = await pageThatHides(mod =>
        mod.writeBrowserValue('comfyui-settings-v4', { updatedAt: 2, theme: 'light' })
      );
      await new Promise(resolve => setImmediate(resolve));
      await nextLoad(mod, journal, undefined);
      assert.equal(
        [...currentAppDb!.store.keys()].some(key => key.startsWith(mod.UNSAVED_JOURNAL_PREFIX)),
        false
      );
    });

    describe('tool settings: only what changed (#693)', () => {
      const TOOLS = 'comfy-prompt-tool-settings-tools-v1';
      const MAIN = 'comfy-prompt-tool-settings-v1';
      type Tools = Record<string, unknown>;
      /** The settings one save writes: the tools, and the main row with the active Cast. */
      type Saved = { at: number; cast: string; tools: Tools; model?: string };
      type Copy = Array<[string, string]>;
      const pad = (chars: number) => 'x'.repeat(chars);
      const settle = () => new Promise(resolve => setImmediate(resolve));
      const rowsOf = ({ at, cast, tools, model = 'm' }: Saved) => ({
        [MAIN]: { shared: { activeCharacterId: cast, model }, tools: {}, updatedAt: at },
        [TOOLS]: { tools, updatedAt: at },
      });
      const put = (db: ReturnType<typeof makeFakeAppDb>, saved: Saved) => {
        for (const [key, value] of Object.entries(rowsOf(saved))) db.store.set(key, structuredClone(value));
      };

      // A page open on `stored` that saves each of `saves` and closes before IndexedDB has the last.
      // `sent`: the earlier ones were on their way to IndexedDB, and the page never heard of them.
      async function closes(stored: Saved, saves: Saved[], full = false) {
        currentAppDb = makeFakeAppDb();
        const db = currentAppDb;
        put(db, stored);
        const page = installFakeWindow();
        installFakeTimers();
        const mod = await import('./browser-storage');
        mod.resetBrowserStorageCache();
        await mod.initBrowserStorage();
        if (full) {
          const setItem = page.localStorage.setItem;
          page.localStorage.setItem = (key: string, value: string) => {
            if (value.length > 1000) throw new Error('quota exceeded');
            setItem.call(page.localStorage, key, value);
          };
        }
        db.kv.put = () => new Promise<void>(() => {});
        for (const [index, save] of saves.entries()) {
          if (index) void mod.flushBrowserStorageNow();
          await settle();
          for (const [key, value] of Object.entries(rowsOf(save))) mod.writeBrowserValue(key, value);
        }
        for (const listener of page.listeners.pagehide ?? []) listener();
        const copy: Copy = [...page.localStorage._data.entries()].filter(([key]) =>
          key.startsWith(mod.UNSAVED_JOURNAL_PREFIX)
        );
        return { mod, copy };
      }

      async function opens(mod: typeof import('./browser-storage'), copies: Copy[], stored?: Saved) {
        currentAppDb = makeFakeAppDb();
        const db = currentAppDb;
        if (stored) put(db, stored);
        const page = installFakeWindow();
        copies.forEach((copy, index) => {
          for (const [, value] of copy)
            page.localStorage.setItem(
              `${mod.UNSAVED_JOURNAL_PREFIX}${index}`,
              JSON.stringify({ ...JSON.parse(value), at: index + 1 })
            );
        });
        mod.resetBrowserStorageCache();
        await mod.initBrowserStorage();
        const lost = mod.takeLostEdits();
        await settle();
        const left: Copy = [...page.localStorage._data.entries()].filter(([key]) =>
          key.startsWith(mod.UNSAVED_JOURNAL_PREFIX)
        );
        return { rows: Object.fromEntries(db.store), lost, left };
      }

      const scenes = (count: number, chars: number) =>
        Array.from({ length: count }, (_, index) => ({ id: `s${index}`, notes: pad(chars) }));
      const big = (): Saved => ({
        at: 1,
        cast: 'ada',
        tools: { scene: { scenes: scenes(1000, 3000) }, day: { notes: 'before' }, cut: { fps: 1 } },
      });
      const having = (saved: Saved, at: number, tools: Tools, more: Partial<Saved> = {}): Saved => ({
        ...saved,
        ...more,
        at,
        tools: { ...saved.tools, ...tools },
      });
      const newerSaved = (...tools: string[]) => tools.map(tool => ({ tool, why: 'newer saved' }));
      const tooLarge = (...tools: string[]) => tools.map(tool => ({ tool, why: 'too large' }));

      it('an edit just before closing is kept, with settings far over the limit', async () => {
        const stored = big();
        const list = scenes(1000, 3000);
        list[500] = { id: 's500', notes: 'edited' };
        const now = having(stored, 2, { scene: { scenes: list }, day: { notes: 'after' } }, { cast: 'bea' });
        const { mod, copy } = await closes(stored, [now]);
        assert.ok(copy[0]![1].length < 20_000);
        const next = await opens(mod, [copy], stored);
        assert.deepEqual(next, { rows: rowsOf(now), lost: [], left: [] });
        // It reached IndexedDB after all, in part or whole.
        assert.deepEqual(await opens(mod, [copy], now), next);
      });

      it('an earlier save of the page landed, or not: the last one is what comes back', async () => {
        const stored = big();
        const between = having(stored, 2, { day: { notes: 'between' }, cut: { fps: 2 } }, { cast: 'bea' });
        const now = having(stored, 3, { audio: { on: true } });
        const { mod, copy } = await closes(stored, [between, now]);
        for (const landed of [stored, between, now])
          assert.deepEqual(await opens(mod, [copy], landed), { rows: rowsOf(now), lost: [], left: [] });
      });

      it('a clock set back doesn’t drop an edit of the row it was made on', async () => {
        const stored = { ...big(), at: 100 };
        const now = having(stored, 50, { day: { notes: 'after' } }, { cast: 'bea' });
        const { mod, copy } = await closes(stored, [now]);
        const next = await opens(mod, [copy], stored);
        // Stamped later than the row it replaces, or a sync would put the old one back.
        assert.deepEqual(next, { rows: rowsOf({ ...now, at: 101 }), lost: [], left: [] });
      });

      it('two tabs on one Cast, edits of different tools: both kept, whichever closed first', async () => {
        const stored = big();
        const day = await closes(stored, [having(stored, 2, { day: { notes: 'one' } })]);
        const last = having(stored, 3, { cut: { fps: 2 } }, { model: 'other' });
        const cut = await closes(stored, [last]);
        for (const copies of [
          [day.copy, cut.copy],
          [cut.copy, day.copy],
        ])
          assert.deepEqual(await opens(day.mod, copies, stored), {
            rows: rowsOf(having(last, 3, { day: { notes: 'one' } })),
            lost: [],
            left: [],
          });
      });

      it('two tabs that changed one tool, or other settings both: the newer alone, the other said', async () => {
        const stored = big();
        const { mod, copy: older } = await closes(stored, [
          having(stored, 2, { day: { notes: 'one' }, cut: { fps: 2 } }),
        ]);
        const now = having(stored, 3, { day: { board: 'two' } });
        const { copy: newer } = await closes(stored, [now]);
        for (const copies of [
          [older, newer],
          [newer, older],
        ])
          assert.deepEqual(await opens(mod, copies, stored), {
            rows: rowsOf(now),
            lost: newerSaved('day', 'cut'),
            left: [],
          });
        const { copy: one } = await closes(stored, [having(stored, 2, {}, { model: 'one' })]);
        const two = having(stored, 3, {}, { model: 'two' });
        const { copy: other } = await closes(stored, [two]);
        const next = await opens(mod, [one, other], stored);
        assert.deepEqual((next.rows[MAIN] as { shared: object }).shared, { activeCharacterId: 'ada', model: 'two' });
        assert.deepEqual(next.lost, [{ why: 'newer saved' }]);
      });

      it('two tabs on different Casts: never one Cast’s board under the other', async () => {
        const board = (who: string, words: string, away: Tools) => ({
          day: {
            slots: [{ id: 'morning', sceneHints: words }],
            stills: [`still ${who}`],
            stillsCharacterId: who,
            parkedDays: away,
          },
        });
        const plan = (who: string) => ({ slots: [{ id: 'morning', sceneHints: who }], at: 1 });
        const stored: Saved = { at: 1, cast: 'ada', tools: board('ada', 'ada', { bea: plan('bea') }) };
        const opened = having(stored, 2, board('bea', 'bea', { ada: plan('ada') }), { cast: 'bea' });
        const edited = having(stored, 3, board('ada', 'ada edited', { bea: plan('bea') }));
        const tab = { ...(await closes(stored, [opened])) };
        const { copy: edit } = await closes(stored, [edited]);
        const whole = (saved: Saved) => ({ rows: rowsOf(saved), lost: newerSaved('day'), left: [] });
        for (const copies of [
          [tab.copy, edit],
          [edit, tab.copy],
        ])
          assert.deepEqual(await opens(tab.mod, copies, stored), whole(edited));
        // The Cast opened after the edit.
        const later = { ...opened, at: 4 };
        const { copy: open } = await closes(stored, [later]);
        for (const copies of [
          [open, edit],
          [edit, open],
        ])
          assert.deepEqual(await opens(tab.mod, copies, stored), whole(later));
        // One of the two landed before the browser closed.
        assert.deepEqual(await opens(tab.mod, [edit], opened), whole(opened));
        assert.deepEqual(await opens(tab.mod, [tab.copy], edited), whole(edited));
      });

      it('two tabs that each delete a Scene: the one left out is said, and none comes back', async () => {
        const { mergeSettingsCache } = await import('./merge');
        const scene = (ids: string[], removedSceneAt?: Record<string, number>) => ({
          scene: { scenes: ids.map(id => ({ id, updatedAt: 1 })), ...(removedSceneAt ? { removedSceneAt } : {}) },
        });
        const stored: Saved = { at: 1, cast: 'ada', tools: scene(['a', 'b', 'c']) };
        const { mod, copy: one } = await closes(stored, [having(stored, 2, scene(['b', 'c'], { a: 2 }))]);
        const { copy: two } = await closes(stored, [having(stored, 3, scene(['a', 'c'], { b: 3 }))]);
        const next = await opens(mod, [one, two], stored);
        assert.deepEqual(next.lost, newerSaved('scene'));
        const page = (next.rows[TOOLS] as { tools: object; updatedAt: number });
        const idsOf = (from: object) =>
          (from as { scene: { scenes: Array<{ id: string }> } }).scene.scenes.map(({ id }) => id).sort();
        assert.deepEqual(idsOf(page.tools), ['a', 'c']);
        const merged = mergeSettingsCache<{ updatedAt?: number; tools?: object }>(page, {
          tools: stored.tools,
          updatedAt: 1,
        });
        assert.deepEqual(idsOf(merged.tools!), ['a', 'c']);
      });

      it('Short and its Scenes are kept or left out together, with the Cast they were for', async () => {
        const slim = { shortLink: { castId: 'ada', scriptId: 's' }, slots: [{ id: 'morning' }] };
        const stored = having(big(), 1, { day: { slots: [{ id: 'morning', sceneHints: 'words' }] } });
        for (const large of [
          { day: slim, scene: { scenes: scenes(1000, 3001) } },
          { day: { notes: pad(1_600_000) }, scene: { scenes: [] } },
        ]) {
          const { mod, copy } = await closes(stored, [
            having(stored, 2, { ...large, cut: { fps: 2 } }, { cast: 'bea' }),
          ]);
          const next = await opens(mod, [copy], stored);
          assert.deepEqual(next.rows, {
            // The Cast stays the board's; the row's time moves with the tools.
            [MAIN]: rowsOf({ ...stored, at: 2 })[MAIN],
            [TOOLS]: { tools: { ...stored.tools, cut: { fps: 2 } }, updatedAt: 2 },
          });
          assert.deepEqual(
            next.lost.sort((a, b) => (a.tool! < b.tool! ? -1 : 1)),
            tooLarge('day', 'scene')
          );
        }
      });

      it('a copy from before this version still replays, whole', async () => {
        const mod = await import('./browser-storage');
        const now = rowsOf({ at: 2, cast: 'bea', tools: { day: { notes: 'after' } } });
        const old = { at: 2, writes: Object.entries(now).map(([key, value]) => ({ key, value })) };
        const next = await opens(mod, [[['', JSON.stringify(old)]]], big());
        assert.deepEqual(next, { rows: now, lost: [], left: [] });
      });

      it('a tool too large to copy is said; the others are kept', async () => {
        const stored = big();
        const now = having(stored, 2, { day: { notes: 'after' }, cut: { notes: pad(1_600_000) } });
        const { mod, copy } = await closes(stored, [now]);
        const next = await opens(mod, [copy], stored);
        assert.deepEqual(next.rows, rowsOf(having(stored, 2, { day: { notes: 'after' } })));
        assert.deepEqual(next.lost, tooLarge('cut'));
        assert.deepEqual((await opens(mod, [copy], now)).lost, []);
      });

      it('no room in localStorage for the copy: a note of it still says so', async () => {
        const stored = big();
        const { mod, copy } = await closes(stored, [having(stored, 2, { day: { notes: pad(5000) } })], true);
        const next = await opens(mod, [copy], stored);
        assert.deepEqual(next.rows, rowsOf(stored));
        assert.deepEqual(next.lost, tooLarge('day'));
      });

      it('another tab saved since: nothing goes in, said only when it isn’t in that row', async () => {
        const stored = big();
        const edit = { day: { notes: 'after' } };
        const { mod, copy } = await closes(stored, [having(stored, 5, edit, { cast: 'bea' })]);
        // Saved after the edit, and before it.
        for (const at of [9, 3]) {
          const other = having(stored, at, { day: { notes: 'other tab' } });
          assert.deepEqual(await opens(mod, [copy], other), {
            rows: rowsOf(other),
            lost: newerSaved('day'),
            left: [],
          });
          const holds = having(stored, at, edit, { cast: 'bea' });
          assert.deepEqual(await opens(mod, [copy], holds), { rows: rowsOf(holds), lost: [], left: [] });
        }
      });

      // Another tab saved, this page reads the settings again, is edited and closes. `meanwhile`: the
      // edit is made while they are read, so on the older copy.
      async function closesAfterReload(stored: Saved, other: Saved, now: Saved, meanwhile: boolean) {
        currentAppDb = makeFakeAppDb();
        const db = currentAppDb;
        put(db, stored);
        const page = installFakeWindow();
        installFakeTimers();
        const mod = await import('./browser-storage');
        mod.resetBrowserStorageCache();
        await mod.initBrowserStorage();
        put(db, other);
        const get = db.kv.get;
        let letGo = () => {};
        const held = new Promise<void>(resolve => (letGo = resolve));
        db.kv.get = async (key: string) => (await held, get(key));
        const edit = () => {
          for (const [key, value] of Object.entries(rowsOf(now))) mod.writeBrowserValue(key, value);
        };
        const read = mod.reloadBrowserStorageKeys([MAIN, TOOLS]);
        if (meanwhile) edit();
        letGo();
        await read;
        db.kv.put = () => new Promise<void>(() => {});
        if (!meanwhile) edit();
        for (const listener of page.listeners.pagehide ?? []) listener();
        const copy: Copy = [...page.localStorage._data.entries()].filter(([key]) =>
          key.startsWith(mod.UNSAVED_JOURNAL_PREFIX)
        );
        return opens(mod, [copy], other);
      }

      it('settings another tab saved are taken in: an edit after that is a change of those', async () => {
        const stored = big();
        const other = having(stored, 2, { cut: { fps: 2 } });
        const now = having(other, 3, { day: { notes: 'after' } });
        assert.deepEqual(await closesAfterReload(stored, other, now, false), {
          rows: rowsOf(now),
          lost: [],
          left: [],
        });
      });

      it('edited while they are read: a change of the older copy, and the other tab’s stay', async () => {
        const stored = big();
        const other = having(stored, 2, { cut: { fps: 2 } });
        const now = having(stored, 3, { day: { notes: 'after' } });
        const next = await closesAfterReload(stored, other, now, true);
        assert.deepEqual((next.rows[TOOLS] as { tools: Tools }).tools.cut, { fps: 2 });
        assert.deepEqual(next, { rows: rowsOf(other), lost: newerSaved('day'), left: [] });
      });

      it('no stored row to put it in: nothing is written, and the copy waits', async () => {
        const stored = big();
        const now = having(stored, 2, { day: { notes: 'after' } }, { cast: 'bea' });
        const { mod, copy } = await closes(stored, [now]);
        const none = await opens(mod, [copy]);
        assert.deepEqual([none.rows, none.left.length], [{}, 1]);
        assert.deepEqual((await opens(mod, [none.left], stored)).rows, rowsOf(now));
      });
    });
  });
});
