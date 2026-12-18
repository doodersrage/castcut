/**
 * POST /api/diffusers when the page that asked goes away (#356), with stand-ins only: the
 * Diffusers add-on and ComfyUI are a fetch stub (nothing leaves this process), and the "engine"
 * started is a run.sh that exits at once.
 *
 * The add-on's /v1/txt2img only queues a job, so the route's real wait is the add-on starting up.
 * A page gone during that wait gets the quiet empty 499: nothing is queued, the GPU isn't
 * prepared, and nothing is logged. Another page waiting on the same start-up still queues.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', {
  namedExports: { headers: async () => new Headers() },
});

const DIFFUSERS = 'http://127.0.0.1:7862';
const COMFY = 'http://127.0.0.1:7863';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'DIFFUSERS_API_URL',
  'DIFFUSERS_ENGINE_DIR',
  'DIFFUSERS_AUTOSTART',
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;

let route: typeof import('../../app/api/diffusers/route');
let tempDir = '';
/** The stand-in add-on answers its health check only once this is true. */
let healthy = false;
let txt2img = 0;
let frees = 0;
let healthChecks = 0;
/** Anything asked that isn't the stand-in add-on or ComfyUI's /queue and /free. */
let strays: string[] = [];
let logged: unknown[][] = [];

before(async () => {
  route = await import('../../app/api/diffusers/route');
});

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-diffusers-page-gone-'));
  const engineDir = path.join(tempDir, 'engine');
  fs.mkdirSync(engineDir);
  // The "engine": starts and exits; the stand-in below plays the add-on.
  fs.writeFileSync(path.join(engineDir, 'run.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.PROMPT_DATA_DIR = path.join(tempDir, 'data');
  process.env.DIFFUSERS_API_URL = DIFFUSERS;
  process.env.DIFFUSERS_ENGINE_DIR = engineDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.DIFFUSERS_AUTOSTART;
  delete process.env.COMFYUI_POOL;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  healthy = false;
  txt2img = 0;
  frees = 0;
  healthChecks = 0;
  strays = [];
  logged = [];
  for (const level of ['error', 'warn', 'log', 'info'] as const) {
    mock.method(console, level, (...args: unknown[]) => {
      // Node's own process warnings (experimental module mocking) are not the app's.
      if (typeof args[0] === 'string' && args[0].startsWith('(node:')) return;
      logged.push([level, ...args]);
    });
  }
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === `${DIFFUSERS}/v1/health`) {
      healthChecks += 1;
      return healthy
        ? Response.json({ ok: true, device: 'cpu', model: 'stand-in' })
        : new Response('starting', { status: 503 });
    }
    if (url === `${DIFFUSERS}/v1/txt2img`) {
      txt2img += 1;
      return Response.json({ prompt_id: `job-${txt2img}`, engine_url: DIFFUSERS });
    }
    if (url === `${COMFY}/queue`) {
      return Response.json({ queue_running: [], queue_pending: [] });
    }
    if (url === `${COMFY}/free`) {
      frees += 1;
      return new Response(null, { status: 200 });
    }
    strays.push(url);
    throw new Error(`stand-in: nothing at ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  globalThis.fetch = realFetch;
});

function post(signal?: AbortSignal): Promise<Response> {
  return route.POST(
    new Request('http://castcut.test/api/diffusers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'a test still' }),
      signal,
    })
  );
}

/** Until the route is in the engine's start-up wait (its health loop has asked again). */
async function startingUp(): Promise<void> {
  const deadline = Date.now() + 5000;
  while (healthChecks < 2) {
    assert.ok(Date.now() < deadline, 'the route never reached the start-up wait');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe('POST /api/diffusers when the page goes during the engine start-up (#356)', () => {
  it('a: queues nothing, answers the quiet empty 499, and logs nothing', async () => {
    const page = new AbortController();
    const answer = post(page.signal);
    await startingUp();
    page.abort();
    // The engine comes up after the page went: still nothing is queued for it.
    healthy = true;
    const response = await answer;
    await new Promise(resolve => setTimeout(resolve, 700));
    assert.equal(response.status, 499);
    assert.equal(await response.text(), '');
    assert.equal(txt2img, 0);
    assert.deepEqual(logged, []);
    assert.deepEqual(strays, []);
  });

  it('b: doesn’t prepare the GPU for a page that has gone', async () => {
    const page = new AbortController();
    const answer = post(page.signal);
    await startingUp();
    page.abort();
    healthy = true;
    await answer;
    await new Promise(resolve => setTimeout(resolve, 700));
    assert.equal(frees, 0);
    assert.deepEqual(strays, []);
  });

  it('c: two pages share the start-up; the one that stays queues exactly once', async () => {
    const gone = new AbortController();
    const stays = new AbortController();
    const goneAnswer = post(gone.signal);
    const staysAnswer = post(stays.signal);
    await startingUp();
    gone.abort();
    assert.equal((await goneAnswer).status, 499);
    // The shared start-up wasn't stopped: the other page's wait goes on until the engine is up.
    healthy = true;
    const response = await staysAnswer;
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(((await response.json()) as { promptId?: string }).promptId, 'job-1');
    assert.equal(txt2img, 1);
    assert.equal(frees, 1);
    assert.deepEqual(strays, []);
  });

  it('d: a page that stays queues exactly once', async () => {
    const page = new AbortController();
    const answer = post(page.signal);
    await startingUp();
    healthy = true;
    const response = await answer;
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(txt2img, 1);
    assert.equal(frees, 1);
    assert.deepEqual(strays, []);
  });
});
