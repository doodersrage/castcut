import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  syncNamespaceToServer,
  pullNamespaceFromServer,
  pullNamespaceFromServerResult,
  resetServerStorageFingerprints,
  resetStoragePushBackoff,
  serverStorageStatus,
  storageFingerprint,
} from './sync';
import { SYNC_STORAGE_NAMESPACES } from './namespaces';
import { describeSyncStatus, getSyncStatus, resetSyncStatus } from './sync-status';

type FetchCall = { url: string; init?: RequestInit };

function installFetchStub(impl: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    return impl(url, init);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as Response;
}

describe('storage-sync', () => {
  beforeEach(() => resetServerStorageFingerprints());

  describe('upload dedupe', () => {
    it('skips pushing back what was just pulled', async () => {
      const gallery = [{ id: 'g1', prompt: 'a' }];
      const stub = installFetchStub((_url, init) =>
        init?.method === 'PUT' ? jsonResponse({ data: gallery }) : jsonResponse({})
      );
      try {
        await pullNamespaceFromServer('comfy-gallery');
        assert.equal(await syncNamespaceToServer('comfy-gallery', [{ id: 'g1', prompt: 'a' }]), true);
        assert.equal(stub.calls.filter(call => call.init?.method === 'POST').length, 0);
        await syncNamespaceToServer('comfy-gallery', [{ id: 'g1', prompt: 'b' }]);
        assert.equal(stub.calls.filter(call => call.init?.method === 'POST').length, 1);
      } finally {
        stub.restore();
      }
    });

    it('ignores gallery order and a bare updatedAt re-stamp', () => {
      assert.equal(
        storageFingerprint('comfy-gallery', [{ id: 'a' }, { id: 'b' }]),
        storageFingerprint('comfy-gallery', [{ id: 'b' }, { id: 'a' }])
      );
      assert.notEqual(
        storageFingerprint('prompt-history', [{ id: 'a' }, { id: 'b' }]),
        storageFingerprint('prompt-history', [{ id: 'b' }, { id: 'a' }])
      );
      assert.equal(
        storageFingerprint('studio-extras', { updatedAt: 1, characters: [] }),
        storageFingerprint('studio-extras', { updatedAt: 2, characters: [] })
      );
      assert.notEqual(
        storageFingerprint('studio-extras', { updatedAt: 1, characters: [] }),
        storageFingerprint('studio-extras', { updatedAt: 1, characters: [{ id: 'c' }] })
      );
    });

    it('skips a repeat push, but not after a failed one', async () => {
      let ok = false;
      const stub = installFetchStub(() => jsonResponse({}, ok));
      try {
        await syncNamespaceToServer('settings-cache', { a: 1 });
        ok = true;
        await syncNamespaceToServer('settings-cache', { a: 1 });
        await syncNamespaceToServer('settings-cache', { a: 1 });
        assert.equal(stub.calls.length, 2);
      } finally {
        stub.restore();
      }
    });

    it('an empty server namespace does not count as matching', async () => {
      const stub = installFetchStub((_url, init) =>
        init?.method === 'PUT' ? jsonResponse({ data: null }) : jsonResponse({})
      );
      try {
        await pullNamespaceFromServerResult('studio-extras');
        await syncNamespaceToServer('studio-extras', null);
        assert.equal(stub.calls.filter(call => call.init?.method === 'POST').length, 1);
      } finally {
        stub.restore();
      }
    });
  });

  describe('syncNamespaceToServer', () => {
    it('POSTs the namespace and data, returning true when ok', async () => {
      const stub = installFetchStub(() => jsonResponse({}));
      try {
        const result = await syncNamespaceToServer('prompt-history', { a: 1 });
        assert.equal(result, true);
        assert.equal(stub.calls.length, 1);
        assert.equal(stub.calls[0]!.url, '/api/storage');
        assert.equal(stub.calls[0]!.init?.method, 'POST');
        assert.equal(
          stub.calls[0]!.init?.body,
          JSON.stringify({ namespace: 'prompt-history', data: { a: 1 } })
        );
      } finally {
        stub.restore();
      }
    });

    it('returns false when the response is not ok', async () => {
      const stub = installFetchStub(() => jsonResponse({}, false));
      try {
        const result = await syncNamespaceToServer('prompt-history', {});
        assert.equal(result, false);
      } finally {
        stub.restore();
      }
    });

    it('returns false when fetch throws', async () => {
      const stub = installFetchStub(() => {
        throw new Error('offline');
      });
      try {
        const result = await syncNamespaceToServer('prompt-history', {});
        assert.equal(result, false);
      } finally {
        stub.restore();
      }
    });
  });

  describe('pullNamespaceFromServer', () => {
    it('PUTs to the namespace query param and returns the parsed data', async () => {
      const stub = installFetchStub(() => jsonResponse({ data: { hello: 'world' } }));
      try {
        const result = await pullNamespaceFromServer('comfy-gallery');
        assert.deepEqual(result, { hello: 'world' });
        assert.equal(stub.calls[0]!.url, '/api/storage?namespace=comfy-gallery');
        assert.equal(stub.calls[0]!.init?.method, 'PUT');
      } finally {
        stub.restore();
      }
    });

    it('returns null when the response is not ok', async () => {
      const stub = installFetchStub(() => jsonResponse({}, false));
      try {
        const result = await pullNamespaceFromServer('comfy-gallery');
        assert.equal(result, null);
      } finally {
        stub.restore();
      }
    });

    it('returns null when the payload has no data field', async () => {
      const stub = installFetchStub(() => jsonResponse({}));
      try {
        const result = await pullNamespaceFromServer('comfy-gallery');
        assert.equal(result, null);
      } finally {
        stub.restore();
      }
    });

    it('returns null when fetch throws', async () => {
      const stub = installFetchStub(() => {
        throw new Error('offline');
      });
      try {
        const result = await pullNamespaceFromServer('comfy-gallery');
        assert.equal(result, null);
      } finally {
        stub.restore();
      }
    });

    it('URL-encodes the namespace in the query string', async () => {
      const stub = installFetchStub(() => jsonResponse({ data: null }));
      try {
        await pullNamespaceFromServer('gallery-deleted-ids');
        assert.equal(stub.calls[0]!.url, '/api/storage?namespace=gallery-deleted-ids');
      } finally {
        stub.restore();
      }
    });
  });

  // R3: credentials typed in Settings stay in this browser (settings/secret-fields.ts).
  describe('credentials', () => {
    const local = {
      shared: { sessionFalApiKey: 'fal-mine', sessionLlmApiKey: 'llm-mine', expandWildcards: false },
      tools: {},
    };

    it('pushes settings and studio-extras without them', async () => {
      const stub = installFetchStub(() => jsonResponse({}));
      try {
        await syncNamespaceToServer('settings-cache', local);
        await syncNamespaceToServer('studio-extras', {
          updatedAt: 1,
          webhookSettings: { enabled: true, url: 'https://hooks.example/x', secret: 'hook-mine' },
        });
        const bodies = stub.calls.map(call => String(call.init?.body));
        assert.equal(bodies.length, 2);
        for (const secret of ['fal-mine', 'llm-mine', 'hook-mine']) {
          assert.ok(!bodies.some(body => body.includes(secret)), secret);
        }
        assert.ok(bodies[0]!.includes('expandWildcards'), 'the rest still goes');
        assert.equal(local.shared.sessionFalApiKey, 'fal-mine', 'the local copy keeps them');
      } finally {
        stub.restore();
      }
    });

    it("reads a server copy that still holds keys as if it had none, then pushes over it", async () => {
      const server = { shared: { sessionFalApiKey: 'fal-old', expandWildcards: false }, tools: {} };
      const stub = installFetchStub((_url, init) =>
        init?.method === 'PUT' ? jsonResponse({ data: server }) : jsonResponse({})
      );
      try {
        const pulled = await pullNamespaceFromServer<typeof server>('settings-cache');
        assert.equal(JSON.stringify(pulled).includes('fal-old'), false);
        // The same settings without the key: the server's copy differs, so it is replaced.
        await syncNamespaceToServer('settings-cache', { shared: { expandWildcards: false }, tools: {} });
        const posts = stub.calls.filter(call => call.init?.method === 'POST');
        assert.equal(posts.length, 1);
        assert.equal(String(posts[0]!.init?.body).includes('fal-old'), false);
      } finally {
        stub.restore();
      }
    });

    it("asks the server for its copy by the keyless fingerprint, and skips a repeat push", async () => {
      const stub = installFetchStub((_url, init) =>
        init?.method === 'PUT' ? jsonResponse({ unchanged: true }) : jsonResponse({})
      );
      try {
        const keyless = { shared: { expandWildcards: false }, tools: {} };
        const pulled = await pullNamespaceFromServer('settings-cache', local);
        assert.ok(
          stub.calls[0]!.url.includes(
            encodeURIComponent(storageFingerprint('settings-cache', keyless))
          )
        );
        assert.equal(JSON.stringify(pulled).includes('fal-mine'), false);
        await syncNamespaceToServer('settings-cache', local);
        assert.equal(stub.calls.filter(call => call.init?.method === 'POST').length, 0);
      } finally {
        stub.restore();
      }
    });
  });

  describe('serverStorageStatus', () => {
    it('always reports disabled with the full sync namespace list', () => {
      const status = serverStorageStatus();
      assert.equal(status.enabled, false);
      assert.deepEqual(status.namespaces, [...SYNC_STORAGE_NAMESPACES]);
    });
  });

  describe('the adult check record could not be read (503 adultRegisterUnreadable)', () => {
    it('pushes that namespace again about once a minute, and the status line says why', async () => {
      resetStoragePushBackoff();
      resetSyncStatus();
      let now = 1_000_000;
      const clock = () => now;
      // The Gallery push is refused; settings save as usual.
      const stub = installFetchStub((_url, init) =>
        String(init?.body ?? '').includes('"comfy-gallery"')
          ? ({
              ok: false,
              status: 503,
              json: async () => ({ error: 'x', adultRegisterUnreadable: true }),
            } as Response)
          : ({ ok: true, status: 200, json: async () => ({}) } as Response)
      );
      try {
        const posts = () => stub.calls.filter(call => call.init?.method === 'POST').length;
        assert.equal(await syncNamespaceToServer('comfy-gallery', [{ id: 'g1' }], clock), false);
        assert.equal(posts(), 1);
        // Edits meanwhile: not sent again inside the minute.
        now += 20_000;
        assert.equal(await syncNamespaceToServer('comfy-gallery', [{ id: 'g2' }], clock), false);
        now += 30_000;
        assert.equal(await syncNamespaceToServer('comfy-gallery', [{ id: 'g3' }], clock), false);
        assert.equal(posts(), 1);
        // Other namespaces are not held back.
        await syncNamespaceToServer('settings-cache', { a: 1 }, clock);
        assert.equal(posts(), 2);
        now += 11_000;
        await syncNamespaceToServer('comfy-gallery', [{ id: 'g4' }], clock);
        assert.equal(posts(), 3);
        const line = describeSyncStatus(getSyncStatus(), now);
        assert.equal(line.tone, 'error');
        assert.match(line.text, /couldn't save the gallery.*the adult check record could not be read/);
        assert.match(line.text, /about once a minute/);
      } finally {
        stub.restore();
        resetStoragePushBackoff();
        resetSyncStatus();
      }
    });
  });
});
