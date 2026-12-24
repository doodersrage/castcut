import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import type { SettingsCache } from '../settings/cache';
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

  /**
   * No history and no Gallery here, so the server's settings are taken as in an empty browser. What
   * this browser had stored counts as its own as long as it wasn't read before the start.
   */
  describe('in a browser that has made no pictures', () => {
    const a = (strengthModel: number) => ({ a: { strengthModel } });
    const b = { b: { strengthModel: 0.4 } };
    const [mine, theirs] = [{ a: 0.55, b: 0.4 }, { a: 0.55, b: 0.4, c: 0.7 }];
    const c = { c: { strengthModel: 0.7 } };
    /** What is done in the wait, and the strengths that must be there after it. */
    const DONE: Array<[string, object | null, object]> = [
      ['one of two cleared', strengths({ b: 0.4 }), { ...b, ...c }],
      ['both cleared', { sessionLoraStrengthOverrides: {}, sessionLoraStrengthOverridesByModel: {} }, c],
      ['one changed', strengths({ a: 0.9, b: 0.4 }), { ...a(0.9), ...b, ...c }],
      ['nothing', null, { ...a(0.55), ...b, ...c }],
    ];
    const flatOnly = (settings: object) => {
      const { shared } = settings as { shared: Record<string, unknown> };
      delete shared.sessionLoraStrengthOverridesByModel;
    };
    for (const [what, done, want] of DONE) {
      for (const at of [5 * MINUTE, -20 * MINUTE]) {
        for (const flat of [false, true]) {
          const which = `${at > 0 ? 'newer' : 'older'}${flat ? ', with only the older flat field' : ''}`;
          it(`${what} during the wait, the server's settings ${which}`, async () => {
            const answer = await reopened(mine, theirs, at);
            const row = kv.get('comfy-prompt-tool-settings-v1');
            const sidecar = kv.get('comfy-session-lora-prefs-v1') as Record<string, unknown>;
            if (flat) {
              flatOnly(row as object);
              flatOnly(server.store.get('settings-cache') as object);
              delete sidecar.sessionLoraStrengthOverridesByModel;
            }
            await emptied(answer, () => done && change(done));
            for (const [where, shared] of [
              ['here', cache.loadSettingsCache().shared],
              ['on the server', (server.store.get('settings-cache') as SettingsCache).shared],
            ] as const) {
              assert.deepEqual(shared.sessionLoraStrengthOverridesByModel?.flux, want, where);
              assert.deepEqual(shared.sessionLoraStrengthOverrides, want, where);
            }
          });
        }
      }
    }

    it('its own Cast, board and model stay, with a strength cleared in the wait', async () => {
      const own = { activeCharacterId: 'mia', model: 'flux', detail: 'rich' };
      const board = { slots: [{ id: 'morning', label: 'Morning', sceneHints: 'never sent' }] };
      change(own);
      cache.saveToolSettings('day' as never, board as never);
      const answer = await reopened(mine, theirs, 5 * MINUTE);
      const there = server.store.get('settings-cache') as SettingsCache;
      Object.assign(there.shared, { activeCharacterId: 'nora', detail: 'concise' });
      there.tools = { day: { slots: [{ ...board.slots[0], sceneHints: 'theirs' }] } } as never;
      await emptied(answer, () => change(strengths({ b: 0.4 })));
      for (const { shared, tools } of [
        cache.loadSettingsCache(),
        server.store.get('settings-cache') as SettingsCache,
      ]) {
        const { activeCharacterId, model, detail } = shared;
        assert.deepEqual({ activeCharacterId, model, detail }, own);
        assert.equal((tools as unknown as { day: typeof board }).day.slots[0]?.sceneHints, 'never sent');
      }
    });

    /** The start, `during` run once storage is ready; then the push that follows. */
    async function emptied(answer: () => void, during: () => void) {
      kv.delete('comfy-prompt-tool-history-v1');
      window.localStorage.removeItem('comfy-prompt-tool-history-v1');
      let go = () => {};
      const reply = globalThis.fetch;
      const held = new Promise<void>(done => (go = done));
      let asked = () => {};
      const waiting = new Promise<void>(done => (asked = done));
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT' && String(input).includes('namespace=studio-extras')) {
          asked();
          await held;
        }
        return reply(input, init);
      }) as typeof fetch;
      const start = sync.autoPullStorageIfEmpty();
      await settleSync();
      answer();
      await waiting;
      assert.equal(history.loadPromptHistoryStore().length, 0);
      during();
      go();
      const result = await start;
      globalThis.fetch = reply;
      assert.ok(result.pulledIntoEmpty, 'taken as an empty browser');
      await sync.autoPushStorageDebounced();
      await settleSync();
    }
  });
});
