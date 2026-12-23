/**
 * #771: taking the server's Gallery in a merge sends nothing, so "too big" about the copy it
 * replaced stayed until the next edit. The merge now schedules a push, which measures again.
 */
import assert from 'node:assert/strict';
import { after, before, it, mock } from 'node:test';
import { installSyncTestBrowser, settleSync, type SyncTestServer } from './sync-test-browser';

let server: SyncTestServer;
before(async () => {
  server = installSyncTestBrowser();
  // As in a browser: the Gallery goes to IndexedDB, which schedules no push. Without IndexedDB (here)
  // it goes to a synced localStorage key, which does.
  const store = await import('../gallery/db-store');
  mock.module('../gallery/db-store', {
    namedExports: { ...store, persistGalleryCache: async () => {} },
  });
});
after(() => server.restore());

it('choosing the server’s Gallery ends a "too big" about this browser’s', async () => {
  const { markSettingsSyncedWithServer } = await import('../settings/push-flush');
  const sync = await import('./auto-storage-sync');
  const status = await import('./sync-status');
  const take = { id: 'g1', prompt: 'a', status: 'completed', queuedAt: 1, images: [] };
  server.store.set('comfy-gallery', [take]);
  markSettingsSyncedWithServer();
  status.noteSyncPush('comfy-gallery', false, 1_000, 'too-big', 90 * 1024 * 1024);
  assert.match(status.describeSyncStatus(status.getSyncStatus()).text, /gallery is too big/);

  // The other records keep this browser's copy: merging the deletion list writes it, and that
  // write schedules a push of its own.
  await sync.applyStorageMerge({
    'comfy-gallery': 'server',
    'gallery-deleted-ids': 'local',
    'studio-extras': 'local',
  });
  await settleSync();
  assert.equal(status.getSyncStatus().pending, true, 'a push is scheduled');
  sync.flushAutoPushStorage();
  await settleSync();
  sync.cancelScheduledAutoPush();
  assert.doesNotMatch(status.describeSyncStatus(status.getSyncStatus()).text, /too big/);
});
