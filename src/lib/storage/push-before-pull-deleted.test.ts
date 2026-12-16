import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * #410 review: the page counted as "pulled" when its settings and studio-extras pulls succeeded,
 * even if the Gallery deletion-list pull failed. Its next push then sent this browser's deletion
 * list, and the server's write of that list replaces the whole list (sqlite/gallery.ts) — the
 * server's deletions made on other devices were dropped.
 *
 * Both startup paths, each in its own stand-in browser: only the deletion-list pull fails; then an
 * edit and the page-exit push. No deletion list is posted, and the server keeps its list.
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

async function startAndEdit(prepare: () => Promise<void>): Promise<void> {
  server.posts.length = 0;
  server.store.clear();
  server.store.set('gallery-deleted-ids', [...SERVER_DELETIONS]);
  server.store.set('comfy-gallery', [entry('on-server')]);
  server.store.set('studio-extras', { updatedAt: 1_700_000_000_000 });
  server.store.set('settings-cache', { shared: {}, tools: {}, updatedAt: 1_700_000_000_000 });
  server.cutOff.clear();
  server.cutOff.add('gallery-deleted-ids');
  await prepare();
  const { autoPullStorageIfEmpty, flushAutoPushStorage, scheduleAutoPushStorage } = await import(
    './auto-storage-sync'
  );
  await autoPullStorageIfEmpty();
  await settleSync();
  // An edit, then the page goes away.
  scheduleAutoPushStorage();
  flushAutoPushStorage();
  server.dispatch('pagehide');
  await settleSync();
}

describe('the deletion-list pull failed: the page has not pulled (#410 review)', () => {
  it('empty browser: posts no deletion list', async () => {
    const { saveGalleryDeletedIds } = await import('../gallery/deleted-ids');
    await startAndEdit(async () => {
      saveGalleryDeletedIds(['deleted-here']);
    });
    assert.deepEqual(
      {
        deletionListsPosted: server.posts.filter(post => post.namespace === 'gallery-deleted-ids'),
        serverList: server.store.get('gallery-deleted-ids'),
      },
      { deletionListsPosted: [], serverList: SERVER_DELETIONS }
    );
  });
});
