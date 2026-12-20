import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * Issue #402, widened to the Gallery: a page pushes nothing durable until it has pulled from the
 * server once, and a page whose startup pull failed pushes nothing either.
 *
 * The settings / studio-extras pushes (the debounced push, the page-exit flush) already waited for
 * the pull. The Gallery's own pushes did not: a render finishing (pushGallerySnapshotToServer) or a
 * deletion (pushGalleryDeletionsToServer) sent this browser's Gallery and its deletion list
 * straight away — so a stale browser put deleted entries back on the server (the server's Gallery
 * write is an upsert), or replaced the server's longer deletion list with its shorter one (that
 * write replaces the list).
 *
 * The real modules, in a stand-in browser, with a server whose pulls fail: this page never pulls.
 */

const server = installSyncTestBrowser();
after(() => server.restore());

server.store.set('gallery-deleted-ids', ['deleted-on-another-device']);
server.cutOff.add('settings-cache');
server.cutOff.add('studio-extras');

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

describe('a page that has not pulled from the server pushes nothing (#402)', () => {
  it('sends no Gallery snapshot and no deletion list, then or as the page hides', async () => {
    const { setGalleryCache } = await import('../gallery/db-store');
    const { removeComfyGalleryEntry } = await import('../gallery/comfyui-gallery');
    const { pushGallerySnapshotToServer, pushGalleryDeletionsToServer } = await import(
      '../gallery/server-sync'
    );
    const { autoPullStorageIfEmpty, flushAutoPushStorage } = await import('./auto-storage-sync');

    // This browser's (stale) Gallery: one entry another device has since deleted.
    setGalleryCache([entry('deleted-on-another-device'), entry('kept')]);
    // The startup pull: the server can't be read.
    await autoPullStorageIfEmpty();

    // A render finishes; then the user deletes an entry; then the page is hidden.
    await pushGallerySnapshotToServer();
    await pushGalleryDeletionsToServer([entry('kept')], ['local-delete']);
    removeComfyGalleryEntry('kept', { trash: true });
    await settleSync();
    flushAutoPushStorage();
    server.dispatch('pagehide');
    await settleSync();

    assert.deepEqual(
      {
        posted: server.posts.map(post => post.namespace),
        serverDeletionList: server.store.get('gallery-deleted-ids'),
      },
      { posted: [], serverDeletionList: ['deleted-on-another-device'] },
      'nothing is posted to /api/storage; the server keeps its deletion list'
    );
  });

  it('says so in the sync status line', async () => {
    const { describeSyncStatus, getSyncStatus } = await import('./sync-status');
    const { text, tone } = describeSyncStatus(getSyncStatus());
    assert.equal(tone, 'error');
    assert.match(text, /couldn't load the server's copy/i);
    assert.match(text, /nothing from this browser is sent/i);
  });

  it('sends the held-back deletions once a pull succeeds, merged with the server’s list', async () => {
    const { autoPullStorageIfEmpty, flushAutoPushStorage } = await import('./auto-storage-sync');
    const { describeSyncStatus, getSyncStatus } = await import('./sync-status');
    server.cutOff.clear();
    await autoPullStorageIfEmpty();
    await settleSync();
    flushAutoPushStorage();
    await settleSync();

    const deletionLists = server.posts
      .filter(post => post.namespace === 'gallery-deleted-ids')
      .map(post => post.data as string[]);
    assert.ok(deletionLists.length > 0, 'the deletion list is sent after the pull');
    for (const list of deletionLists) {
      assert.ok(list.includes('deleted-on-another-device'), 'never shorter than the server’s');
    }
    assert.ok(
      (server.store.get('gallery-deleted-ids') as string[]).includes('kept'),
      'this page’s deletion reaches the server'
    );
    assert.notEqual(describeSyncStatus(getSyncStatus()).tone, 'error');
  });
});
