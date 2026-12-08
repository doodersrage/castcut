/**
 * The address checked is the address fetched (2026-12-08). A name is looked up once; every
 * address it answers is checked and the connection goes to the checked one, so a name that
 * answers a public address to the check and a private one to the fetch (DNS rebinding) never
 * reaches the private one. Webhook dispatch and app-path fetches use it; the Host header never
 * decides where the server fetches its own paths.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import {
  nodePinnedTransport,
  pinnedFetch,
  setHostLookupForTests,
  setPinnedTransportForTests,
} from './url-safety-server';
import { ownPathUrl, serverOwnOrigin } from './own-origin';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
type Route = (request: Request) => Promise<Response>;
let dispatchPost: Route;
let loadPictureAsStored: typeof import('../media/picture-io-server').loadPictureAsStored;
before(async () => {
  dispatchPost = (await import('../../app/api/webhooks/dispatch/route')).POST;
  loadPictureAsStored = (await import('../media/picture-io-server')).loadPictureAsStored;
});

const PUBLIC = '93.184.215.14';
const ENV_KEYS = ['WEBHOOK_ALLOW_PRIVATE', 'PORT', 'PROMPT_API_URL'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

/** Where each request connected: the pinned transport's address, or a by-name fetch's lookup. */
let connected: Array<{ url: string; address: string }> = [];
let lookups = 0;

/** A name that answers public first, then private: the rebinding the pin defeats. */
const rebindingLookup = async () => {
  lookups += 1;
  return lookups === 1 ? [PUBLIC] : ['127.0.0.1'];
};

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  connected = [];
  lookups = 0;
  setHostLookupForTests(rebindingLookup);
  setPinnedTransportForTests(async (url, address) => {
    connected.push({ url: url.toString(), address });
    return new Response('ok');
  });
  // A fetch by name looks the name up again, as the real one does.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const [address] = await rebindingLookup();
    connected.push({ url: url.toString(), address: address! });
    return new Response('ok');
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setHostLookupForTests(null);
  setPinnedTransportForTests(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

const dispatch = (url: string) =>
  dispatchPost(
    new Request('http://127.0.0.1:47968/api/webhooks/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, payload: { promptId: 'p1' } }),
    })
  );

describe('pinnedFetch', () => {
  it('connects to the address the check looked at, looking the name up once', async () => {
    await pinnedFetch('https://rebind.example/x');
    assert.deepEqual(connected, [{ url: 'https://rebind.example/x', address: PUBLIC }]);
    assert.equal(lookups, 1);
  });

  it('refuses a name with any private answer, and a metadata address even when private is allowed', async () => {
    setHostLookupForTests(async () => [PUBLIC, '10.0.0.5']);
    await assert.rejects(pinnedFetch('https://mixed.example/x'), /private or local/);
    setHostLookupForTests(async () => ['169.254.169.254']);
    await assert.rejects(
      pinnedFetch('http://meta.example/x', { allowPrivate: true }),
      /metadata/
    );
    assert.deepEqual(connected, []);
  });

  it('lets an allowed origin be private, by origin only', async () => {
    setHostLookupForTests(async () => ['127.0.0.1']);
    await pinnedFetch('http://comfy.lan:8188/view', { allowOrigins: ['http://comfy.lan:8188'] });
    await assert.rejects(
      pinnedFetch('http://comfy.lan:9999/x', { allowOrigins: ['http://comfy.lan:8188'] }),
      /private or local/
    );
    assert.deepEqual(connected, [{ url: 'http://comfy.lan:8188/view', address: '127.0.0.1' }]);
  });
});

describe('the socket transport', () => {
  it('connects to the pinned address while the URL and Host keep the name', async () => {
    let seenHost = '';
    const server = http.createServer((request, response) => {
      seenHost = request.headers.host ?? '';
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('pinned');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      // `.invalid` never resolves: the request reaches the server only through the pin.
      const response = await nodePinnedTransport(
        new URL(`http://castcut-pin.invalid:${port}/x`),
        '127.0.0.1',
        {}
      );
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'pinned');
      assert.equal(seenHost, `castcut-pin.invalid:${port}`);
    } finally {
      server.close();
    }
  });
});

describe('webhook dispatch', () => {
  it('posts to the address that was checked, not a second lookup of the name', async () => {
    const response = await dispatch('https://hooks.rebind.example/notify');
    assert.equal(response.status, 200);
    assert.deepEqual(connected, [{ url: 'https://hooks.rebind.example/notify', address: PUBLIC }]);
  });

  it('refuses a name that resolves to a private address, with a 400', async () => {
    setHostLookupForTests(async () => ['192.168.1.1']);
    const response = await dispatch('https://router.example/notify');
    assert.equal(response.status, 400);
    assert.deepEqual(connected, []);
  });
});

describe('the app’s own paths', () => {
  it('are fetched from the server’s own origin, never the Host header’s', async () => {
    assert.equal(serverOwnOrigin(), 'http://127.0.0.1:47832');
    process.env.PORT = '47968';
    assert.equal(ownPathUrl('/media/a.png')?.toString(), 'http://127.0.0.1:47968/media/a.png');
    // An absolute URL on the page's origin keeps its path only.
    assert.equal(
      ownPathUrl('http://10.0.0.5/api/x?y=1', 'http://10.0.0.5')?.toString(),
      'http://127.0.0.1:47968/api/x?y=1'
    );
    for (const raw of ['//10.0.0.5/x', '/\\10.0.0.5/x', 'http://10.0.0.5/x']) {
      assert.equal(ownPathUrl(raw), null, raw);
    }
  });

  it('a picture’s own path is fetched from the own origin whatever appOrigin the request gave', async () => {
    process.env.PORT = '47968';
    const fetched: string[] = [];
    const fetchImpl = (async (url: string) => {
      fetched.push(String(url));
      return new Response('png');
    }) as unknown as typeof fetch;
    await loadPictureAsStored('/api/castcut/thing.png', {
      appOrigin: 'http://10.0.0.5:6379',
      fetchImpl,
    });
    assert.deepEqual(fetched, ['http://127.0.0.1:47968/api/castcut/thing.png']);
  });

  it('a picture’s public address is fetched from the address that was checked', async () => {
    await loadPictureAsStored('https://cdn.rebind.example/a.png');
    assert.deepEqual(connected, [{ url: 'https://cdn.rebind.example/a.png', address: PUBLIC }]);
  });
});
