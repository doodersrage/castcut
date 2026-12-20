import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * #410 review, the other startup path (this browser has its own Gallery): only the deletion-list
 * pull fails. Before, settings and studio-extras alone opened the gate and the push after it sent
 * this browser's shorter deletion list, which replaces the server's. No deletion list is posted.
 */

const server = installSyncTestBrowser();
after(() => server.restore());

const SERVER_DELETIONS = ['deleted-elsewhere-1', 'deleted-elsewhere-2'];

const entry = (id: string) => ({
  id,
  promptId: `p-${id}`,
  prompt: 'a still',
  comfyUrl: 'http://127.0.0.1:27942',
  status: 'completed' as const,
  queuedAt: 1_700_000_000_000,
  completedAt: 1_700_000_000_001,
  images: [],
});

server.store.set('gallery-deleted-ids', [...SERVER_DELETIONS]);
server.store.set('comfy-gallery', [entry('on-server')]);
server.store.set('studio-extras', { updatedAt: 1_700_000_000_000 });
server.store.set('settings-cache', { shared: {}, tools: {}, updatedAt: 1_700_000_000_000 });
server.cutOff.add('gallery-deleted-ids');

describe('the deletion-list pull failed: the page has not pulled (#410 review)', () => {
  it('browser with its own Gallery: posts no deletion list', async () => {
    const { setGalleryCache } = await import('../gallery/db-store');
    const { saveGalleryDeletedIds } = await import('../gallery/deleted-ids');
    const { autoPullStorageIfEmpty, flushAutoPushStorage, scheduleAutoPushStorage } = await import(
      './auto-storage-sync'
    );
    setGalleryCache([entry('mine')]);
    saveGalleryDeletedIds(['deleted-here']);
    await autoPullStorageIfEmpty();
    await settleSync();
    scheduleAutoPushStorage();
    flushAutoPushStorage();
    server.dispatch('pagehide');
    await settleSync();
    assert.deepEqual(
      {
        deletionListsPosted: server.posts.filter(post => post.namespace === 'gallery-deleted-ids'),
        serverList: server.store.get('gallery-deleted-ids'),
      },
      { deletionListsPosted: [], serverList: SERVER_DELETIONS }
    );
  });
});
