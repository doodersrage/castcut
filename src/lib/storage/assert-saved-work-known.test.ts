import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { installSyncTestBrowser } from './sync-test-browser';

let kvRows: Array<{ key: string; value: unknown }> = [];
let getBehavior: (key: string) => Promise<unknown> = async () => undefined;
let toArrayBehavior: () => Promise<Array<{ key: string; value: unknown }>> = async () => kvRows;
let putBehavior: ((row: { key: string; value: unknown }) => Promise<void>) | null = null;
let putCalls = 0;
let dbIsOpen = false;

mock.module('../app/db', {
  namedExports: {
    appDb: {
      isOpen: () => dbIsOpen,
      kv: {
        get: (key: string) => getBehavior(key),
        toArray: () => toArrayBehavior(),
        put: async (row: { key: string; value: unknown }) => {
          putCalls += 1;
          if (putBehavior) {
            await putBehavior(row);
            return;
          }
          const idx = kvRows.findIndex(r => r.key === row.key);
          if (idx >= 0) kvRows[idx] = row;
          else kvRows.push(row);
        },
        delete: async (key: string) => {
          kvRows = kvRows.filter(r => r.key !== key);
        },
      },
    },
  },
});

describe('unread saved work guards, retry and error classification (#715, #722)', () => {
  let browser: ReturnType<typeof installSyncTestBrowser>;
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    kvRows = [];
    putCalls = 0;
    putBehavior = null;
    dbIsOpen = false;
    getBehavior = async () => undefined;
    toArrayBehavior = async () => kvRows;
    browser = installSyncTestBrowser();
  });
  afterEach(() => {
    browser.restore();
    mock.timers.reset();
  });

  const settle = async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  };

  it('refuses replace/import while loading and when unread, allows after clean load', async () => {
    const storage = await import('./browser-storage');
    const unread = await import('./unread-work');
    storage.resetBrowserStorageCache();

    assert.throws(() => unread.assertSavedWorkKnown(), /still loading/i);
    assert.doesNotThrow(() => unread.assertRenderCanBeKept());

    await storage.initBrowserStorage();
    assert.doesNotThrow(() => unread.assertSavedWorkKnown());
    assert.doesNotThrow(() => unread.assertRenderCanBeKept());

    storage.resetBrowserStorageCache();
    storage.markSavedWorkUnread();
    assert.equal(storage.isSavedWorkUnread(), true);
    assert.equal(storage.isSavedWorkLoaded(), false);
    assert.throws(() => unread.assertSavedWorkKnown(), /couldn’t read/i);
    assert.throws(() => unread.assertRenderCanBeKept(), /couldn’t read/i);
  });

  it('1a: postComfyUiPrompt refuses to start a render when saved work is unread', async () => {
    const storage = await import('./browser-storage');
    const { postComfyUiPrompt } = await import('../comfyui/queue-request');
    storage.resetBrowserStorageCache();
    storage.markSavedWorkUnread();
    await assert.rejects(() => postComfyUiPrompt({ prompt: 'made-up' }), /couldn’t read/i);
  });

  it('1c: a slow read followed by a list edit while loading replaces the stored list (explains SLOW_WORK_TEXT)', async () => {
    const storage = await import('./browser-storage');
    const KEY = 'castcut-locations-v1';
    kvRows = [{ key: KEY, value: [{ id: 'old-loc', name: 'Old' }] }];
    let releaseRead!: () => void;
    toArrayBehavior = () =>
      new Promise(resolve => {
        releaseRead = () => resolve(kvRows);
      });
    storage.resetBrowserStorageCache();
    const loading = storage.initBrowserStorage();
    await settle();
    storage.writeBrowserValue(KEY, [{ id: 'new-loc', name: 'New' }]);
    releaseRead();
    await loading;
    await storage.flushBrowserStorageNow();
    const after = storage.readBrowserValue<Array<{ id: string }>>(KEY);
    // Without early-edits merging, the edit wins over the stored list — 'old-loc' is replaced.
    assert.deepEqual(
      after?.map(x => x.id),
      ['new-loc']
    );
  });

  it('1d: distinguishes no-database errors from unreadable errors', async () => {
    const { isNoDatabaseError } = await import('./browser-storage');
    for (const name of ['MissingAPIError', 'SecurityError', 'InvalidStateError', 'NotSupportedError']) {
      assert.equal(isNoDatabaseError(Object.assign(new Error(name), { name })), true, name);
      assert.equal(isNoDatabaseError({ name: 'DatabaseClosedError', inner: { name } }), true, `inner:${name}`);
    }
    for (const name of ['UnknownError', 'AbortError', 'VersionError', 'ReadOnlyError', 'QuotaExceededError']) {
      assert.equal(isNoDatabaseError(Object.assign(new Error(name), { name })), false, name);
    }
  });

  it('1e: first read fails and second succeeds — nothing refused, no unread notice', async () => {
    const storage = await import('./browser-storage');
    let attempts = 0;
    toArrayBehavior = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('UnknownError');
      return [{ key: 'keep-me', value: 'yes' }];
    };
    storage.resetBrowserStorageCache();
    const init = storage.initBrowserStorage();
    await settle();
    mock.timers.tick(storage.READ_AGAIN_MS);
    await init;
    assert.equal(attempts, 2);
    assert.equal(storage.isSavedWorkUnread(), false);
    assert.equal(storage.isSavedWorkLoaded(), true);
    assert.equal(storage.readBrowserValue('keep-me'), 'yes');
  });

  it('1e: both reads fail — save touches neither IDB nor localStorage, refusedSaves increments', async () => {
    const storage = await import('./browser-storage');
    window.localStorage.setItem('keep-local', JSON.stringify('original'));
    toArrayBehavior = async () => {
      throw new Error('UnknownError');
    };
    storage.resetBrowserStorageCache();
    const init = storage.initBrowserStorage();
    await settle();
    mock.timers.tick(storage.READ_AGAIN_MS);
    await init;
    assert.equal(storage.isSavedWorkUnread(), true);
    const beforePuts = putCalls;
    storage.writeBrowserValue('keep-local', 'overwritten');
    await storage.flushBrowserStorageNow();
    assert.equal(putCalls, beforePuts, 'no IDB put');
    assert.equal(window.localStorage.getItem('keep-local'), JSON.stringify('original'), 'localStorage untouched');
    assert.equal(storage.getBrowserStorageHealth().refusedSaves, 1);
  });

  it('1e: one hot key fails — marked unread', async () => {
    const storage = await import('./browser-storage');
    getBehavior = async () => {
      throw new Error('UnknownError');
    };
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    assert.equal(storage.isSavedWorkUnread(), true);
    assert.equal(storage.isSavedWorkLoaded(), false);
  });

  it('1c (R43): hot key first read fails, full read includes it — visit is NOT unread', async () => {
    const storage = await import('./browser-storage');
    kvRows = [{ key: 'comfy-prompt-tool-settings-v1', value: { shared: { model: 'ok' } } }];
    getBehavior = async key => {
      if (key === 'comfy-prompt-tool-settings-v1') throw new Error('UnknownError');
      return undefined;
    };
    toArrayBehavior = async () => kvRows;
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    assert.equal(storage.isSavedWorkUnread(), false);
    assert.equal(storage.isSavedWorkLoaded(), true);
  });

  it('1d (R43): SecurityError/InvalidStateError/NotSupportedError mean no-db only when DB is not open', async () => {
    const { isNoDatabaseError } = await import('./browser-storage');
    for (const name of ['SecurityError', 'InvalidStateError', 'NotSupportedError']) {
      assert.equal(isNoDatabaseError({ name }, false), true, `${name} closed`);
      assert.equal(isNoDatabaseError({ name }, true), false, `${name} open -> unread`);
    }
    assert.equal(isNoDatabaseError({ name: 'MissingAPIError' }, true), true);
  });

  it('1b (R43): while unread, removeBrowserKey and page-close journal do nothing, pending edits are dropped as refused', async () => {
    const storage = await import('./browser-storage');
    window.localStorage.setItem('keep-remove', JSON.stringify('stay'));
    let releaseRead!: () => void;
    let attempts = 0;
    toArrayBehavior = () => {
      attempts += 1;
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          releaseRead = () => reject(new Error('UnknownError'));
        });
      }
      return Promise.reject(new Error('UnknownError'));
    };
    storage.resetBrowserStorageCache();
    const init = storage.initBrowserStorage();
    await settle();
    storage.writeBrowserValue('queued-while-loading', 'v1');
    releaseRead();
    await settle();
    mock.timers.tick(storage.READ_AGAIN_MS);
    await init;
    assert.equal(storage.isSavedWorkUnread(), true);
    assert.ok(storage.getBrowserStorageHealth().refusedSaves >= 1, 'pending edit counted as refused');
    const refusedBefore = storage.getBrowserStorageHealth().refusedSaves;
    storage.removeBrowserKey('keep-remove');
    assert.equal(window.localStorage.getItem('keep-remove'), JSON.stringify('stay'));
    assert.equal(storage.getBrowserStorageHealth().refusedSaves, refusedBefore + 1);
    window.dispatchEvent(new Event('pagehide'));
    const journalKeys = Object.keys(window.localStorage).filter(k =>
      k.startsWith(storage.UNSAVED_JOURNAL_PREFIX)
    );
    assert.deepEqual(journalKeys, [], 'no page-close journal written while unread');
  });

  it('1f (R43): refused save does not trigger a loop of repeated saves', async () => {
    const storage = await import('./browser-storage');
    storage.resetBrowserStorageCache();
    storage.markSavedWorkUnread();
    let healthEvents = 0;
    const onHealth = () => {
      healthEvents += 1;
    };
    window.addEventListener(storage.BROWSER_STORAGE_HEALTH_EVENT, onHealth);
    storage.writeBrowserValue('loop-check', 'x');
    assert.equal(healthEvents, 1, 'one health event from the refused write');
    await storage.flushBrowserStorageNow();
    window.removeEventListener(storage.BROWSER_STORAGE_HEALTH_EVENT, onHealth);
    assert.ok(healthEvents <= 2, 'no repeated save loop');
    assert.equal(putCalls, 0, 'zero IDB puts');
  });

  it('2a (R44): real start with failing DB pulls nothing, marks nothing synced, and leaves server untouched', async () => {
    const storage = await import('./browser-storage');
    const { autoPullStorageIfEmpty } = await import('./auto-storage-sync');
    const { isSettingsSyncedWithServer, markSettingsNotSyncedWithServer } = await import(
      '../settings/push-flush'
    );

    const serverRequests: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? 'GET').toUpperCase();
      serverRequests.push(`${method} ${url}`);
      if (url.includes('/api/health')) {
        return new Response(JSON.stringify({ ok: true, storage: { enabled: true } }));
      }
      return new Response(JSON.stringify({ ok: true, data: null }));
    }) as typeof fetch;

    try {
      markSettingsNotSyncedWithServer();
      toArrayBehavior = async () => {
        throw new Error('UnknownError');
      };
      storage.resetBrowserStorageCache();
      const startPromise = autoPullStorageIfEmpty();
      await settle();
      mock.timers.tick(storage.READ_AGAIN_MS);
      const res = await startPromise;

      assert.equal(storage.isSavedWorkUnread(), true, 'DB read failure set unread automatically');
      assert.equal(res.skipped, true, 'startup pull skipped');
      assert.equal(isSettingsSyncedWithServer(), false, 'not marked synced');
      assert.deepEqual(serverRequests, [], 'no pull or push request sent to server');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('1e: restore, Cast import, and server merge are each refused when unread; reload restores access', async () => {
    const storage = await import('./browser-storage');
    const { importStudioBackup } = await import('./studio-backup');
    const { importCastData } = await import('../cast/transfer-client');
    const { applyStorageMerge } = await import('./auto-storage-sync');
    const { UNREAD_NO_REPLACE_TEXT } = await import('./unread-work');

    storage.resetBrowserStorageCache();
    storage.markSavedWorkUnread();

    assert.throws(() => importStudioBackup({ version: 5 } as never), new RegExp(UNREAD_NO_REPLACE_TEXT.slice(0, 30)));
    await assert.rejects(() => importCastData({} as never), new RegExp(UNREAD_NO_REPLACE_TEXT.slice(0, 30)));
    await assert.rejects(() => applyStorageMerge({}), new RegExp(UNREAD_NO_REPLACE_TEXT.slice(0, 30)));

    // After a reload that succeeds, reading works again.
    kvRows = [{ key: 'after-reload', value: 'back' }];
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    assert.equal(storage.isSavedWorkUnread(), false);
    assert.equal(storage.readBrowserValue('after-reload'), 'back');
  });

  it('R46-1: pushGalleryToServer refuses when saved work is unread and sends no request', async () => {
    const storage = await import('./browser-storage');
    const { pushGalleryToServer } = await import('../gallery/server-sync');
    const requests: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ ok: true, storage: { enabled: true } }));
    }) as typeof fetch;
    try {
      storage.resetBrowserStorageCache();
      storage.markSavedWorkUnread();
      const res = await pushGalleryToServer();
      assert.equal(res.ok, false);
      assert.match(res.error ?? '', /couldn’t read/i);
      assert.deepEqual(requests, [], 'no request left the browser');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('R46-2: after a blocked visit, localStorage IDB_ONLY_KEYS entries are joined with IndexedDB', async () => {
    const storage = await import('./browser-storage');
    const HISTORY_KEY = 'comfy-prompt-tool-history-v1';
    const SCRIPTS_KEY = 'castcut-scene-scripts-v1';

    // Visit 1: blocked database (MissingAPIError) writes one new entry to localStorage.
    const missing = () => Promise.reject(Object.assign(new Error('missing'), { name: 'MissingAPIError' }));
    getBehavior = missing;
    toArrayBehavior = missing;
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    assert.equal(storage.isNoDatabase(), true);
    storage.writeBrowserValue(HISTORY_KEY, [
      { id: 'h-blocked', tool: 'scene', prompt: 'new on blocked', model: 'm', timestamp: 2000 },
    ]);
    storage.writeBrowserValue(SCRIPTS_KEY, {
      scripts: [{ id: 's-blocked', title: 'Blocked Script', updatedAt: 2000 }],
      removedAt: {},
    });

    // Visit 2: good visit where IndexedDB has a fuller list with older timestamp.
    getBehavior = async key => kvRows.find(r => r.key === key);
    toArrayBehavior = async () => kvRows;
    kvRows = [
      {
        key: HISTORY_KEY,
        value: [
          { id: 'h-idb-1', tool: 'scene', prompt: 'one', model: 'm', timestamp: 1000 },
          { id: 'h-idb-2', tool: 'scene', prompt: 'two', model: 'm', timestamp: 1100 },
        ],
      },
      {
        key: SCRIPTS_KEY,
        value: {
          scripts: [
            { id: 's-idb-1', title: 'IDB One', updatedAt: 1000 },
            { id: 's-idb-2', title: 'IDB Two', updatedAt: 1100 },
          ],
          removedAt: {},
        },
      },
    ];
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();

    const historyAfter = storage.readBrowserValue<Array<{ id: string }>>(HISTORY_KEY) ?? [];
    assert.deepEqual(
      historyAfter.map(h => h.id).sort(),
      ['h-blocked', 'h-idb-1', 'h-idb-2'],
      'history entries from both blocked visit and IDB are kept'
    );
    const scriptsAfter = storage.readBrowserValue<{ scripts: Array<{ id: string }> }>(SCRIPTS_KEY);
    assert.deepEqual(
      (scriptsAfter?.scripts ?? []).map(s => s.id).sort(),
      ['s-blocked', 's-idb-1', 's-idb-2'],
      'script entries from both blocked visit and IDB are kept'
    );
  });

  it('R46-3: InvalidStateError on very first read of an open DB counts as unread', async () => {
    const storage = await import('./browser-storage');
    dbIsOpen = true;
    const inv = () => Promise.reject(Object.assign(new Error('db open error'), { name: 'InvalidStateError' }));
    getBehavior = inv;
    toArrayBehavior = inv;
    storage.resetBrowserStorageCache();
    const init = storage.initBrowserStorage();
    await settle();
    mock.timers.tick(storage.READ_AGAIN_MS);
    await init;
    assert.equal(storage.isNoDatabase(), false, 'must not treat open DB InvalidStateError as noDatabase');
    assert.equal(storage.isSavedWorkUnread(), true, 'must mark saved work unread');
  });

  it('R47-1: Cast and tool setting edited while blocked go to journal and survive next good visit', async () => {
    const storage = await import('./browser-storage');
    const CAST_KEY = 'castcut-characters-v1';
    const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';

    // Visit 1: blocked DB (reads & puts fail with MissingAPIError).
    const missing = () => Promise.reject(Object.assign(new Error('missing'), { name: 'MissingAPIError' }));
    getBehavior = missing;
    toArrayBehavior = missing;
    putBehavior = missing;
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    assert.equal(storage.isNoDatabase(), true);

    storage.writeBrowserValue(CAST_KEY, { characters: [{ id: 'c1', name: 'Edited Cast' }], updatedAt: 2000 });
    storage.writeBrowserValue(TOOLS_KEY, { day: { shortText: 'Edited Short' }, updatedAt: 2000 });
    await storage.flushBrowserStorageNow();

    // Closing the page writes unsaved edits into the page-close journal.
    window.dispatchEvent(new Event('pagehide'));

    // Visit 2: good visit where IDB still holds older copies.
    getBehavior = async key => kvRows.find(r => r.key === key);
    toArrayBehavior = async () => kvRows;
    putBehavior = null;
    kvRows = [
      { key: CAST_KEY, value: { characters: [{ id: 'c1', name: 'Old Cast' }], updatedAt: 1000 } },
      { key: TOOLS_KEY, value: { day: { shortText: 'Old Short' }, updatedAt: 1000 } },
    ];
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();

    assert.equal(
      storage.readBrowserValue<{ characters: Array<{ name: string }> }>(CAST_KEY)?.characters[0]?.name,
      'Edited Cast',
      'Cast edit from blocked visit is replayed on next good visit'
    );
    assert.equal(
      storage.readBrowserValue<{ day: { shortText: string } }>(TOOLS_KEY)?.day.shortText,
      'Edited Short',
      'tool setting edit from blocked visit is replayed on next good visit'
    );
  });

  it('R47-3: history joined after blocked visit is newest first with 500 stored + 1 new', async () => {
    const storage = await import('./browser-storage');
    const HISTORY_KEY = 'comfy-prompt-tool-history-v1';

    const missing = () => Promise.reject(Object.assign(new Error('missing'), { name: 'MissingAPIError' }));
    getBehavior = missing;
    toArrayBehavior = missing;
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    storage.writeBrowserValue(HISTORY_KEY, [
      { id: 'h-blocked', tool: 'scene', prompt: 'newest', model: 'm', timestamp: 999999 },
    ]);

    getBehavior = async key => kvRows.find(r => r.key === key);
    toArrayBehavior = async () => kvRows;
    const stored500 = Array.from({ length: 500 }, (_, i) => ({
      id: `h-${i}`,
      tool: 'scene',
      prompt: `old-${i}`,
      model: 'm',
      timestamp: 1000 + i,
    }));
    kvRows = [{ key: HISTORY_KEY, value: stored500 }];
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();

    const historyAfter = storage.readBrowserValue<Array<{ id: string }>>(HISTORY_KEY) ?? [];
    assert.equal(historyAfter.length, 501);
    assert.equal(historyAfter[0]?.id, 'h-blocked', 'newest entry must be first');
  });

  it('R47-4: scripts joined after blocked visit respect removedAt vs updatedAt', async () => {
    const storage = await import('./browser-storage');
    const SCRIPTS_KEY = 'castcut-scene-scripts-v1';

    const missing = () => Promise.reject(Object.assign(new Error('missing'), { name: 'MissingAPIError' }));
    getBehavior = missing;
    toArrayBehavior = missing;
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    storage.writeBrowserValue(SCRIPTS_KEY, {
      scripts: [{ id: 's-revived', title: 'Edited after delete', updatedAt: 3000 }],
      removedAt: { 's-deleted': 2500 },
    });

    getBehavior = async key => kvRows.find(r => r.key === key);
    toArrayBehavior = async () => kvRows;
    kvRows = [
      {
        key: SCRIPTS_KEY,
        value: {
          scripts: [
            { id: 's-deleted', title: 'Should stay deleted', updatedAt: 1000 },
            { id: 's-revived', title: 'Old before delete', updatedAt: 1000 },
          ],
          removedAt: { 's-revived': 2000 },
        },
      },
    ];
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();

    const after = storage.readBrowserValue<{ scripts: Array<{ id: string }>; removedAt: Record<string, number> }>(
      SCRIPTS_KEY
    );
    assert.deepEqual(
      (after?.scripts ?? []).map(s => s.id),
      ['s-revived'],
      'deleted script stays deleted and edited-after-delete script stays'
    );
    assert.equal(after?.removedAt['s-revived'], undefined, 'revived script clears old removedAt');
  });
});
