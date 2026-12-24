/**
 * Asked before the browser's saved work has loaded (#691): its own places (seasons) read as none
 * then, so the answer must wait, not say "whole" without them.
 */
import assert from 'node:assert/strict';
import { after, it, mock } from 'node:test';

let release = () => {};
const loading = new Promise<void>(resolve => (release = resolve));
mock.module('../app/db', {
  namedExports: {
    appDb: { kv: { get: () => loading, toArray: async () => [], bulkPut: async () => {} } },
  },
});

const g = globalThis as unknown as Record<string, unknown>;
const saved = { window: g.window, fetch: g.fetch };
after(() => Object.assign(g, saved));

it('waits for this browser’s own places before it answers', async () => {
  const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, length: 0 };
  g.window = {
    localStorage,
    sessionStorage: localStorage,
    addEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  g.fetch = async () => Response.json({ available: true, complete: true, records: [] });
  const { isBrowserStorageReady, resetBrowserStorageCache } =
    await import('../storage/browser-storage');
  const { refreshGalleryUsage, registerGalleryLocalUsageSource } = await import('./usage-client');
  resetBrowserStorageCache();
  registerGalleryLocalUsageSource(() =>
    isBrowserStorageReady()
      ? [{ kind: 'reference', label: 'Season 1, episode 1', refs: ['job-still'] }]
      : []
  );
  const asked = refreshGalleryUsage();
  await new Promise(resolve => setTimeout(resolve, 50));
  release();
  const answer = await asked;
  assert.deepEqual(answer.status === 'ready' && answer.records.map(use => use.label), [
    'Season 1, episode 1',
  ]);
});
