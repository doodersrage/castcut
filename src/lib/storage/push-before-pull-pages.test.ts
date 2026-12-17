import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * Issue #402: a page that left before its startup pull finished, and the next page pushed an
 * empty Film campaign (`playCampaignState: null`) to the server, seen once in an e2e run.
 *
 * The real sync modules, in a stand-in browser with a stand-in server that holds this user's
 * work: prompt history, a Gallery entry, and a Film campaign in studio-extras.
 *
 * Page A starts on an empty browser, so its startup sync takes the "nothing here yet" path: it
 * pulls history and the Gallery into this browser, and the page leaves before the studio-extras
 * and settings pulls come back. Page B then starts on the same browser. Its history and Gallery
 * are no longer empty, so before the fix it took the "this browser has its own work" path: it
 * merged only the record lists of studio-extras (not the Film campaign) and pushed its own copy,
 * with no campaign, over the server's.
 */

const server = installSyncTestBrowser();
after(() => server.restore());

const CAMPAIGN = {
  version: 1,
  characterId: 'cast-402',
  stepIndex: 2,
  updatedAt: 1_700_000_000_000,
};

server.store.set('prompt-history', [
  { id: 'h-402', prompt: 'a kept prompt', timestamp: 1_700_000_000_000, tool: 'prompt' },
]);
server.store.set('comfy-gallery', [
  {
    id: 'g-402',
    promptId: 'p-402',
    prompt: 'a kept still',
    comfyUrl: 'http://127.0.0.1:27942',
    status: 'completed',
    queuedAt: 1_700_000_000_000,
    completedAt: 1_700_000_000_001,
    images: [],
  },
]);
server.store.set('gallery-deleted-ids', []);
server.store.set('studio-extras', {
  updatedAt: 1_700_000_000_000,
  playCampaignState: CAMPAIGN,
});
server.store.set('settings-cache', { shared: {}, tools: {}, updatedAt: 1_700_000_000_000 });

describe('a page that left before its startup pull finished (#402)', () => {
  it('pushes nothing, and the next page does not push an unpulled empty Film campaign', async () => {
    const { registerStudioExtrasSection } = await import('../app/studio-extras');
    const { PLAY_STUDIO_EXTRAS_SECTION } = await import('../play/studio-extras');
    const { loadPlayCampaignState } = await import('../play/campaign');
    registerStudioExtrasSection('play', PLAY_STUDIO_EXTRAS_SECTION);
    const { autoPullStorageIfEmpty, flushAutoPushStorage } = await import('./auto-storage-sync');
    const { loadComfyGallery } = await import('../gallery/comfyui-gallery');
    const { saveUserTemplates } = await import('../user/templates');

    // This browser has some work of its own already (a prompt template), as a browser used before
    // usually does — so its studio-extras don't look empty to the startup sync.
    saveUserTemplates([
      { id: 't-402', name: 'Mine', template: 'a {subject}', createdAt: 1 } as never,
    ]);

    // Page A: the studio-extras and settings pulls never come back (the page has gone).
    server.cutOff.add('studio-extras');
    server.cutOff.add('settings-cache');
    await autoPullStorageIfEmpty();
    flushAutoPushStorage();
    server.dispatch('pagehide');
    await settleSync();
    assert.equal(loadComfyGallery().length, 1, 'page A had pulled the Gallery into this browser');
    assert.deepEqual([...server.posts], [], 'page A pushed nothing');

    // Page B, same browser, the server reachable.
    server.cutOff.clear();
    await autoPullStorageIfEmpty();
    flushAutoPushStorage();
    server.dispatch('pagehide');
    await settleSync();

    const extrasPushes = server.posts.filter(post => post.namespace === 'studio-extras');
    const film = (state: unknown) => {
      const campaign = state as { characterId?: string; stepIndex?: number } | null | undefined;
      return campaign ? `${campaign.characterId} step ${campaign.stepIndex}` : null;
    };
    assert.deepEqual(
      {
        serverCampaign: film(
          (server.store.get('studio-extras') as { playCampaignState?: unknown }).playCampaignState
        ),
        pushedCampaigns: extrasPushes.map(post =>
          film((post.data as { playCampaignState?: unknown }).playCampaignState)
        ),
        localCampaign: film(loadPlayCampaignState()),
      },
      {
        serverCampaign: 'cast-402 step 2',
        pushedCampaigns: extrasPushes.map(() => 'cast-402 step 2'),
        localCampaign: 'cast-402 step 2',
      },
      'the server keeps its Film campaign, and page B takes it'
    );
  });
});
