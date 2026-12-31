import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { SettingsCache } from '../settings/cache';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * Issue #716: a start saves the settings by itself (the server's LoRAs and face picture when this
 * browser has none, a stored shape brought up to date). Those saves got the current time, so this
 * browser's older settings looked newer than the server's and replaced them, its Short with them.
 *
 * The real modules, in a stand-in browser that has a Gallery (so it isn't filled from the server
 * as an empty one) and was last used an hour before the server's copy was saved.
 */
const server = installSyncTestBrowser();
after(() => server.restore());

const HOUR = 3_600_000;
const started = Date.now();
const day = (hint: string) => ({ slots: [{ id: 'morning', label: 'Morning', sceneHints: hint }] });

/** This browser with settings saved at `at`, then a start against the server's copy. */
async function start(
  local: Partial<SettingsCache>,
  at: number,
  remote: object,
  /** Runs while the start waits for the server, after its settings came in. */
  meanwhile?: () => Promise<void>
) {
  const { setGalleryCache } = await import('../gallery/db-store');
  const cache = await import('../settings/cache');
  const { removeBrowserKey, writeBrowserValue } = await import('./browser-storage');
  const sync = await import('./auto-storage-sync');
  const { markSettingsNotSyncedWithServer } = await import('../settings/push-flush');
  markSettingsNotSyncedWithServer();
  // The LoRAs of the test before have a copy of their own.
  removeBrowserKey('comfy-session-lora-prefs-v1');
  window.localStorage.clear();
  setGalleryCache([
    {
      id: 'g',
      promptId: 'p',
      prompt: 'a still',
      comfyUrl: 'http://127.0.0.1:27942',
      status: 'completed',
      queuedAt: started - 48 * HOUR,
      completedAt: started - 48 * HOUR,
      images: [],
    },
  ]);
  writeBrowserValue('comfy-prompt-tool-settings-v1', {
    shared: { ...cache.DEFAULT_SHARED_SETTINGS, ...local.shared },
    updatedAt: at,
  });
  writeBrowserValue('comfy-prompt-tool-settings-tools-v1', {
    tools: local.tools ?? {},
    updatedAt: at,
  });
  cache.invalidateSettingsCache();
  server.store.set('settings-cache', remote);
  const answer = globalThis.fetch;
  let pulled = false;
  if (meanwhile)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (pulled && String(input).includes('namespace=studio-extras')) {
        pulled = false;
        await meanwhile();
      }
      if (init?.method === 'PUT' && String(input).includes('namespace=settings-cache'))
        pulled = true;
      return answer(input, init);
    }) as typeof fetch;
  await sync.autoPullStorageIfEmpty();
  globalThis.fetch = answer;
  await settleSync();
  sync.flushAutoPushStorage();
  await settleSync();
  const hintOf = (value: unknown) =>
    (value as { tools?: { day?: ReturnType<typeof day> } }).tools?.day?.slots[0]?.sceneHints;
  return {
    here: hintOf(cache.loadSettingsCache()),
    there: hintOf(server.store.get('settings-cache')),
    shared: cache.loadSettingsCache().shared as Record<string, unknown>,
  };
}

describe('a save the start makes by itself is not an edit (#716)', () => {
  it('a browser with no LoRAs or face picture takes the server’s newer Short', async () => {
    const result = await start({ tools: { day: day('older') } as never }, started - 2 * HOUR, {
      shared: { sessionActiveLoraIds: ['from-server'] },
      tools: { day: day('newer') },
      updatedAt: started - HOUR,
    });
    assert.deepEqual([result.here, result.there], ['newer', 'newer']);
    assert.deepEqual(result.shared.sessionActiveLoraIds, ['from-server']);
  });

  it('and keeps its own Short when that is the newer one', async () => {
    const result = await start({ tools: { day: day('newer') } as never }, started - HOUR, {
      shared: { sessionActiveLoraIds: ['from-server'] },
      tools: { day: day('older') },
      updatedAt: started - 2 * HOUR,
    });
    assert.deepEqual([result.here, result.there], ['newer', 'newer']);
  });

  it('an edit made while the start waits for the server is kept', async () => {
    let edited = false;
    const result = await start(
      { tools: { day: day('older') } as never },
      started - 2 * HOUR,
      {
        shared: { sessionActiveLoraIds: ['from-server'] },
        tools: { day: day('newer') },
        updatedAt: started - HOUR,
      },
      async () => {
        const { saveToolSettings } = await import('../settings/cache');
        saveToolSettings('day', day('edited') as never);
        edited = true;
      }
    );
    assert.ok(edited, 'the edit was made during the start');
    assert.deepEqual([result.here, result.there], ['edited', 'edited']);
  });

  it('a stored shape brought up to date does not make the settings newer', async () => {
    // Its own LoRAs, so nothing is taken over first; the old mood name is changed as it loads.
    const own = { shared: { sessionActiveLoraIds: ['own'] } };
    const result = await start(
      { ...own, tools: { day: { ...day('older'), dayMood: 'raunchy' } } } as never,
      started - 2 * HOUR,
      { ...own, tools: { day: day('newer') }, updatedAt: started - HOUR }
    );
    assert.deepEqual([result.here, result.there], ['newer', 'newer']);
  });

  it('settings with no time stay older than the server’s', async () => {
    const result = await start({ tools: { day: day('older') } as never }, undefined as never, {
      shared: { sessionActiveLoraIds: ['from-server'] },
      tools: { day: day('newer') },
      updatedAt: started - HOUR,
    });
    assert.deepEqual([result.here, result.there], ['newer', 'newer']);
  });

  it('an edit still gets the current time', async () => {
    const { loadSettingsCache, saveSettingsCache } = await import('../settings/cache');
    const before = Date.now();
    saveSettingsCache(loadSettingsCache());
    assert.ok(loadSettingsCache().updatedAt! >= before);
  });

  it('old settings with an unsent location keep the location and take the server’s newer Short (#716 + #805)', async () => {
    const { extrasForEmptyStartup } = await import('../app/studio-extras');
    const result = await start({ tools: { day: day('older') } as never }, started - 2 * HOUR, {
      shared: { sessionActiveLoraIds: ['from-server'] },
      tools: { day: day('newer') },
      updatedAt: started - HOUR,
    });
    assert.deepEqual([result.here, result.there], ['newer', 'newer']);
    const localExtras = {
      updatedAt: started - 2 * HOUR,
      locations: [
        {
          id: 'loc-unsent',
          name: 'Harbour cafe',
          look: 'warm counter',
          createdAt: started - 2 * HOUR,
          updatedAt: started - 2 * HOUR,
        },
      ],
    };
    const serverExtras = {
      updatedAt: started - HOUR,
      characters: [
        { id: 'cast-srv', name: 'Mina', version: 1, updatedAt: started - HOUR },
      ],
      locations: [
        {
          id: 'loc-srv',
          name: 'Rooftop',
          look: 'evening lights',
          createdAt: started - HOUR,
          updatedAt: started - HOUR,
        },
      ],
    };
    const merged = extrasForEmptyStartup(localExtras as never, serverExtras as never);
    assert.equal(merged.ownRecords, true);
    const ids = (merged.apply.locations ?? []).map(entry => entry.id);
    assert.ok(ids.includes('loc-unsent'), 'unsent location stays');
    assert.ok(ids.includes('loc-srv'), 'server location stays');
  });
});
