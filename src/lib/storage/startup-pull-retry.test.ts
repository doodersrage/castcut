import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * Issue #411: a page whose startup pull failed tries the pull again on its own, waiting longer
 * after each failed try. Before, it held every push for the rest of its life, until the user
 * reloaded the page.
 *
 * The real modules, in a stand-in browser, with a server whose pulls fail and then come back. The
 * waits are cut to a few ms here (the page waits 30 s, 1 min, 2 min, then 5 min).
 */

const server = installSyncTestBrowser();
after(async () => {
  const sync = (await import('./auto-storage-sync')) as {
    resetStartupPullRetryForTests?: () => void;
  };
  sync.resetStartupPullRetryForTests?.();
  server.restore();
});

server.cutOff.add('settings-cache');
server.cutOff.add('studio-extras');

/** Every startup pull's download of the settings (a try of the whole pull). */
function settingsPulls(): number {
  return pullCount;
}
let pullCount = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('/api/storage') && url.includes('namespace=settings-cache')) pullCount += 1;
  return realFetch(input, init);
}) as typeof fetch;

async function waitFor(check: () => boolean, ms = 2000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return true;
}

describe('a failed startup pull is tried again on its own (#411)', () => {
  it('keeps what the page changed while it was held, sends it, and takes the rest from the server', async () => {
    const { registerStudioExtrasSection } = await import('../app/studio-extras');
    const { PLAY_STUDIO_EXTRAS_SECTION } = await import('../play/studio-extras');
    const { loadPlayCampaignState, savePlayCampaignState } = await import('../play/campaign');
    const { loadSettingsCache, saveSettingsCache } = await import('../settings/cache');
    registerStudioExtrasSection('play', PLAY_STUDIO_EXTRAS_SECTION);
    const sync = await import('./auto-storage-sync');
    const { describeSyncStatus, getSyncStatus } = await import('./sync-status');
    (sync as { resetStartupPullRetryForTests?: (delays: number[]) => void })
      .resetStartupPullRetryForTests?.([60, 60]);

    // The first try: the server can't be read.
    await sync.autoPullStorageIfEmpty();
    assert.equal(describeSyncStatus(getSyncStatus()).tone, 'error');
    const first = settingsPulls();

    // While pushes are held, the user moves the Film campaign on and changes a setting.
    savePlayCampaignState({
      version: 1,
      characterId: 'cast-local',
      stepIndex: 3,
      updatedAt: Date.now(),
    });
    const before = loadSettingsCache();
    saveSettingsCache({ ...before, shared: { ...before.shared, lockedLocation: 'local place' } });

    // A retry while the server is still unreachable (it starts after those edits).
    assert.ok(await waitFor(() => settingsPulls() >= first + 1), 'the pull is tried again');
    assert.equal(describeSyncStatus(getSyncStatus()).tone, 'error');

    // Nothing has pulled yet: the edits above are kept here, also when the page is hidden and the
    // debounced push comes due.
    sync.flushAutoPushStorage();
    await sync.autoPushStorageDebounced();
    await settleSync();
    assert.deepEqual(server.posts, [], 'nothing is sent before a pull succeeds');

    // The server is back, with other values for both, and a setting this page never touched.
    server.store.set('studio-extras', {
      updatedAt: 1_700_000_000_000,
      playCampaignState: { version: 1, characterId: 'cast-server', stepIndex: 1, updatedAt: 1 },
    });
    server.store.set('settings-cache', {
      shared: { lockedLocation: 'server place', lockedVariationSeed: 'server seed' },
      tools: {},
      updatedAt: 1_700_000_000_000,
    });
    server.cutOff.clear();
    assert.ok(
      await waitFor(() => describeSyncStatus(getSyncStatus()).tone !== 'error'),
      'a later try pulls, without a reload'
    );
    await settleSync();
    sync.flushAutoPushStorage();
    await settleSync();

    const serverExtras = server.store.get('studio-extras') as {
      playCampaignState?: { characterId?: string };
    };
    const serverSettings = server.store.get('settings-cache') as {
      shared?: Record<string, unknown>;
    };
    assert.deepEqual(
      {
        localCampaign: loadPlayCampaignState()?.characterId,
        localPlace: loadSettingsCache().shared.lockedLocation,
        serverCampaign: serverExtras.playCampaignState?.characterId,
        serverPlace: serverSettings.shared?.lockedLocation,
        localSeed: loadSettingsCache().shared.lockedVariationSeed,
      },
      {
        localCampaign: 'cast-local',
        localPlace: 'local place',
        serverCampaign: 'cast-local',
        serverPlace: 'local place',
        localSeed: 'server seed',
      },
      'both changes survive and reach the server; the untouched setting takes the server’s value'
    );

    const after = settingsPulls();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(settingsPulls(), after, 'no more tries once a pull succeeded');
  });

  it('the sync line says it tries again by itself', async () => {
    const { describeSyncStatus } = await import('./sync-status');
    const { text } = describeSyncStatus({ pullFailedAt: Date.now() });
    assert.match(
      text,
      /sent to it yet\. Changes stay in this browser\. It tries again by itself, a little less often each time; reload the page to try now\./
    );
  });
});
