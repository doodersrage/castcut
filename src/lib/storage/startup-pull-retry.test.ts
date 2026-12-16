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
  it('tries again while the server is unreachable, then pulls once it is back', async () => {
    const sync = await import('./auto-storage-sync');
    const { describeSyncStatus, getSyncStatus } = await import('./sync-status');
    (sync as { resetStartupPullRetryForTests?: (delays: number[]) => void })
      .resetStartupPullRetryForTests?.([20, 40]);

    await sync.autoPullStorageIfEmpty();
    assert.equal(describeSyncStatus(getSyncStatus()).tone, 'error');
    const first = settingsPulls();

    // Still unreachable: it tries again (twice), and still says it couldn't load the copy.
    assert.ok(await waitFor(() => settingsPulls() >= first + 2), 'the pull is tried again');
    assert.equal(describeSyncStatus(getSyncStatus()).tone, 'error');

    // The server is back: the next try pulls, and the page stops saying so.
    server.cutOff.clear();
    assert.ok(
      await waitFor(() => describeSyncStatus(getSyncStatus()).tone !== 'error'),
      'a later try pulls, without a reload'
    );
    await settleSync();
    const after = settingsPulls();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(settingsPulls(), after, 'no more tries once a pull succeeded');
  });

  it('the sync line says it tries again on its own', async () => {
    const { describeSyncStatus } = await import('./sync-status');
    const { text } = describeSyncStatus({ pullFailedAt: Date.now() });
    assert.match(text, /tries again on its own, waiting longer each time/);
  });
});
