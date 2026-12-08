/**
 * Issue #142: a page that goes away mid-request takes its ComfyUI work with it. The request's
 * signal reaches runComfyUtilityGraph, which takes the app's own prompt — only that one, by its
 * id — off ComfyUI's queue (or interrupts it when it is the one running), stops polling, and the
 * route answers quietly (no error logged).
 *
 * Against a stand-in ComfyUI on a free local port that has the owner's own jobs in its queue
 * too: they are never deleted or interrupted. Never the real ComfyUI.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { RequestAbandonedError, ABANDONED_STATUS } from '../server/request-abandoned';

type Module = typeof import('./comfy-utility-graph-server');
let runComfyUtilityGraph: Module['runComfyUtilityGraph'];
let sketchPost: (request: Request) => Promise<Response>;

type Logged = { method: string; path: string; body: unknown };

/** A ComfyUI that never finishes the app's prompt, with the owner's jobs queued around it. */
class StandInComfy {
  server!: http.Server;
  url = '';
  log: Logged[] = [];
  running: string[] = [];
  pending: string[] = [];
  /** The app's prompt starts at once (an idle ComfyUI) instead of waiting behind the owner's. */
  startAtOnce = false;
  private next = 0;

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://stand-in');
        const text = Buffer.concat(chunks).toString('utf8');
        let body: unknown = null;
        try {
          body = text && !String(req.headers['content-type']).includes('multipart') ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        this.log.push({ method: req.method ?? 'GET', path: url.pathname, body });
        const json = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        if (req.method === 'POST' && url.pathname === '/prompt') {
          const id = `app-${++this.next}`;
          if (this.startAtOnce) this.running.push(id);
          // `front: true` puts it ahead of the owner's waiting jobs, as ComfyUI does.
          else this.pending.unshift(id);
          return json(200, { prompt_id: id, number: 0, node_errors: {} });
        }
        if (url.pathname.startsWith('/history/')) return json(200, {});
        if (req.method === 'GET' && url.pathname === '/queue') {
          return json(200, {
            queue_running: this.running.map((id, i) => [i, id, {}, {}, []]),
            queue_pending: this.pending.map((id, i) => [i, id, {}, {}, []]),
          });
        }
        if (req.method === 'POST' && url.pathname === '/queue') {
          const ids = (body as { delete?: string[] } | null)?.delete ?? [];
          this.pending = this.pending.filter(id => !ids.includes(id));
          return json(200, {});
        }
        if (req.method === 'POST' && url.pathname === '/interrupt') {
          const id = (body as { prompt_id?: string } | null)?.prompt_id;
          // A current ComfyUI interrupts only the named prompt (an unnamed one: whatever runs).
          this.running = id ? this.running.filter(entry => entry !== id) : [];
          return json(200, {});
        }
        if (url.pathname === '/models/checkpoints') {
          return json(200, ['Qwen-Rapid-AIO-NSFW-v23.safetensors']);
        }
        if (req.method === 'POST' && url.pathname === '/upload/image') {
          return json(200, { name: 'castcut-sketch-standin.png', subfolder: '', type: 'input' });
        }
        return json(404, { error: 'not here' });
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  historyPolls(): number {
    return this.log.filter(entry => entry.path.startsWith('/history/')).length;
  }

  /** Every request that removed or stopped a job. */
  cancels(): Logged[] {
    return this.log.filter(
      entry =>
        entry.method === 'POST' &&
        (entry.path === '/interrupt' ||
          (entry.path === '/queue' && entry.body !== null) ||
          /^\/api\/jobs\//.test(entry.path))
    );
  }

  async waitFor(check: () => boolean, ms = 10_000): Promise<void> {
    const until = Date.now() + ms;
    while (!check()) {
      if (Date.now() > until) throw new Error('stand-in: timed out waiting');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

let comfy: StandInComfy;
const originalFetch = globalThis.fetch;
const originalComfyEnv = process.env.COMFYUI_API_URL;
const originalDataDir = process.env.PROMPT_DATA_DIR;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-abandoned-'));

before(async () => {
  // Anything the routes keep goes to a throwaway folder.
  process.env.PROMPT_DATA_DIR = dataDir;
  // Nothing in this file may reach a real ComfyUI.
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url instanceof Request ? url.url : url);
    if (/:8188\b/.test(target)) throw new Error(`test reached a real ComfyUI address: ${target}`);
    return originalFetch(url, init);
  }) as typeof fetch;
  ({ runComfyUtilityGraph } = await import('./comfy-utility-graph-server'));
  ({ POST: sketchPost } = await import('../../app/api/still/sketch/route'));
});

after(() => {
  globalThis.fetch = originalFetch;
  if (originalDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = originalDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (originalComfyEnv === undefined) delete process.env.COMFYUI_API_URL;
  else process.env.COMFYUI_API_URL = originalComfyEnv;
});

beforeEach(async () => {
  comfy = new StandInComfy();
  await comfy.start();
  // The owner's own jobs: one rendering, one waiting.
  comfy.running = ['owner-running'];
  comfy.pending = ['owner-waiting'];
  process.env.COMFYUI_API_URL = comfy.url;
});

afterEach(async () => {
  await comfy.close();
});

const graph = { '1': { class_type: 'LoadImage', inputs: { image: 'x.png' } } };

describe('an abandoned ComfyUI wait (issue #142)', () => {
  it('takes only its own waiting prompt off the queue, and stops polling', async () => {
    const controller = new AbortController();
    const run = runComfyUtilityGraph({
      baseUrl: comfy.url,
      label: 'sketch',
      prompt: graph,
      read: () => undefined,
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    await comfy.waitFor(() => comfy.historyPolls() >= 1);
    assert.deepEqual(comfy.pending, ['app-1', 'owner-waiting']);
    const abortedAt = Date.now();
    controller.abort();
    await assert.rejects(run, (error: unknown) => error instanceof RequestAbandonedError);
    assert.ok(Date.now() - abortedAt < 2000, 'stopped without waiting out a poll');
    assert.deepEqual(comfy.cancels(), [
      { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
    ]);
    assert.deepEqual(comfy.running, ['owner-running']);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
    const polls = comfy.historyPolls();
    await sleep(2000);
    assert.equal(comfy.historyPolls(), polls, 'no polling after the abort');
  });

  it('interrupts its own prompt by id when it is the one running, and nothing else', async () => {
    comfy.running = [];
    comfy.startAtOnce = true;
    const controller = new AbortController();
    const run = runComfyUtilityGraph({
      baseUrl: comfy.url,
      label: 'relight',
      prompt: graph,
      read: () => undefined,
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    await comfy.waitFor(() => comfy.historyPolls() >= 1);
    assert.deepEqual(comfy.running, ['app-1']);
    controller.abort();
    await assert.rejects(run, (error: unknown) => error instanceof RequestAbandonedError);
    const cancels = comfy.cancels();
    assert.deepEqual(cancels, [
      { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
      { method: 'POST', path: '/interrupt', body: { prompt_id: 'app-1' } },
    ]);
    assert.deepEqual(comfy.running, []);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
  });

  it('queues nothing when the page went away before the prompt was sent', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      runComfyUtilityGraph({
        baseUrl: comfy.url,
        label: 'face-check',
        prompt: graph,
        read: () => undefined,
        signal: controller.signal,
      }),
      (error: unknown) => error instanceof RequestAbandonedError
    );
    assert.equal(comfy.log.filter(entry => entry.path === '/prompt').length, 0);
    assert.deepEqual(comfy.cancels(), []);
  });

  it('POST /api/still/sketch: the page goes away, its prompt is dequeued and it answers quietly', async () => {
    const errors = mock.method(console, 'error', () => undefined);
    try {
      const png = await sharp({
        create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 120, b: 160 } },
      })
        .png()
        .toBuffer();
      const form = new FormData();
      form.set('image', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'sketch.png');
      form.set('words', 'a lamp on the table');
      const controller = new AbortController();
      const reply = sketchPost(
        new Request('http://127.0.0.1/api/still/sketch', {
          method: 'POST',
          body: form,
          signal: controller.signal,
        })
      );
      await comfy.waitFor(() => comfy.historyPolls() >= 1);
      // The sketch jumped the owner's waiting job (front: true).
      assert.deepEqual(comfy.pending, ['app-1', 'owner-waiting']);
      controller.abort();
      // Without the request's signal the route polls on for its 10-minute limit.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const response = await Promise.race([
        reply,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error('the route was still waiting on ComfyUI 10 s after its page went away')),
            10_000
          );
        }),
      ]).finally(() => clearTimeout(timer));
      assert.equal(response.status, ABANDONED_STATUS);
      assert.deepEqual(comfy.cancels(), [
        { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
      ]);
      assert.deepEqual(comfy.running, ['owner-running']);
      assert.deepEqual(comfy.pending, ['owner-waiting']);
      const polls = comfy.historyPolls();
      await sleep(2000);
      assert.equal(comfy.historyPolls(), polls, 'no polling after the page went away');
      assert.equal(errors.mock.callCount(), 0, 'an abandoned request logs no error');
    } finally {
      errors.mock.restore();
    }
  });
});
