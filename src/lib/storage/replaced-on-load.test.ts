import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * Issue #411, part 2: a start that takes the server's copy first (the pull-first mark: after
 * "Reset local data", or after a page that left mid-pull) replaced plain studio-extras fields —
 * the Film progress — that an earlier page in this browser had changed while its pushes were
 * held, and said nothing. Now the keys written while pushes are held are kept by name
 * (held-edits.ts), and the start says which of those the server's copy replaced.
 *
 * The real modules in a stand-in browser. The mark is set directly; Reset is never run.
 */

const server = installSyncTestBrowser();
after(async () => {
  const sync = await import('./auto-storage-sync');
  sync.resetStartupPullRetryForTests();
  server.restore();
});

const LOCAL_CAMPAIGN = {
  version: 1 as const,
  characterId: 'cast-held-411',
  stepIndex: 4,
  updatedAt: 1_700_000_100_000,
};
const SERVER_CAMPAIGN = {
  version: 1 as const,
  characterId: 'cast-server-411',
  stepIndex: 1,
  updatedAt: 1_700_000_000_000,
};

async function modules() {
  const { registerStudioExtrasSection } = await import('../app/studio-extras');
  const { PLAY_STUDIO_EXTRAS_SECTION } = await import('../play/studio-extras');
  registerStudioExtrasSection('play', PLAY_STUDIO_EXTRAS_SECTION);
  return {
    sync: await import('./auto-storage-sync'),
    status: await import('./sync-status'),
    storage: await import('./browser-storage'),
    held: await import('./held-edits'),
    mark: await import('./reset-pull-first'),
    campaign: await import('../play/campaign'),
    extras: await import('../app/studio-extras'),
    labels: await import('../app/studio-extras-labels'),
  };
}

/** The server's copy: its own Film progress, and settings that differ from a fresh browser's. */
function serverCopy(campaign: unknown = SERVER_CAMPAIGN) {
  server.store.clear();
  server.posts.length = 0;
  server.cutOff.clear();
  server.store.set('prompt-history', []);
  server.store.set('comfy-gallery', []);
  server.store.set('gallery-deleted-ids', []);
  server.store.set('studio-extras', {
    updatedAt: 1_700_000_000_000,
    playCampaignState: campaign,
    galleryDensity: 'compact',
    comfyUiSettings: { baseUrl: 'http://server-comfy:8188' },
    appTheme: 'light',
  });
  server.store.set('settings-cache', { shared: {}, tools: {}, updatedAt: 1_700_000_000_000 });
}

/** The next page in the same browser: what it kept in memory is gone, localStorage stays. */
async function nextPage() {
  const { storage, status } = await modules();
  await storage.flushBrowserStorageNow();
  const { markSettingsNotSyncedWithServer } = await import('../settings/push-flush');
  storage.resetBrowserStorageCache();
  status.resetSyncStatus();
  // A page has not pulled until its startup pull says so.
  markSettingsNotSyncedWithServer();
}

async function startAndRead(): Promise<string> {
  const { sync, status } = await modules();
  await sync.autoPullStorageIfEmpty();
  await settleSync();
  return status.describeSyncStatus(status.getSyncStatus()).text;
}

beforeEach(async () => {
  const { sync } = await modules();
  sync.resetStartupPullRetryForTests();
  window.localStorage.clear();
  serverCopy();
  await nextPage();
});

describe("a start that takes the server's copy first says what it replaced (#411)", () => {
  it('(a) a fresh browser, and a browser after a reset: no line', async () => {
    const { mark } = await modules();
    assert.doesNotMatch(await startAndRead(), /On loading/, 'a fresh browser');

    window.localStorage.clear();
    serverCopy();
    await nextPage();
    // What "Reset local data" leaves: the mark, and nothing held from before it.
    mark.markLocalResetPullFirst({ reset: true });
    await nextPage();
    assert.doesNotMatch(await startAndRead(), /On loading/, 'after a reset');
  });

  it('(b) a held Film progress edit the server differs on: the line reads 1, "Film progress"', async () => {
    const { mark, campaign, held } = await modules();
    // An earlier page: its pushes held by the mark, the user moved the Film progress on.
    mark.markLocalResetPullFirst();
    campaign.savePlayCampaignState(LOCAL_CAMPAIGN);
    assert.deepEqual(held.readHeldEdits(), ['play-campaign-v1']);

    await nextPage();
    // The line, then the usual sync state.
    assert.ok(
      (await startAndRead()).startsWith(
        "On loading, the server's copy replaced 1 change this browser hadn't sent: Film progress. "
      )
    );
    const now = campaign.loadPlayCampaignState();
    assert.deepEqual(
      { characterId: now?.characterId, stepIndex: now?.stepIndex },
      { characterId: SERVER_CAMPAIGN.characterId, stepIndex: SERVER_CAMPAIGN.stepIndex },
      "the server's value"
    );
  });

  it('(c) the same edit, equal to the server value: no line', async () => {
    const { mark, campaign } = await modules();
    serverCopy(LOCAL_CAMPAIGN);
    mark.markLocalResetPullFirst();
    campaign.savePlayCampaignState(LOCAL_CAMPAIGN);
    await nextPage();
    assert.doesNotMatch(await startAndRead(), /On loading/);
  });

  it('(d) the mark is set, the list is missing, a field differs: the hedged line', async () => {
    const { campaign, mark } = await modules();
    campaign.savePlayCampaignState(LOCAL_CAMPAIGN);
    // An older build: the mark without a list of held edits.
    window.localStorage.setItem(mark.RESET_PULL_FIRST_KEY, String(Date.now()));
    await nextPage();
    assert.ok(
      (await startAndRead()).startsWith(
        "On loading, this browser took the server's copy of its settings and libraries. Changes an earlier page here hadn't sent may have been replaced. "
      )
    );
  });

  it('(e) the list is cleared after a successful pull, and after a successful retry', async () => {
    const { mark, campaign, held, sync } = await modules();
    mark.markLocalResetPullFirst();
    campaign.savePlayCampaignState(LOCAL_CAMPAIGN);
    await nextPage();
    await startAndRead();
    assert.equal(held.readHeldEdits(), null, 'after a successful pull');
    assert.equal(window.localStorage.getItem(held.HELD_EDITS_KEY), null);

    // A retry: the first try can't read the server, the page edits while held, the retry pulls.
    window.localStorage.clear();
    serverCopy();
    await nextPage();
    sync.resetStartupPullRetryForTests([20]);
    server.cutOff.add('studio-extras');
    server.cutOff.add('settings-cache');
    await startAndRead();
    campaign.savePlayCampaignState(LOCAL_CAMPAIGN);
    // (The pull's own history and Gallery writes are listed too; they feed no plain field.)
    assert.ok(held.readHeldEdits()?.includes('play-campaign-v1'), 'held while the pull failed');
    server.cutOff.clear();
    const deadline = Date.now() + 2000;
    while (held.readHeldEdits() !== null && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(held.readHeldEdits(), null, 'after the retry pulled');
  });

  it('(f) the list holds key names only, never their values', async () => {
    const { mark, campaign, held } = await modules();
    mark.markLocalResetPullFirst();
    campaign.savePlayCampaignState(LOCAL_CAMPAIGN);
    const raw = window.localStorage.getItem(held.HELD_EDITS_KEY) ?? '';
    assert.deepEqual(JSON.parse(raw), ['play-campaign-v1']);
    assert.doesNotMatch(raw, /cast-held-411|stepIndex/);
    // At most HELD_EDITS_MAX names, each once.
    campaign.savePlayCampaignState({ ...LOCAL_CAMPAIGN, stepIndex: 5 });
    for (let i = 0; i < held.HELD_EDITS_MAX + 20; i += 1) held.noteHeldEdit(`key-${i}`);
    const names = held.readHeldEdits()!;
    assert.equal(names.length, held.HELD_EDITS_MAX);
    assert.equal(new Set(names).size, names.length);
  });
});

describe('the key → field map is read off the loaders', () => {
  it('every plain field maps from a key, no key feeds two fields, and every field has a label', async () => {
    const { extras, storage, labels } = await modules();
    const plain = extras.studioExtrasPlainFieldLoaders();
    const keyFields = extras.studioExtrasKeyFields();
    // Kept in raw localStorage by its own module (not through browser-storage), so never held.
    const rawOnly = new Set(['poseLibrary']);
    const readers = new Map<string, string[]>();
    for (const [field, load] of Object.entries(plain)) {
      const keys = storage.traceBrowserReads(load).keys;
      if (!rawOnly.has(field)) assert.ok(keys.length > 0, `${field} reads a key`);
      for (const key of keys) readers.set(key, [...(readers.get(key) ?? []), field]);
      for (const key of keys) assert.equal(keyFields.get(key), field, `${key} → ${field}`);
      assert.ok(labels.STUDIO_EXTRAS_FIELD_LABELS[field], `${field} has a label`);
    }
    for (const [key, fields] of readers) assert.equal(fields.length, 1, `${key}: ${fields}`);
    for (const field of keyFields.values()) assert.ok(field in plain, field);
    // The record lists are merged record by record, never replaced: not in the map.
    for (const field of ['characters', 'roleplayLibrary', 'dressPlates', 'dayTemplates'])
      assert.ok(!(field in plain), field);
    assert.equal(keyFields.get('play-campaign-v1'), 'playCampaignState');
  });
});
