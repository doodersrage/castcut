/**
 * A server plugin installed from an address is downloaded from a public host only: a private,
 * loopback or link-local address is refused before any request, a redirect is followed only to
 * another public address (each hop checked), and the body is read up to MAX_PLUGIN_ZIP_BYTES.
 * Every fetch is stubbed; public hosts are IP literals so no DNS lookup is made.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  installServerPluginFromUrl,
  MAX_PLUGIN_ZIP_BYTES,
  removeServerPlugin,
} from './server-plugin-registry';
import { setPinnedTransportForTests } from '../server/url-safety-server';

const PUBLIC = 'https://93.184.215.14';
const manifest = JSON.stringify({ id: 'url-demo', label: 'URL demo', version: '1.0.0' });

const originalFetch = globalThis.fetch;
const previousDataDir = process.env.PROMPT_DATA_DIR;
let fetched: string[] = [];
let answer: (url: string) => Response;
let tempDir = '';

beforeEach(() => {
  // Downloads go over a connection pinned to the checked address: through the stub here.
  setPinnedTransportForTests((url, _address, init) =>
    globalThis.fetch(url.toString(), { ...init, redirect: 'manual' })
  );
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-plugin-dl-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  fetched = [];
  answer = () => new Response(manifest, { headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    fetched.push(url);
    assert.equal(init?.redirect, 'manual', 'redirects are followed by hand, hop by hop');
    return answer(url);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setPinnedTransportForTests(null);
  removeServerPlugin('url-demo');
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('installing a server plugin from an address', () => {
  it('installs from a public https address', async () => {
    const record = await installServerPluginFromUrl(`${PUBLIC}/plugin.json`);
    assert.equal(record.id, 'url-demo');
    assert.deepEqual(fetched, [`${PUBLIC}/plugin.json`]);
  });

  it('refuses a private, loopback or link-local address without contacting it', async () => {
    for (const url of [
      'http://127.0.0.1:8188/plugin.json',
      'http://localhost/plugin.json',
      'http://192.168.1.10/plugin.json',
      'http://10.0.0.5/plugin.json',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/plugin.json',
      'http://[fe80::1]/plugin.json',
    ]) {
      await assert.rejects(installServerPluginFromUrl(url), /private|local|metadata/i, url);
    }
    assert.deepEqual(fetched, []);
  });

  it('follows a redirect to a public address, and refuses one to a private address', async () => {
    answer = url =>
      url.endsWith('/start')
        ? new Response(null, { status: 302, headers: { location: '/plugin.json' } })
        : new Response(manifest, { headers: { 'content-type': 'application/json' } });
    await installServerPluginFromUrl(`${PUBLIC}/start`);
    assert.deepEqual(fetched, [`${PUBLIC}/start`, `${PUBLIC}/plugin.json`]);

    fetched = [];
    answer = () =>
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8188/x' } });
    await assert.rejects(installServerPluginFromUrl(`${PUBLIC}/start`), /private or local/i);
    assert.deepEqual(fetched, [`${PUBLIC}/start`], 'the private address is never requested');
  });

  it('stops after five redirects', async () => {
    answer = () => new Response(null, { status: 301, headers: { location: '/again' } });
    await assert.rejects(installServerPluginFromUrl(`${PUBLIC}/start`), /more than 5/);
    assert.equal(fetched.length, 6);
  });

  it('refuses a body over the size cap, declared or streamed', async () => {
    answer = () =>
      new Response('{}', { headers: { 'content-length': String(MAX_PLUGIN_ZIP_BYTES + 1) } });
    await assert.rejects(installServerPluginFromUrl(`${PUBLIC}/big.zip`), /byte limit/);

    let sent = 0;
    const chunk = new Uint8Array(1024 * 1024);
    answer = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent > MAX_PLUGIN_ZIP_BYTES * 4) {
              controller.close();
              return;
            }
            sent += chunk.byteLength;
            controller.enqueue(chunk);
          },
        })
      );
    await assert.rejects(installServerPluginFromUrl(`${PUBLIC}/big.zip`), /byte limit/);
    assert.ok(sent <= MAX_PLUGIN_ZIP_BYTES + 2 * chunk.byteLength, `read ${sent} bytes`);
  });
});
