/**
 * #134: a recipe run in the page and one run on the server give the same prompt and log. The
 * page's steps go to the real step routes (fetch stubbed to call their handlers in-process). The
 * queue step goes to a stand-in ComfyUI on a free local port (the server's COMFYUI_API_URL): the
 * page through POST /api/comfyui, the server through the function that route calls.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// The page queue step's browser parts, stubbed: its settings resolve to none (no runtime, no
// params), and its ComfyUI client posts /api/comfyui as postComfyUiPrompt does, minus the live
// preview socket. The Gallery filing is recorded, not done.
mock.module('../comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async (body: Record<string, unknown>) => {
      const response = await fetch('/api/comfyui', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const promptId = typeof raw.promptId === 'string' ? raw.promptId : undefined;
      return {
        ok: response.ok && Boolean(promptId),
        status: response.status,
        promptId,
        comfyUrl: typeof raw.comfyUrl === 'string' ? raw.comfyUrl : undefined,
        error: typeof raw.error === 'string' ? raw.error : undefined,
        raw,
        releaseLiveSocket: () => undefined,
      };
    },
  },
});
mock.module('../comfyui/runtime-for-model', {
  namedExports: { resolveRuntimeForQueue: () => ({}) },
});
mock.module('../queue/params-settings', { namedExports: { resolveQueueParams: () => ({}) } });
mock.module('../queue/vram-queue-guard', {
  namedExports: { guardQueueQualityForVram: async () => ({ runtime: null, profile: 'draft' }) },
});
mock.module('../queue/held-max-queue', {
  namedExports: { maybeHoldMaxGenerateJobs: async () => ({ held: false }) },
});
mock.module('../gallery/comfyui-gallery-client', {
  namedExports: { registerComfyGalleryJob: () => undefined },
});
mock.module('../gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

type Route = (request: Request) => Promise<Response>;
let ROUTES: Record<string, Route>;
let runPromptRecipeSteps: typeof import('./recipes').runPromptRecipeSteps;
let server: typeof import('./recipes-server');

/** A stand-in ComfyUI: keeps each /prompt's graph, or refuses it with `refuse`. */
class StandInComfy {
  server!: http.Server;
  url = '';
  graphs: string[] = [];
  refuse: string | null = null;

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://stand-in');
        const json = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        if (req.method === 'POST' && url.pathname === '/prompt') {
          if (this.refuse) return json(400, { error: { message: this.refuse } });
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
            prompt?: unknown;
          };
          this.graphs.push(JSON.stringify(body.prompt));
          return json(200, { prompt_id: `stand-in-${this.graphs.length}`, node_errors: {} });
        }
        return json(404, {});
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}

const LONG_PROMPT = Array.from(
  { length: 120 },
  (_, index) => `a weathered brass lantern number ${index} glowing on a rain-soaked stone ledge`
).join(', ');

const savedComfyUrl = process.env.COMFYUI_API_URL;
const quiet = [
  mock.method(console, 'info', () => undefined),
  mock.method(console, 'warn', () => undefined),
];

before(async () => {
  ROUTES = {
    '/api/lint': (await import('../../app/api/lint/route')).POST,
    '/api/fix': (await import('../../app/api/fix/route')).POST,
    '/api/compact': (await import('../../app/api/compact/route')).POST,
    '/api/comfyui': (await import('../../app/api/comfyui/route')).POST,
  };
  ({ runPromptRecipeSteps } = await import('./recipes'));
  server = await import('./recipes-server');
});
after(() => {
  for (const spy of quiet) spy.mock.restore();
  if (savedComfyUrl === undefined) delete process.env.COMFYUI_API_URL;
  else process.env.COMFYUI_API_URL = savedComfyUrl;
});

describe('page and server recipes agree (#134)', () => {
  const realFetch = globalThis.fetch;
  let comfy: StandInComfy;

  beforeEach(async () => {
    comfy = new StandInComfy();
    await comfy.start();
    process.env.COMFYUI_API_URL = comfy.url;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const target = String(input);
      // The server's own calls to ComfyUI (the stand-in) go out as they are.
      if (/^https?:\/\//.test(target)) return realFetch(input, init);
      const route = ROUTES[target];
      if (!route) throw new Error(`unexpected fetch ${target}`);
      return route(new Request(`http://castcut.test${target}`, init));
    }) as typeof fetch;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    await comfy.close();
  });

  for (const prompt of [LONG_PROMPT, 'a red door, soft light']) {
    it(`same prompt and log for lint → fix → compact (${prompt.length} chars)`, async () => {
      const steps = ['lint', 'fix', 'compact'] as const;
      const page = await runPromptRecipeSteps(prompt, [...steps], 'sdxl');
      const result = await server.runPromptRecipeOnServer(prompt, [...steps], 'sdxl');
      assert.equal(result.prompt, page.prompt);
      assert.deepEqual(result.log, page.log);
    });
  }

  it('the same refusal: a step given a blank prompt', async () => {
    // The page's fix step posts it to /api/fix; the server's calls fixPromptRules' route rule.
    const page = await runPromptRecipeSteps('   ', ['fix'], 'sdxl').catch((e: Error) => e.message);
    const result = await server
      .runPromptRecipeOnServer('   ', ['fix'], 'sdxl', server.serverRecipeSteps)
      .catch((e: Error) => e.message);
    assert.equal(page, 'Fix failed: Prompt is required.');
    assert.equal(result, page);
  });

  it('fix → compact → queue: the same log, and ComfyUI gets the same graph from each', async () => {
    const steps = ['fix', 'compact', 'queue'] as const;
    const page = await runPromptRecipeSteps(LONG_PROMPT, [...steps], 'sdxl');
    const result = await server.runPromptRecipeOnServer(LONG_PROMPT, [...steps], 'sdxl');
    assert.equal(result.prompt, page.prompt);
    assert.deepEqual(result.log, page.log);
    assert.equal(page.log.at(-1), 'Queued to ComfyUI');
    assert.deepEqual(result.queued, [{ promptId: 'stand-in-2' }]);
    assert.equal(comfy.graphs.length, 2);
    assert.equal(comfy.graphs[1], comfy.graphs[0]);
  });

  it('the same refusal: ComfyUI does not take the job', async () => {
    comfy.refuse = 'Prompt outputs failed validation';
    const page = await runPromptRecipeSteps('a red door', ['queue'], 'sdxl').catch(
      (e: Error) => e.message
    );
    const result = await server
      .runPromptRecipeOnServer('a red door', ['queue'], 'sdxl')
      .catch((e: Error) => e.message);
    assert.match(String(page), /^Queue failed: .*Prompt outputs failed validation/);
    assert.equal(result, page);
  });
});
