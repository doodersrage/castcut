/**
 * The server talks only to the engine addresses it is configured with (2026-12-08): a request's
 * ComfyUI or Diffusers address that is not configured is refused (400) and never contacted.
 * Every fetch here is stubbed: nothing is sent anywhere, 127.0.0.1:8188 included.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import {
  canonicalServiceAddress,
  appRelativePath,
  ADDRESS_NOT_CONFIGURED_TEXT,
} from './url-safety';
import {
  configuredComfyUiPoolExtras,
  forgetEngineAddress,
  isConfiguredComfyUiAddress,
  perUserComfyUiUrlRefusal,
  resetEngineAddressesForTests,
  saveEngineAddress,
} from './engine-addresses';
import { getComfyUiBaseUrl } from '../comfyui/client';
import { getDiffusersBaseUrl } from '../engine/diffusers-client';
import { apiError } from '../api/response';

// The routes reach modules marked server-only; loaded after the mock.
mock.module('server-only', { defaultExport: {}, namedExports: {} });
type Route = (request: Request) => Promise<Response>;
let viewGet: Route;
let probePost: Route;
let addressesPost: Route;
let loadPictureAsStored: typeof import('../media/picture-io-server').loadPictureAsStored;
before(async () => {
  viewGet = (await import('../../app/api/comfyui/view/route')).GET;
  probePost = (await import('../../app/api/comfyui/probe/route')).POST;
  addressesPost = (await import('../../app/api/engine-addresses/route')).POST;
  loadPictureAsStored = (await import('../media/picture-io-server')).loadPictureAsStored;
});

const CONFIGURED = 'http://127.0.0.1:27942';
const ENV_KEYS = [
  'COMFYUI_API_URL',
  'COMFY_PROMPT_API_URL',
  'COMFYUI_POOL',
  'COMFYUI_ALLOW_CLIENT_URL',
  'DIFFUSERS_API_URL',
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));

const originalFetch = globalThis.fetch;
let fetched: string[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.COMFYUI_API_URL = CONFIGURED;
  resetEngineAddressesForTests();
  fetched = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return new Response('nothing here', { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

/** Addresses that must be refused while only CONFIGURED is configured. */
const UNCONFIGURED = [
  'http://127.0.0.1:8188', // the real ComfyUI's default port, when not configured
  'http://10.0.0.5:8188', // an internal IP
  'http://192.168.1.20:27942', // the right port on another host
  'http://127.0.0.1:27943', // a different port
  'https://127.0.0.1:27942', // a different scheme
  'http://127.0.0.1:27942/../../admin', // a path (the URL parser folds the dots: /admin)
  'http://127.0.0.1:27942/%2e%2e/x', // an encoded path trick
  'http://127.0.0.1:27942@10.0.0.5:8188', // credentials: the host is 10.0.0.5
  'http://127.0.0.1:27942?x=1', // a query
  'http://127.0.0.1:27942#frag', // a fragment
  'http://127.0.0.1:27942\\@10.0.0.5', // a backslash
  'file:///etc/passwd',
  '127.0.0.1:27942', // no scheme
];

describe('canonicalServiceAddress', () => {
  it('folds localhost, 127.0.0.1 and [::1], default ports and a trailing slash', () => {
    const base = canonicalServiceAddress('http://127.0.0.1:27942');
    assert.equal(base, 'http://loopback:27942');
    assert.equal(canonicalServiceAddress('http://localhost:27942/'), base);
    assert.equal(canonicalServiceAddress('http://[::1]:27942'), base);
    assert.equal(canonicalServiceAddress('HTTP://LOCALHOST:27942'), base);
    assert.equal(canonicalServiceAddress('http://comfy.lan'), 'http://comfy.lan:80');
    assert.equal(canonicalServiceAddress('https://comfy.lan:443/'), 'https://comfy.lan:443');
    assert.equal(canonicalServiceAddress('http://proxy.lan/comfy/'), 'http://proxy.lan:80/comfy');
  });

  it('reads nothing that is not a plain http(s) address', () => {
    for (const raw of ['', 'file:///x', 'http://a@b:1', 'http://h:1/?q', 'http://h:1/a%2fb', 'http://h:1/a%5c']) {
      assert.equal(canonicalServiceAddress(raw), null, raw);
    }
    // Encoded dots are folded by the URL parser, as the fetch that follows reads them: no trick.
    assert.equal(canonicalServiceAddress('http://h:1/%2e%2e/'), 'http://h:1');
  });
});

describe('the ComfyUI address a request names', () => {
  it('is used when configured, in any spelling of it', () => {
    assert.equal(getComfyUiBaseUrl({ apiUrl: CONFIGURED }), CONFIGURED);
    assert.equal(getComfyUiBaseUrl({ apiUrl: 'http://localhost:27942/' }), 'http://localhost:27942');
    assert.equal(getComfyUiBaseUrl({ apiUrl: 'http://[::1]:27942' }), 'http://[::1]:27942');
    // Another spelling of 127.0.0.1 (the URL parser reads it as one): the same address.
    assert.equal(getComfyUiBaseUrl({ apiUrl: 'http://2130706433:27942' }), CONFIGURED);
  });

  it('is refused otherwise, with a 400 the route can answer', () => {
    for (const raw of UNCONFIGURED) {
      assert.throws(
        () => getComfyUiBaseUrl({ apiUrl: raw }),
        (error: Error & { httpStatus?: number }) =>
          error.message.includes(ADDRESS_NOT_CONFIGURED_TEXT) && error.httpStatus === 400,
        raw
      );
    }
    assert.deepEqual(fetched, []);
  });

  it('8188 is configured only when the server uses it: the built-in default, or set', () => {
    delete process.env.COMFYUI_API_URL;
    assert.equal(isConfiguredComfyUiAddress('http://127.0.0.1:8188'), true);
    process.env.COMFYUI_API_URL = CONFIGURED;
    assert.equal(isConfiguredComfyUiAddress('http://127.0.0.1:8188'), false);
  });

  it('COMFYUI_POOL members and addresses saved through Settings are configured', () => {
    process.env.COMFYUI_POOL = 'http://10.0.0.5:8188, http://10.0.0.6:8188';
    assert.equal(getComfyUiBaseUrl({ apiUrl: 'http://10.0.0.6:8188/' }), 'http://10.0.0.6:8188');
    assert.equal(isConfiguredComfyUiAddress('http://192.168.1.20:8188'), false);
    saveEngineAddress('comfyui', 'http://192.168.1.20:8188/');
    assert.equal(getComfyUiBaseUrl({ apiUrl: 'http://192.168.1.20:8188' }), 'http://192.168.1.20:8188');
    assert.equal(forgetEngineAddress('comfyui', 'http://192.168.1.20:8188'), true);
    assert.equal(isConfiguredComfyUiAddress('http://192.168.1.20:8188'), false);
  });

  it('never saves a cloud metadata host or a non-http address', () => {
    assert.throws(() => saveEngineAddress('comfyui', 'http://169.254.169.254'), /metadata/);
    assert.throws(() => saveEngineAddress('comfyui', 'file:///etc'), /plain http/);
  });

  it('pool extras and a preferred host from the page count only when configured', () => {
    process.env.COMFYUI_POOL = 'http://10.0.0.5:8188';
    assert.deepEqual(
      configuredComfyUiPoolExtras(['http://10.0.0.5:8188', 'http://10.0.0.9:8188', 'http://127.0.0.1:8188']),
      ['http://10.0.0.5:8188']
    );
    // A preferred host the server isn't configured with is ignored, not contacted.
    const url = getComfyUiBaseUrl({ preferredComfyHost: 'http://10.0.0.9:8188', comfyPoolUrls: ['http://10.0.0.9:8188'] });
    assert.notEqual(url, 'http://10.0.0.9:8188');
  });

  it('a per-user override must be a configured address to be saved', () => {
    assert.equal(perUserComfyUiUrlRefusal(''), null);
    assert.equal(perUserComfyUiUrlRefusal('http://localhost:27942'), null);
    assert.match(perUserComfyUiUrlRefusal('http://10.0.0.5:8188') ?? '', /is not one this server/);
  });

  it('sees addresses added or removed in the store by another module copy', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { closeStudioDb } = await import('../sqlite/studio-db');
    const { writeKv } = await import('../sqlite/kv');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-eng-addr-'));
    try {
      closeStudioDb();
      process.env.PROMPT_DATA_DIR = tempDir;
      resetEngineAddressesForTests();
      const added = 'http://10.0.0.42:8188';
      // Prime this module copy's view before the other copy writes.
      assert.equal(isConfiguredComfyUiAddress(added), false);
      writeKv('global', 'engine-addresses', { comfyui: [added], diffusers: [], trainer: [] });
      assert.equal(isConfiguredComfyUiAddress(added), true);
      writeKv('global', 'engine-addresses', { comfyui: [], diffusers: [], trainer: [] });
      assert.equal(isConfiguredComfyUiAddress(added), false);
    } finally {
      closeStudioDb();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('the Diffusers address a request names', () => {
  it('is the configured one, else refused', () => {
    assert.equal(getDiffusersBaseUrl('http://127.0.0.1:8190'), 'http://127.0.0.1:8190');
    assert.throws(() => getDiffusersBaseUrl('http://127.0.0.1:8188'), /Diffusers address/);
    assert.throws(
      () => getDiffusersBaseUrl('http://127.0.0.1:8188'),
      /refused it without contacting it\. .*Settings → Inference engine .*: click into the Diffusers API URL field, then out of it\./
    );
    saveEngineAddress('diffusers', 'http://10.0.0.7:8190');
    assert.equal(getDiffusersBaseUrl('http://10.0.0.7:8190'), 'http://10.0.0.7:8190');
  });
});

describe('routes', () => {
  it("apiError answers a refusal with 400 and its code, whatever the route's catch-all said", async () => {
    const response = apiError(`ComfyUI address x ${ADDRESS_NOT_CONFIGURED_TEXT}, so the server refused it without contacting it.`, 500);
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code?: string }).code, 'address_not_configured');
  });

  it('/api/comfyui/view refuses an unconfigured comfyUrl and contacts nothing', async () => {
    for (const comfyUrl of ['http://127.0.0.1:8188', 'http://10.0.0.5:8188', 'http://127.0.0.1:27943']) {
      const response = await viewGet(
        new Request(
          `http://127.0.0.1:47949/api/comfyui/view?filename=a.png&type=output&comfyUrl=${encodeURIComponent(comfyUrl)}`
        )
      );
      assert.equal(response.status, 400, comfyUrl);
      const body = (await response.json()) as { error: string; code?: string };
      assert.match(body.error, /is not one this server is configured with/);
      assert.match(body.error, /so the server refused it without contacting it\./);
      assert.match(body.error, /Settings → ComfyUI .*: click into the ComfyUI API URL field, then out of it\./);
    }
    assert.deepEqual(fetched, []);
  });

  it('/api/comfyui/view reads from the configured ComfyUI', async () => {
    await viewGet(
      new Request(
        `http://127.0.0.1:47949/api/comfyui/view?filename=a.png&type=output&comfyUrl=${encodeURIComponent('http://localhost:27942')}`
      )
    );
    assert.ok(fetched.length > 0);
    for (const url of fetched) assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost):27942\/view\?/);
  });

  it('/api/comfyui/probe tests only configured addresses', async () => {
    const response = await probePost(
      new Request('http://127.0.0.1:47949/api/comfyui/probe', {
        method: 'POST',
        body: JSON.stringify({ url: 'http://10.0.0.5:8188' }),
      })
    );
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code?: string }).code, 'address_not_configured');
    assert.deepEqual(fetched, []);
  });

  it('/api/engine-addresses saves only from the app’s own pages', async () => {
    const post = (origin: string | null) =>
      addressesPost(
        new Request('http://127.0.0.1:47949/api/engine-addresses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
          body: JSON.stringify({ kind: 'comfyui', url: 'http://10.0.0.8:8188' }),
        })
      );
    assert.equal((await post('https://evil.example')).status, 403);
    assert.equal((await post(null)).status, 403);
    assert.equal(isConfiguredComfyUiAddress('http://10.0.0.8:8188'), false);
    assert.equal((await post('http://127.0.0.1:47949')).status, 200);
    assert.equal(isConfiguredComfyUiAddress('http://10.0.0.8:8188'), true);
  });
});

describe('pictures the server fetches', () => {
  it('an own path is one slash and no backslash', () => {
    assert.equal(appRelativePath('/api/comfyui/view?filename=a.png'), '/api/comfyui/view?filename=a.png');
    for (const raw of ['//10.0.0.5/x', '/\\10.0.0.5:6379/a.png', 'http://x/a', '/a\u0000b', 'a.png']) {
      assert.equal(appRelativePath(raw), null, raw);
    }
  });

  it('never fetches a host on the server’s network from an absolute URL', async () => {
    for (const url of ['http://10.0.0.5:6379/a.png', 'http://127.0.0.1:8188/view?filename=a.png', 'http://localhost:9/x']) {
      assert.equal(await loadPictureAsStored(url), null, url);
    }
    assert.deepEqual(fetched, []);
  });

  it('fetches from a configured engine', async () => {
    await loadPictureAsStored('http://127.0.0.1:27942/view?filename=a.png');
    // ComfyUI's own /view is read through the file access check, by its full file reference.
    assert.deepEqual(fetched, ['http://127.0.0.1:27942/view?filename=a.png&subfolder=&type=output']);
  });

  it('an own path never leaves the app’s origin', async () => {
    const origin = 'http://127.0.0.1:47949';
    assert.equal(await loadPictureAsStored('/\\10.0.0.5:6379/a.png', { appOrigin: origin }), null);
    assert.equal(await loadPictureAsStored('//10.0.0.5:6379/a.png', { appOrigin: origin }), null);
    assert.deepEqual(fetched, []);
  });
});

describe('a saved address list that can’t be read (#970)', () => {
  const ADDRESS = 'http://10.0.0.21:8188';
  const keep = process.env.PROMPT_DATA_DIR;
  let dir = '';
  let db: typeof import('../sqlite/studio-db');
  before(async () => {
    db = await import('../sqlite/studio-db');
  });
  beforeEach(() => {
    db.closeStudioDb();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-addresses-'));
    process.env.PROMPT_DATA_DIR = dir;
  });
  afterEach(() => {
    db.closeStudioDb();
    if (keep === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = keep;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const row = () =>
    (
      db
        .getStudioDb()
        .prepare("SELECT json FROM kv WHERE scope = 'global' AND key = 'engine-addresses'")
        .get() as { json: string } | undefined
    )?.json;
  const store = (json: string) =>
    db
      .getStudioDb()
      .prepare("UPDATE kv SET json = ? WHERE scope = 'global' AND key = 'engine-addresses'")
      .run(json);
  const ask = async (method: 'POST' | 'DELETE', url: string) => {
    const routes = await import('../../app/api/engine-addresses/route');
    const origin = 'http://127.0.0.1:47949';
    const response = await routes[method](
      new Request(`${origin}/api/engine-addresses`, {
        method,
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ kind: 'comfyui', url }),
      })
    );
    return { status: response.status, error: ((await response.json()) as { error?: string }).error };
  };

  for (const [what, json] of [
    ['cut short', `{"comfyui":["${ADDRESS}"`],
    ['not a list', `{"comfyui":"${ADDRESS}"}`],
    ['not an object', '"x"'],
  ] as const) {
    it(`${what}: saving and forgetting are refused with a reason, and it stays as it is`, async () => {
      saveEngineAddress('comfyui', ADDRESS);
      store(json);
      assert.equal(isConfiguredComfyUiAddress(CONFIGURED), true, 'the server’s own address still works');
      for (const method of ['POST', 'DELETE'] as const) {
        const answer = await ask(method, 'http://10.0.0.22:8188');
        assert.equal(answer.status, 409, method);
        assert.match(answer.error ?? '', /saved engine addresses can’t be read, so nothing was changed/, method);
        assert.match(answer.error ?? '', /Set the address where Castcut is started/, method);
        assert.doesNotMatch(answer.error ?? '', /backup/i, method);
        assert.equal(row() === json, true, `${method}: untouched`);
      }
    });
  }

  it('none saved yet, or saved before a kind existed: read as empty, and saving works', async () => {
    assert.equal((await ask('POST', ADDRESS)).status, 200);
    store(`{"comfyui":["${ADDRESS}"]}`);
    saveEngineAddress('trainer', 'http://10.0.0.23:7860');
    assert.equal(isConfiguredComfyUiAddress(ADDRESS), true);
  });
});
