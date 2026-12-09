import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { pictureCacheControl } from '../media/picture-cache-control';

/**
 * public/sw-gallery.js, run as the browser runs it: its own global scope, with Cache Storage and
 * the network stood in. One browser shared by two accounts: a picture kept for one must never be
 * served to the next without the server saying the copy is shared (sign-in off).
 */
const SW_SOURCE = readFileSync(join(process.cwd(), 'public', 'sw-gallery.js'), 'utf8');
const ORIGIN = 'http://castcut.test';
const VIEW = `${ORIGIN}/api/comfyui/view?filename=castcut_00042_.png&type=output`;
const PUBLIC = 'public, max-age=3600, stale-while-revalidate=86400';

type Handler = (event: unknown) => void;

function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (request: Request | string) => {
        const hit = store.get(typeof request === 'string' ? request : request.url);
        return hit ? hit.clone() : undefined;
      },
      put: async (request: Request | string, response: Response) => {
        store.set(typeof request === 'string' ? request : request.url, response);
      },
      keys: async () => [...store.keys()].map(url => new Request(url)),
      delete: async (request: Request | string) =>
        store.delete(typeof request === 'string' ? request : request.url),
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    },
  };
}

/** The worker, loaded fresh; `server` answers every network request it makes. */
function loadWorker(server: (url: string) => Response | Promise<Response>) {
  const handlers = new Map<string, Handler>();
  const caches = fakeCaches();
  const network: string[] = [];
  const self = {
    location: new URL(`${ORIGIN}/sw-gallery.js`),
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const fetch = async (input: Request | string) => {
    const url = typeof input === 'string' ? new URL(input, ORIGIN).toString() : input.url;
    network.push(url);
    return server(url);
  };
  vm.runInNewContext(SW_SOURCE, {
    self,
    caches: caches.api,
    fetch,
    URL,
    Request,
    Response,
    Headers,
    Promise,
    console,
  });

  /** A page's GET: what the worker answers, or the network's when it lets the request through. */
  async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    const request = new Request(url, { headers });
    let answered: Promise<Response> | null = null;
    handlers.get('fetch')!({ request, respondWith: (r: Promise<Response>) => (answered = r) });
    return answered ?? fetch(request);
  }
  async function activate(): Promise<void> {
    let done: Promise<unknown> = Promise.resolve();
    handlers.get('activate')!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  }
  return { get, activate, caches, network, viewRequests: () => network.filter(u => u === url(VIEW)) };
}

const url = (value: string) => new URL(value).toString();
const scope = (shared: boolean | null) =>
  shared === null
    ? new Response('{"error":"Sign in required."}', { status: 401 })
    : Response.json({ shared });
const picture = (bytes: string, cacheControl: string | null) =>
  new Response(bytes, {
    status: 200,
    headers: cacheControl ? { 'content-type': 'image/png', 'cache-control': cacheControl } : {},
  });

describe('sw-gallery.js: the browser copy of ComfyUI pictures', () => {
  it('keeps and serves a public picture when the server says the copy is shared (sign-in off)', async () => {
    let bytes = 'A';
    const sw = loadWorker(u =>
      u.endsWith('/cache-scope') ? scope(true) : picture(bytes, PUBLIC)
    );
    assert.equal(await (await sw.get(VIEW)).text(), 'A');
    bytes = 'changed';
    assert.equal(await (await sw.get(VIEW)).text(), 'A', 'the kept copy');
    assert.equal(sw.viewRequests().length, 1);
  });

  it('account B is never served the copy kept for account A (sign-in on)', async () => {
    // A's picture was kept while the copy was shared; then sign-in is on and B signs in.
    let shared = true;
    let viewer = 'A';
    const sw = loadWorker(u => {
      if (u.endsWith('/cache-scope')) return scope(shared);
      // The server refuses B (not B's file).
      return viewer === 'A' ? picture('A', PUBLIC) : new Response('Not found.', { status: 404 });
    });
    assert.equal((await sw.get(VIEW)).status, 200);
    shared = false;
    viewer = 'B';
    const asB = await sw.get(VIEW);
    assert.equal(asB.status, 404, 'the server answered B, not the copy');
    assert.equal(sw.caches.stores.has('gallery-images-v5'), false, 'the copy is emptied');
  });

  it('serves nothing from the copy when the answer is not known (refused, error, odd body)', async () => {
    for (const answer of [
      () => scope(null),
      () => new Response('oops', { status: 500 }),
      () => new Response('not json', { status: 200 }),
      () => Response.json({ shared: 'yes' }),
      () => Promise.reject(new Error('offline')),
    ]) {
      let askScope = () => scope(true) as Response | Promise<Response>;
      let bytes = 'A';
      const sw = loadWorker(u => (u.endsWith('/cache-scope') ? askScope() : picture(bytes, PUBLIC)));
      await sw.get(VIEW);
      askScope = answer;
      bytes = 'server';
      assert.equal(await (await sw.get(VIEW)).text(), 'server');
    }
  });

  it('never keeps a private, no-store, no-cache or unmarked answer, even with the copy shared', async () => {
    for (const cacheControl of [
      'private, no-store',
      'private, max-age=86400',
      'public, no-cache',
      'no-store',
      null,
      pictureCacheControl({ perAccount: true, marked: false, shared: PUBLIC }),
      pictureCacheControl({ perAccount: false, marked: true, shared: PUBLIC }),
    ]) {
      let bytes = 'first';
      const sw = loadWorker(u =>
        u.endsWith('/cache-scope') ? scope(true) : picture(bytes, cacheControl)
      );
      await sw.get(VIEW);
      bytes = 'second';
      assert.equal(await (await sw.get(VIEW)).text(), 'second', String(cacheControl));
    }
  });

  it('asks the server for every picture (no remembered "shared")', async () => {
    let shared = true;
    const sw = loadWorker(u => (u.endsWith('/cache-scope') ? scope(shared) : picture('A', PUBLIC)));
    await sw.get(VIEW);
    await sw.get(VIEW);
    shared = false;
    await sw.get(VIEW);
    const asked = sw.network.filter(u => u.endsWith('/cache-scope')).length;
    assert.equal(asked, 3);
    assert.equal(sw.viewRequests().length, 2, 'one fetch, one kept copy, one fetch after sign-in');
  });

  it('activating deletes the old copies (v4 and older kept private answers)', async () => {
    const sw = loadWorker(() => scope(true));
    await (await sw.caches.api.open('gallery-images-v4')).put(VIEW, picture('A', 'private'));
    await sw.caches.api.open('gallery-images-v5');
    await sw.activate();
    assert.deepEqual(await sw.caches.api.keys(), ['gallery-images-v5']);
  });

  it('leaves other routes, videos and range requests to the network', async () => {
    const sw = loadWorker(u => (u.endsWith('/cache-scope') ? scope(true) : picture('x', PUBLIC)));
    await sw.get(`${ORIGIN}/api/comfyui/view-metadata?filename=a.safetensors`);
    await sw.get(`${ORIGIN}/api/comfyui/view?filename=clip.mp4`);
    await sw.get(VIEW, { range: 'bytes=0-1' });
    await sw.get(`http://elsewhere.test/api/comfyui/view?filename=a.png`);
    assert.equal(sw.network.filter(u => u.endsWith('/cache-scope')).length, 0);
    assert.equal(sw.caches.stores.size, 0);
  });
});

describe('pictureCacheControl', () => {
  it('sign-in on: private, no-store, whatever the picture', () => {
    assert.equal(
      pictureCacheControl({ perAccount: true, marked: false, shared: PUBLIC }),
      'private, no-store'
    );
  });
  it('sign-in off: the shared value, unless the adult check marked the picture', () => {
    assert.equal(pictureCacheControl({ perAccount: false, marked: false, shared: PUBLIC }), PUBLIC);
    assert.equal(
      pictureCacheControl({ perAccount: false, marked: true, shared: PUBLIC }),
      'private, no-store'
    );
  });
});
