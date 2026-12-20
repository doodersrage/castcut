/**
 * POST /api/recipes/run with sign-in on (#134): a queue step queues on ComfyUI, so it needs the
 * `comfyui-api` feature as POST /api/comfyui does, not only `llm-api`. Who is asking and what they
 * may use are stand-ins here; ComfyUI is a stand-in on a free local port, never a real one.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type User = { id: string; username: string; role: 'admin' | 'user'; enabled: boolean; features: string[] };
const LLM_ONLY: User = { id: 'u1', username: 'writer', role: 'user', enabled: true, features: ['llm-api'] };
const BOTH: User = {
  id: 'u2',
  username: 'maker',
  role: 'user',
  enabled: true,
  features: ['llm-api', 'comfyui-api'],
};
/** Who the request names: a user, or null for the operator token. */
let asking: User | null = null;

let POST: (request: Request) => Promise<Response>;
let comfy: http.Server;
let prompts = 0;
const saved = { url: process.env.COMFYUI_API_URL, pool: process.env.COMFYUI_POOL };
const quiet = [mock.method(console, 'info', () => undefined), mock.method(console, 'warn', () => undefined)];

before(async () => {
  const access = await import('../auth/access');
  const store = await import('../auth/store');
  const owner = await import('../comfyui/file-owner-server');
  mock.module('../auth/access', {
    namedExports: { ...access, resolveRequestUser: () => asking },
  });
  mock.module('../auth/store', {
    namedExports: {
      ...store,
      isAuthEnabled: () => true,
      userCanAccessFeature: (user: User | null, feature: string) =>
        Boolean(user?.enabled && user.features.includes(feature)),
    },
  });
  mock.module('../comfyui/file-owner-server', {
    namedExports: { ...owner, comfyOwnerOfRequest: () => (asking ? asking.id : 'operator') },
  });
  ({ POST } = await import('../../app/api/recipes/run/route'));
});
after(() => {
  mock.reset();
  for (const spy of quiet) spy.mock.restore();
  if (saved.url === undefined) delete process.env.COMFYUI_API_URL;
  else process.env.COMFYUI_API_URL = saved.url;
  if (saved.pool === undefined) delete process.env.COMFYUI_POOL;
  else process.env.COMFYUI_POOL = saved.pool;
});
beforeEach(async () => {
  prompts = 0;
  comfy = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'POST' && req.url === '/prompt') {
        prompts += 1;
        return res.end(JSON.stringify({ prompt_id: `stand-in-${prompts}`, number: prompts, node_errors: {} }));
      }
      if (req.url === '/queue') return res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      if (req.url === '/system_stats') return res.end(JSON.stringify({ system: {}, devices: [] }));
      res.end('{}');
    });
  });
  await new Promise<void>(resolve => comfy.listen(0, '127.0.0.1', resolve));
  process.env.COMFYUI_API_URL = `http://127.0.0.1:${(comfy.address() as AddressInfo).port}`;
  delete process.env.COMFYUI_POOL;
});
afterEach(async () => {
  await new Promise<void>(resolve => {
    comfy.closeAllConnections();
    comfy.close(() => resolve());
  });
});

function post(steps: string[]): Promise<Response> {
  return POST(
    new Request('http://castcut.test/api/recipes/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'a red door', steps }),
    })
  );
}

describe('POST /api/recipes/run, signed in: the queue step needs comfyui-api (#134)', () => {
  it('a user allowed llm-api but not comfyui-api: 403 before any step, nothing reaches ComfyUI', async () => {
    asking = LLM_ONLY;
    const response = await post(['lint', 'queue']);
    assert.equal(response.status, 403);
    assert.match(((await response.json()) as { error: string }).error, /comfyui-api/);
    assert.equal(prompts, 0);
  });

  it('the same user without a queue step still runs the recipe', async () => {
    asking = LLM_ONLY;
    const response = await post(['lint', 'fix']);
    assert.equal(response.status, 200);
    assert.equal(prompts, 0);
  });

  it('a user allowed both queues', async () => {
    asking = BOTH;
    const response = await post(['lint', 'queue']);
    assert.equal(response.status, 200);
    assert.equal(prompts, 1);
  });

  it('the operator token (no user named) queues, as it does on /api/comfyui', async () => {
    asking = null;
    const response = await post(['queue']);
    assert.equal(response.status, 200);
    assert.equal(prompts, 1);
  });
});
