/**
 * #606: GET /api/comfyui/castcut-nodes?counts=1 returns only { appFallbacks } and never asks
 * ComfyUI for object_info, health, queue, or stats.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

let reportCalls = 0;
mock.module('@/lib/castcut/nodes-setup-server', {
  namedExports: {
    readCastcutNodesReport: async () => {
      reportCalls += 1;
      throw new Error('should not contact ComfyUI for counts=1');
    },
    installCastcutNodesWithManager: async () => ({ ok: false, code: 'no_manager', message: '' }),
  },
});

mock.module('@/lib/castcut/routes-server', {
  namedExports: {
    castcutFallbackCounts: () => ({ pose: 3 }),
  },
});

describe('GET /api/comfyui/castcut-nodes?counts=1 (#606)', () => {
  it('returns only appFallbacks and makes no request to ComfyUI', async () => {
    const { GET } = await import('./route');
    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('unexpected fetch');
    }) as typeof fetch;
    try {
      const response = await GET(new Request('http://localhost/api/comfyui/castcut-nodes?counts=1'));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { appFallbacks: { pose: 3 } });
      assert.equal(reportCalls, 0);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
