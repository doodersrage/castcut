import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { StorageViewer } from './usage';

// Who is asking, as the session or token would decide it (usage-viewer-server.ts), set per test.
let viewer: StorageViewer | null = null;
mock.module('./usage-viewer-server', {
  namedExports: { storageViewerOf: () => viewer },
});

// Nothing may be previewed or cleared for a refused requester: these record any call.
const calls: string[] = [];
mock.module('./cache-clear-server', {
  namedExports: {
    previewCacheClear: async () => {
      calls.push('preview');
      return [];
    },
  },
});
mock.module('./cache-clear-job-server', {
  namedExports: {
    currentStorageClearJob: () => {
      calls.push('current');
      return null;
    },
    defaultCacheClearDeps: () => ({}),
    startStorageClear: () => {
      calls.push('clear');
      return { id: 'job', status: 'queued' };
    },
  },
});
mock.module('../film/cut-render-queue-server', {
  namedExports: {
    cutRenderQueue: () => ({ pastWeek: () => [], clearPastWeek: () => 0 }),
  },
});

// The owner's rule: clearing the install's caches is the admin's (or the local user's with
// sign-in off). PROMPT_API_TOKEN on its own may not clear, whatever the body says.
describe('/api/storage/clear: who may clear', async () => {
  const { GET, POST } = await import('../../app/api/storage/clear/route');
  const post = (body: unknown) =>
    POST(
      new Request('http://castcut.test/api/storage/clear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    );

  beforeEach(() => {
    calls.length = 0;
  });

  it('refuses the operator token: 403 on preview and clear, canClear false, nothing run', async () => {
    viewer = { kind: 'operator' };
    assert.equal((await post({ action: 'preview' })).status, 403);
    assert.equal(
      (await post({ action: 'clear', caches: ['film-cache'], admin: true, role: 'admin' })).status,
      403
    );
    const state = (await (await GET(new Request('http://castcut.test/api/storage/clear'))).json()) as {
      canClear: boolean;
      job: unknown;
    };
    assert.deepEqual(state, { canClear: false, job: null });
    assert.deepEqual(calls, []);
  });

  it('refuses an account that is not an admin', async () => {
    viewer = { kind: 'user', id: 'b', admin: false };
    assert.equal((await post({ action: 'clear', caches: ['film-cache'] })).status, 403);
    assert.deepEqual(calls, []);
  });

  it('refuses no one at all with 401', async () => {
    viewer = null;
    assert.equal((await post({ action: 'clear', caches: ['film-cache'] })).status, 401);
    assert.deepEqual(calls, []);
  });

  it('lets an admin clear', async () => {
    viewer = { kind: 'user', id: 'a', admin: true };
    const response = await post({ action: 'clear', caches: ['film-cache'] });
    assert.equal(response.status, 200);
    assert.deepEqual(calls, ['clear']);
  });

  it('lets the local user clear (sign-in off)', async () => {
    viewer = { kind: 'local' };
    assert.equal((await post({ action: 'preview' })).status, 200);
    assert.deepEqual(calls, ['preview']);
  });
});
