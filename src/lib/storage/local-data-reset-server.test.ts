import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

/**
 * "Reset local data" clears this browser only (2026-12-15). It used to record every local Gallery
 * id as deleted and send the list to the server, which deleted those entries and their media; and
 * its writes to synced keys (the Film campaign, Play metrics) scheduled a push that replaced the
 * server's settings, Film progress and ComfyUI settings with the cleared copies.
 *
 * The real modules, in a stand-in browser: a page that has pulled from the server (so it would
 * push), with a Gallery entry, resets; then the page is hidden (the page-exit flush). Nothing is
 * posted to /api/storage and no deletion is recorded.
 */

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

const listeners = new Map<string, Array<(event: Event) => void>>();
const realFetch = globalThis.fetch;
// No other tabs (tab-sync.ts): Node's BroadcastChannel would keep the test process running.
const realBroadcastChannel = globalThis.BroadcastChannel;
Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
const posts: Array<{ url: string; namespace?: string }> = [];

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    location: { pathname: '/settings', search: '?tab=data', href: 'http://test/settings' },
    addEventListener(type: string, listener: (event: Event) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener() {},
    dispatchEvent(event: Event) {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
      return true;
    },
    setTimeout,
    clearTimeout,
  },
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
});
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if ((init?.method ?? 'GET').toUpperCase() === 'POST' && url.startsWith('/api/storage')) {
    let namespace: string | undefined;
    try {
      namespace = (JSON.parse(String(init?.body)) as { namespace?: string }).namespace;
    } catch {
      // not JSON
    }
    posts.push({ url, namespace });
  }
  const body = url.startsWith('/api/health') ? { storage: { enabled: true } } : { ok: true };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;

after(() => {
  globalThis.fetch = realFetch;
  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: realBroadcastChannel,
  });
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
});

/** Let dynamic imports and the promises they start finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 20));
}

describe('Reset local data sends nothing to the server', () => {
  it('records no Gallery deletions and makes no /api/storage POST, then or as the page hides', async () => {
    const { setGalleryCache } = await import('../gallery/db-store');
    const { loadComfyGallery } = await import('../gallery/comfyui-gallery');
    const { loadGalleryDeletedIds } = await import('../gallery/deleted-ids');
    const { markSettingsSyncedWithServer } = await import('../settings/push-flush');
    const { writeBrowserValue } = await import('./browser-storage');
    const { flushAutoPushStorage } = await import('./auto-storage-sync');
    const { clearAllLocalPromptData, registerLocalDataReset } = await import('./local-data-reset');

    // A feature's reset that writes a synced key, as Play's does (play/features.ts: the Film
    // campaign and Play metrics).
    registerLocalDataReset('test-play', {
      keys: ['play-campaign-v1'],
      clear: () => writeBrowserValue('play-campaign-v1', null),
    });
    setGalleryCache([
      {
        id: 'reset-entry-1',
        promptId: 'reset-prompt-1',
        prompt: 'a kept still',
        comfyUrl: 'http://127.0.0.1:27942',
        status: 'completed',
        queuedAt: 1,
        images: [],
      },
    ]);
    assert.equal(loadComfyGallery().length, 1);
    // This page has pulled from the server: from here on, its edits are pushed.
    markSettingsSyncedWithServer();

    clearAllLocalPromptData();
    await settle();
    // The page is hidden or closed: the page-exit flush.
    flushAutoPushStorage();
    window.dispatchEvent(new Event('pagehide'));
    await settle();

    assert.equal(loadComfyGallery().length, 0, 'this browser’s Gallery is cleared');
    // Both at once, so a failure shows each.
    assert.deepEqual(
      { deletionsRecorded: loadGalleryDeletedIds(), storagePosts: posts },
      { deletionsRecorded: [], storagePosts: [] },
      'no deletion is recorded and nothing is posted to /api/storage'
    );
    // The next start takes the server's copy first (reset-pull-first.ts).
    const { isLocalResetPullFirst } = await import('./reset-pull-first');
    assert.equal(isLocalResetPullFirst(), true, 'the next start pulls first');
  });
});
