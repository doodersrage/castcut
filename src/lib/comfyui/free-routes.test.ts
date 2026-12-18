/**
 * Who may have ComfyUI's memory freed by a request, and when: POST /api/comfyui/free, and the free
 * before a Diffusers job (POST /api/diffusers). The people who may act on ComfyUI's whole queue
 * (sign-in off, the operator's token, an enabled administrator), and only while it is idle.
 *
 * ComfyUI and Diffusers are a fetch stub: nothing leaves this process. Needs
 * --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { SESSION_COOKIE_NAME } from '../auth/config';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

const COMFY = 'http://127.0.0.1:7873';
const DIFFUSERS = 'http://127.0.0.1:7874';
const TOKEN = 'operator-token-for-these-tests';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
  'COMFYUI_ALLOW_CLIENT_URL',
  'DIFFUSERS_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;

type Mods = {
  free: typeof import('../../app/api/comfyui/free/route');
  diffusers: typeof import('../../app/api/diffusers/route');
  client: typeof import('./client');
  room: typeof import('../llm/llm-room-server');
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  addresses: typeof import('../server/engine-addresses');
};
let m: Mods;
let tempDir = '';
let running: unknown[] = [];
let queueStatus = 200;
let asked: string[] = [];
const JOB = [0, 'someone-else', {}, {}, []];

before(async () => {
  m = {
    free: await import('../../app/api/comfyui/free/route'),
    diffusers: await import('../../app/api/diffusers/route'),
    client: await import('./client'),
    room: await import('../llm/llm-room-server'),
    db: await import('../sqlite/studio-db'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    addresses: await import('../server/engine-addresses'),
  };
});

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-free-routes-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.DIFFUSERS_API_URL = DIFFUSERS;
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.addresses.resetEngineAddressesForTests();
  running = [];
  queueStatus = 200;
  asked = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === `${COMFY}/queue`) {
      return Response.json({ queue_running: running, queue_pending: [] }, { status: queueStatus });
    }
    if (url === `${COMFY}/free`) return new Response(null, { status: 200 });
    if (url === `${DIFFUSERS}/v1/health`) return Response.json({ ok: true, device: 'cpu' });
    if (url === `${DIFFUSERS}/v1/txt2img`) {
      return Response.json({ prompt_id: 'job-1', engine_url: DIFFUSERS });
    }
    if (url === `${DIFFUSERS}/v1/workflow/classify`) {
      return Response.json({ supported: true, family: 'sdxl', unsupported_nodes: [] });
    }
    if (url === `${DIFFUSERS}/v1/workflow`) return Response.json({ prompt_id: 'job-2' });
    if (url.startsWith(`${COMFY}/`)) return new Response(null, { status: 404 });
    throw new Error(`stand-in: nothing at ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  m.auth.invalidateAuthStoreCache();
  m.addresses.resetEngineAddressesForTests();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  globalThis.fetch = realFetch;
});

type Headed = Record<string, string>;

/** Sign-in on: an administrator, an ordinary user, and an administrator since disabled. */
function signIn(): Record<'ada' | 'bob' | 'old', Headed> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  process.env.PROMPT_API_TOKEN = TOKEN;
  m.auth.invalidateAuthStoreCache();
  const headers = {} as Record<'ada' | 'bob' | 'old', Headed>;
  for (const [id, role, enabled] of [
    ['ada', 'admin', true],
    ['bob', 'user', true],
    ['old', 'admin', false],
  ] as const) {
    m.auth.upsertUser({
      id,
      username: id,
      password: `${id}-password-long-enough`,
      role,
      groupIds: [],
      blockedFeatures: [],
      enabled,
    });
    const token = m.session.createSessionToken({ userId: id, username: id, role });
    headers[id] = { cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }
  return headers;
}

const post = (pathname: string, headers: Headed, body: unknown) =>
  new Request(`http://castcut.test${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const freeRoute = (headers: Headed = {}) =>
  m.free.POST(post('/api/comfyui/free', headers, { comfyUrl: COMFY }));
const diffusersRoute = (headers: Headed = {}) =>
  m.diffusers.POST(post('/api/diffusers', headers, { prompt: 'a test still' }));
const frees = () => asked.filter(line => line === `POST ${COMFY}/free`).length;
const comfyAsked = () => asked.filter(line => line.includes(COMFY));
const errorOf = async (response: Response) => ((await response.json()) as { error?: string }).error;

describe('POST /api/comfyui/free', () => {
  it('sign-in off: the local user frees an idle ComfyUI', async () => {
    const response = await freeRoute();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(asked, [`GET ${COMFY}/queue`, `POST ${COMFY}/free`]);
  });

  it('sign-in on: an administrator and the operator do; nobody else, and ComfyUI isn’t asked', async () => {
    const who = signIn();
    for (const headers of [who.bob, who.old, {}, { authorization: 'Bearer not-the-token' }]) {
      const response = await freeRoute(headers);
      assert.equal(response.status, 403);
      assert.equal(await errorOf(response), "Only an administrator can free ComfyUI's memory.");
    }
    assert.deepEqual(asked, []);
    assert.equal((await freeRoute(who.ada)).status, 200);
    assert.equal((await freeRoute({ authorization: `Bearer ${TOKEN}` })).status, 200);
    assert.equal(frees(), 2);
  });

  for (const signedIn of [false, true]) {
    it(`sign-in ${signedIn ? 'on' : 'off'}: a busy or unreadable ComfyUI isn’t freed, and the answer says so`, async () => {
      const headers = signedIn ? signIn().ada : {};
      running = [JOB];
      const busy = await freeRoute(headers);
      assert.equal(busy.status, 409);
      assert.equal(
        await errorOf(busy),
        "ComfyUI has jobs running or waiting, so its memory wasn't freed. Try again when its queue is empty."
      );
      queueStatus = 500;
      const unreadable = await freeRoute(headers);
      assert.equal(unreadable.status, 502);
      assert.equal(
        await errorOf(unreadable),
        "ComfyUI's queue could not be read, so its memory wasn't freed."
      );
      assert.equal(frees(), 0);
    });
  }
});

describe('the free before a Diffusers job (POST /api/diffusers)', () => {
  const queued = () => asked.filter(line => line === `POST ${DIFFUSERS}/v1/txt2img`).length;

  it('sign-in off: freed when idle; busy, the job is queued all the same', async () => {
    assert.equal((await diffusersRoute()).status, 200);
    assert.equal(frees(), 1);
    running = [JOB];
    assert.equal((await diffusersRoute()).status, 200);
    assert.equal(frees(), 1);
    assert.equal(queued(), 2);
  });

  it('sign-in on: only an administrator’s frees; a user’s is queued without asking ComfyUI', async () => {
    const who = signIn();
    assert.equal((await diffusersRoute(who.bob)).status, 200);
    assert.deepEqual(comfyAsked(), []);
    assert.equal((await diffusersRoute(who.ada)).status, 200);
    assert.equal(frees(), 1);
    assert.equal(queued(), 2);
  });
});

describe('the server’s own frees, with no one’s request to check', () => {
  it('a ComfyUI graph queued on Diffusers: freed when idle; busy, it is queued all the same', async () => {
    const graph = {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
    };
    const queue = () =>
      m.client.queuePromptToComfyUi(
        { prompt: 'a test still' },
        { apiUrl: COMFY, workflowJson: JSON.stringify(graph), workflowFinal: true },
        { preferDiffusers: true, allowComfyFallback: false, diffusersUrl: DIFFUSERS }
      );
    const first = await queue();
    assert.equal(first.ok, true, first.error);
    assert.equal(first.workflowSource, 'diffusers-workflow');
    assert.equal(frees(), 1);
    running = [JOB];
    assert.equal((await queue()).ok, true);
    assert.equal(frees(), 1);
  });

  it('room for the LLM: a job that started since it looked is left its models', async () => {
    running = [JOB];
    const waited: number[] = [];
    const made = await m.room.makeRoomForLocalLlm('http://127.0.0.1:1234/v1', {
      comfyUrl: COMFY,
      fetchQueue: async () => ({ running: 0, pending: 0 }),
      wait: async ms => void waited.push(ms),
    });
    assert.equal(made, false);
    assert.equal(frees(), 0);
    assert.deepEqual(waited, []);
  });
});
