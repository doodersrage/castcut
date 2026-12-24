import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { installSyncTestBrowser, settleSync, type SyncTestServer } from './sync-test-browser';

/**
 * A start that begins before the browser's database has answered: AutoStorageSyncInit runs it at the
 * first idle moment and doesn't wait for storage. Until then the settings read as the defaults, and
 * LoRA strengths set here long ago looked as if they were set during the wait.
 */
const kv = new Map<string, unknown>();
/** The database answers once this is done. */
let answers: Promise<void> = Promise.resolve();
const none = {
  ...{ first: async () => undefined, toArray: async () => [], count: async () => 0 },
  ...{ reverse: () => none, limit: () => none, offset: () => none },
};
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async (key: string) => {
          await answers;
          return kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined;
        },
        put: async ({ key, value }: { key: string; value: unknown }) =>
          void kv.set(key, structuredClone(value)),
        delete: async (key: string) => void kv.delete(key),
        toArray: async () => {
          await answers;
          return [...kv].map(([key, value]) => ({ key, value: structuredClone(value) }));
        },
      },
      galleryEntries: {
        orderBy: () => none,
        ...{ toArray: async () => [], count: async () => 0, get: async () => undefined },
        ...{ bulkPut: async () => {}, put: async () => {}, bulkDelete: async () => {} },
        clear: async () => {},
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});

const MINUTE = 60_000;
const strengths = (byLora: Record<string, number>) => {
  const flat = Object.fromEntries(
    Object.entries(byLora).map(([id, strengthModel]) => [id, { strengthModel }])
  );
  return {
    sessionLoraStrengthOverrides: flat,
    sessionLoraStrengthOverridesByModel: { flux: flat },
  };
};

describe('a start that begins before browser storage is ready', () => {
  let server: SyncTestServer;
  let storage: typeof import('./browser-storage');
  let cache: typeof import('../settings/cache');
  let history: typeof import('../prompt/history');
  let sync: typeof import('./auto-storage-sync');
  let pulls: typeof import('./sync');
  before(async () => {
    server = installSyncTestBrowser();
    storage = await import('./browser-storage');
    cache = await import('../settings/cache');
    history = await import('../prompt/history');
    sync = await import('./auto-storage-sync');
    pulls = await import('./sync');
    await storage.whenBrowserStorageReady();
  });
  beforeEach(() => {
    server.cutOff.clear();
    server.store.clear();
    window.localStorage.clear();
  });
  after(async () => {
    await settleSync();
    sync.cancelScheduledAutoPush();
    sync.resetStartupPullRetryForTests();
    server.restore();
  });

  const change = (patch: object) =>
    cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, ...patch });
  const strengthsHere = () =>
    cache.loadSettingsCache().shared.sessionLoraStrengthOverridesByModel?.flux;

  /** This browser with its strengths stored, opened again with a database that answers later. */
  async function reopened(here: Record<string, number>, there: Record<string, number>, at: number) {
    const own = { model: 'flux', sessionActiveLoraIdsByModel: { flux: ['a', 'b'] } };
    history.savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
    ] as never);
    change({ ...own, ...strengths(here) });
    await storage.flushBrowserStorageNow();
    await settleSync();
    sync.cancelScheduledAutoPush();
    sync.resetStartupPullRetryForTests([60 * MINUTE]);
    pulls.resetServerStorageFingerprints();
    const saved = structuredClone(cache.loadSettingsCache());
    server.store.set('settings-cache', {
      ...saved,
      updatedAt: Date.now() + at,
      shared: { ...saved.shared, ...strengths(there) },
    });
    server.store.set('studio-extras', { updatedAt: 1 });
    for (const list of ['prompt-history', 'comfy-gallery', 'gallery-deleted-ids'])
      server.store.set(list, []);
    let answer = () => {};
    answers = new Promise(done => (answer = done));
    storage.resetBrowserStorageCache();
    cache.invalidateSettingsCache();
    assert.equal(storage.isBrowserStorageReady(), false);
    assert.deepEqual(strengthsHere(), undefined, 'the defaults until storage is ready');
    return answer;
  }

  for (const failsFirst of [false, true]) {
    const when = failsFirst ? ', after a try that failed' : '';
    it(`the server's newer strength counts, not an old one here${when}`, async () => {
      const answer = await reopened({ a: 0.3 }, { a: 0.9 }, 5 * MINUTE);
      if (failsFirst) server.cutOff.add('studio-extras');
      const start = sync.autoPullStorageIfEmpty();
      await settleSync();
      answer();
      await start;
      if (failsFirst) {
        server.cutOff.clear();
        await sync.autoPullStorageIfEmpty();
      }
      assert.deepEqual(strengthsHere(), { a: { strengthModel: 0.9 } });
    });

    it(`one of two cleared during the wait stays cleared${when}`, async () => {
      const both = { a: 0.3, b: 0.4 };
      const answer = await reopened(both, both, -20 * MINUTE);
      server.cutOff.add('studio-extras');
      if (!failsFirst) server.cutOff.clear();
      const start = sync.autoPullStorageIfEmpty();
      await settleSync();
      answer();
      await storage.whenBrowserStorageReady();
      change(strengths({ b: 0.4 }));
      await start;
      if (failsFirst) {
        server.cutOff.clear();
        await sync.autoPullStorageIfEmpty();
      }
      assert.deepEqual(strengthsHere(), { b: { strengthModel: 0.4 } });
    });
  }
});
