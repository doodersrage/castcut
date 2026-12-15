/**
 * The queue step of a server recipe (#134): /api/recipes/run sends the prompt to the server's own
 * ComfyUI as POST /api/comfyui does, answers its prompt id, and stops with the caller. Against a
 * stand-in ComfyUI on a free local port (the server's COMFYUI_API_URL), never a real one.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Logged = { method: string; path: string; body: unknown };

class StandInComfy {
  server!: http.Server;
  url = '';
  log: Logged[] = [];
  /** What /prompt answers: a job id, or ComfyUI's refusal. */
  refuse: string | null = null;
  /** Holds /prompt's answer until released (a queue in flight when the caller goes). */
  hold: Promise<void> | null = null;
  /** Called when a /prompt arrives (before any hold). */
  onPrompt: (() => void) | null = null;
  jobs = 0;

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', async () => {
        const url = new URL(req.url ?? '/', 'http://stand-in');
        let body: unknown = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
        } catch {
          body = null;
        }
        const method = req.method ?? 'GET';
        this.log.push({ method, path: url.pathname, body });
        const json = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        if (method === 'POST' && url.pathname === '/prompt') {
          this.onPrompt?.();
          if (this.hold) await this.hold;
          if (this.refuse) return json(400, { error: { message: this.refuse } });
          this.jobs += 1;
          return json(200, { prompt_id: `stand-in-${this.jobs}`, number: this.jobs, node_errors: {} });
        }
        if (method === 'GET' && url.pathname === '/queue') {
          return json(200, { queue_running: [], queue_pending: [] });
        }
        if (method === 'POST' && url.pathname === '/queue') return json(200, {});
        if (url.pathname === '/system_stats') {
          return json(200, { system: { comfyui_version: '0.3.60' }, devices: [] });
        }
        return json(404, {});
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  prompts(): Logged[] {
    return this.log.filter(entry => entry.method === 'POST' && entry.path === '/prompt');
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}

type Server = typeof import('./recipes-server');
type Steps = typeof import('./recipe-steps');
let server: Server;
let steps: Steps;
let POST: (request: Request) => Promise<Response>;
let comfy: StandInComfy;
/** Another ComfyUI the server is not configured with: nothing may reach it. */
let other: StandInComfy;
const saved = { url: process.env.COMFYUI_API_URL, pool: process.env.COMFYUI_POOL };
const quiet = [
  mock.method(console, 'info', () => undefined),
  mock.method(console, 'warn', () => undefined),
];

before(async () => {
  server = await import('./recipes-server');
  steps = await import('./recipe-steps');
  ({ POST } = await import('../../app/api/recipes/run/route'));
});
after(() => {
  for (const spy of quiet) spy.mock.restore();
  if (saved.url === undefined) delete process.env.COMFYUI_API_URL;
  else process.env.COMFYUI_API_URL = saved.url;
  if (saved.pool === undefined) delete process.env.COMFYUI_POOL;
  else process.env.COMFYUI_POOL = saved.pool;
});
beforeEach(async () => {
  comfy = new StandInComfy();
  other = new StandInComfy();
  await comfy.start();
  await other.start();
  process.env.COMFYUI_API_URL = comfy.url;
  delete process.env.COMFYUI_POOL;
});
afterEach(async () => {
  await comfy.close();
  await other.close();
});

function post(body: unknown, signal?: AbortSignal): Promise<Response> {
  return POST(
    new Request('http://castcut.test/api/recipes/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    })
  );
}

/** The positive text in a queued graph (the minimal graph's prompt node). */
function queuedText(entry: Logged): string {
  return JSON.stringify((entry.body as { prompt?: unknown }).prompt ?? null);
}

describe('POST /api/recipes/run: the queue step (#134)', () => {
  it('fix → queue sends the fixed prompt to the server’s ComfyUI and answers its prompt id', async () => {
    const response = await post({ prompt: 'a red door, soft light', steps: ['fix', 'queue'], model: 'sdxl' });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      prompt: string;
      log: string[];
      queued: Array<{ promptId: string }>;
    };
    assert.deepEqual(body.queued, [{ promptId: 'stand-in-1' }]);
    assert.equal(body.log.at(-1), 'Queued to ComfyUI');
    assert.equal(comfy.prompts().length, 1);
    assert.ok(queuedText(comfy.prompts()[0]!).includes(body.prompt));
  });

  it('uses only the configured ComfyUI: an address in the body is never contacted', async () => {
    const response = await post({
      prompt: 'a red door',
      steps: ['queue'],
      comfy: { apiUrl: other.url },
      comfyUrl: other.url,
    });
    assert.equal(response.status, 200);
    assert.equal(comfy.prompts().length, 1);
    assert.equal(other.log.length, 0);
  });

  it('ComfyUI refusing the job stops the recipe with 422, its reason, and nothing queued', async () => {
    comfy.refuse = 'Prompt outputs failed validation';
    const response = await post({ prompt: 'a red door', steps: ['lint', 'queue', 'compact'] });
    assert.equal(response.status, 422);
    const body = (await response.json()) as {
      error: string;
      step: string;
      log: string[];
      queued: unknown[];
    };
    assert.equal(body.step, 'queue');
    assert.match(body.error, /^Queue failed: .*Prompt outputs failed validation/);
    assert.equal(body.log.length, 1);
    assert.deepEqual(body.queued, []);
  });

  it('a caller already gone: no step runs, nothing reaches ComfyUI, an empty 499', async () => {
    const controller = new AbortController();
    controller.abort();
    const response = await post({ prompt: 'a red door', steps: ['fix', 'queue'] }, controller.signal);
    assert.equal(response.status, 499);
    assert.equal(await response.text(), '');
    assert.equal(comfy.log.length, 0);
  });

  it('a caller gone while the job was queued: only that job is taken back, by its id; 499', async () => {
    const controller = new AbortController();
    let release!: () => void;
    comfy.hold = new Promise(resolve => (release = resolve));
    comfy.onPrompt = () => {
      controller.abort();
      release();
    };
    const response = await post({ prompt: 'a red door', steps: ['queue', 'lint'] }, controller.signal);
    assert.equal(response.status, 499);
    const deletes = comfy.log.filter(entry => entry.method === 'POST' && entry.path === '/queue');
    assert.deepEqual(
      deletes.map(entry => entry.body),
      [{ delete: ['stand-in-1'] }]
    );
  });
});

describe('serverRecipeStepsFor: the queue step', () => {
  it('asks for the server’s own ComfyUI: no runtime, no address, the trimmed prompt and model', async () => {
    const calls: Array<{ body: Record<string, unknown>; prompt: string }> = [];
    const runners = server.serverRecipeStepsFor({
      queueTake: (async (body: Record<string, unknown>, prompt: string) => {
        calls.push({ body, prompt });
        return { ok: true, promptId: 'p-1', comfyUrl: comfy.url };
      }) as never,
    });
    const result = await server.runPromptRecipeOnServer('  a red door  ', ['queue'], 'sdxl', runners);
    assert.deepEqual(result.queued, [{ promptId: 'p-1' }]);
    assert.deepEqual(calls, [{ body: { prompt: 'a red door', model: 'sdxl' }, prompt: 'a red door' }]);
  });

  it('a reply with no prompt id is a failure, never queued', async () => {
    const runners = server.serverRecipeStepsFor({
      queueTake: (async () => ({ ok: true })) as never,
    });
    await assert.rejects(
      server.runPromptRecipeOnServer('a red door', ['queue'], 'sdxl', runners),
      (error: unknown) =>
        error instanceof steps.RecipeStepError &&
        error.message === 'Queue failed: ComfyUI did not take the job' &&
        error.queued.length === 0
    );
  });

  it('stops between steps once the signal aborts: the queue after it never runs', async () => {
    const controller = new AbortController();
    let queued = 0;
    const runners = server.serverRecipeStepsFor({
      signal: controller.signal,
      queueTake: (async () => ((queued += 1), { ok: true, promptId: 'p-1' })) as never,
    });
    const fix = runners.fix;
    runners.fix = async (prompt, model) => {
      const out = await fix(prompt, model);
      controller.abort();
      return out;
    };
    await assert.rejects(
      server.runPromptRecipeOnServer('a red door', ['fix', 'queue'], 'sdxl', runners),
      (error: unknown) => error instanceof steps.RecipeStepError && error.step === 'queue'
    );
    assert.equal(queued, 0);
  });
});
