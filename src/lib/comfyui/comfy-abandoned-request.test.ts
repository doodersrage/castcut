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

import { runAsComfyOwner } from './file-owner-server';
import { RequestAbandonedError, PAGE_GONE_STATUS } from '../server/request-abort';

type Module = typeof import('./comfy-utility-graph-server');
let runComfyUtilityGraph: Module['runComfyUtilityGraph'];
let sketchPost: (request: Request) => Promise<Response>;
let loraCheckPost: (request: Request) => Promise<Response>;
let measureFaceMatchInComfy: typeof import('../face/match-server')['measureFaceMatchInComfy'];
let locateFaceInComfy: typeof import('../face/locate-server')['locateFaceInComfy'];
let castcutFallbackCounts: typeof import('../castcut/routes-server')['castcutFallbackCounts'];

type Logged = { method: string; path: string; body: unknown; at: number };
/** A log entry without its time, for comparing. */
const bare = ({ at: _at, ...entry }: Logged) => entry;

/**
 * A ComfyUI that doesn't finish the app's prompt unless told to, with the owner's jobs queued
 * around it. `version` is what /system_stats reports (null: none, as a very old ComfyUI).
 */
class StandInComfy {
  server!: http.Server;
  url = '';
  log: Logged[] = [];
  running: string[] = [];
  pending: string[] = [];
  /** The app's prompt starts at once (an idle ComfyUI) instead of waiting behind the owner's. */
  startAtOnce = false;
  version: string | null = '0.3.60';
  /** Prompts ComfyUI finished, with what they wrote. */
  finished = new Map<string, Record<string, unknown>>();
  /** Called after each /history/{id} answer went out. */
  afterHistory: ((id: string) => void) | null = null;
  /** With the Castcut pack's png-text route: the graph a still was made with (else no pack). */
  pngPrompt: string | null = null;
  /** With the Castcut pack's face route: /castcut/analyze calls, which it never answers. */
  analyze: { op: unknown; closedByCaller?: number }[] | null = null;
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
        this.log.push({ method: req.method ?? 'GET', path: url.pathname, body, at: Date.now() });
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
        if (url.pathname.startsWith('/history/')) {
          const id = decodeURIComponent(url.pathname.slice('/history/'.length));
          const outputs = this.finished.get(id);
          json(
            200,
            outputs
              ? { [id]: { outputs, status: { status_str: 'success', completed: true } } }
              : {}
          );
          this.afterHistory?.(id);
          return;
        }
        if (this.analyze !== null && url.pathname === '/castcut/info') {
          return json(200, {
            version: '1.8.0',
            routes: ['analyze'],
            analyze: { faceAnalysis: true, ops: ['face-distance', 'face-boxes'] },
          });
        }
        if (this.analyze !== null && url.pathname === '/castcut/analyze') {
          // Held: only the caller hanging up ends it.
          const call: { op: unknown; closedByCaller?: number } = {
            op: (body as { op?: unknown } | null)?.op,
          };
          this.analyze.push(call);
          res.on('close', () => {
            call.closedByCaller = Date.now();
          });
          return;
        }
        if (this.pngPrompt !== null && url.pathname === '/castcut/info') {
          return json(200, { version: '1.8.0', routes: ['png-text'] });
        }
        if (this.pngPrompt !== null && url.pathname === '/castcut/png-text') {
          return json(200, { prompt: this.pngPrompt });
        }
        if (url.pathname === '/system_stats') {
          return json(200, {
            system: this.version ? { comfyui_version: this.version } : {},
            devices: [],
          });
        }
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
          // A current ComfyUI interrupts only the named prompt; an older one (or no id) whatever
          // runs — the owner's job too.
          const targeted = this.version !== null && !/^0\.3\.(?:[0-4]?\d|5[0-6])$/.test(this.version);
          this.running = id && targeted ? this.running.filter(entry => entry !== id) : [];
          return json(200, {});
        }
        // The picture its graphs load is there (a job whose picture can't be read isn't sent).
        if (req.method === 'GET' && url.pathname === '/view') {
          res.writeHead(200, { 'content-type': 'image/png' });
          return res.end(Buffer.from('a picture'));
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
  cancels(): Omit<Logged, 'at'>[] {
    return this.cancelLog().map(bare);
  }

  cancelLog(): Logged[] {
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

let setComfyUtilityPollMsForTest: Module['setComfyUtilityPollMsForTest'];
before(async () => {
  // Anything the routes keep goes to a throwaway folder.
  process.env.PROMPT_DATA_DIR = dataDir;
  // Nothing in this file may reach a real ComfyUI.
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url instanceof Request ? url.url : url);
    if (/:8188\b/.test(target)) throw new Error(`test reached a real ComfyUI address: ${target}`);
    return originalFetch(url, init);
  }) as typeof fetch;
  ({ runComfyUtilityGraph, setComfyUtilityPollMsForTest } =
    await import('./comfy-utility-graph-server'));
  setComfyUtilityPollMsForTest(10);
  ({ POST: sketchPost } = await import('../../app/api/still/sketch/route'));
  ({ POST: loraCheckPost } = await import('../../app/api/comfyui/lora-check/route'));
  ({ measureFaceMatchInComfy } = await import('../face/match-server'));
  ({ locateFaceInComfy } = await import('../face/locate-server'));
  ({ castcutFallbackCounts } = await import('../castcut/routes-server'));
  // That picture's own check: read as clean here, no model asked.
  const { setUntracedCheckDepsForTests } = await import('../adult/untraced-file-check-server');
  setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
  });
});

after(() => {
  setComfyUtilityPollMsForTest(undefined);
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
  /**
   * Abort the moment a history poll has been answered: the runner is then between polls. It must
   * cancel at once, not after its next 800 ms wait.
   */
  const abortAfterNextPoll = (controller: AbortController) =>
    new Promise<number>(resolve => {
      comfy.afterHistory = () => {
        comfy.afterHistory = null;
        controller.abort();
        resolve(Date.now());
      };
    });
  const settle = (run: Promise<unknown>) => run.then(() => null, (error: unknown) => error);

  it('takes only its own waiting prompt off the queue, at once, and stops polling', async () => {
    const controller = new AbortController();
    const aborted = abortAfterNextPoll(controller);
    const run = settle(
      runComfyUtilityGraph({
        baseUrl: comfy.url,
        label: 'sketch',
        prompt: graph,
        read: () => undefined,
        timeoutMs: 60_000,
        signal: controller.signal,
      })
    );
    const abortedAt = await aborted;
    assert.deepEqual(comfy.pending, ['app-1', 'owner-waiting'], 'it had jumped the owner’s job');
    const error = await run;
    const firstCancel = comfy.cancelLog()[0];
    assert.ok(firstCancel, 'a cancel was sent');
    assert.ok(
      firstCancel.at - abortedAt < 400,
      `cancelled ${firstCancel.at - abortedAt} ms after the abort (not after a full poll wait)`
    );
    assert.deepEqual(comfy.cancels(), [
      { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
    ]);
    assert.deepEqual(comfy.running, ['owner-running']);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
    const polls = comfy.historyPolls();
    await sleep(2000);
    assert.equal(comfy.historyPolls(), polls, 'no polling after the abort');
    assert.ok(error instanceof RequestAbandonedError);
  });

  it('interrupts its own running prompt by id on a ComfyUI that honours prompt_id (v0.3.57+)', async () => {
    comfy.running = [];
    comfy.startAtOnce = true;
    comfy.version = '0.3.57';
    const controller = new AbortController();
    const aborted = abortAfterNextPoll(controller);
    const run = settle(
      runComfyUtilityGraph({
        baseUrl: comfy.url,
        label: 'relight',
        prompt: graph,
        read: () => undefined,
        timeoutMs: 60_000,
        signal: controller.signal,
      })
    );
    const abortedAt = await aborted;
    assert.deepEqual(comfy.running, ['app-1']);
    const error = await run;
    assert.deepEqual(comfy.cancels(), [
      { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
      { method: 'POST', path: '/interrupt', body: { prompt_id: 'app-1' } },
    ]);
    assert.ok(comfy.cancelLog()[0]!.at - abortedAt < 400, 'at once');
    assert.deepEqual(comfy.running, []);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
    assert.ok(error instanceof RequestAbandonedError);
  });

  for (const version of ['0.3.56', null]) {
    it(`never interrupts on an older or unknown ComfyUI (${version ?? 'no version'}): its prompt is left to finish`, async () => {
      comfy.running = [];
      comfy.startAtOnce = true;
      comfy.version = version;
      const info = mock.method(console, 'info', () => undefined);
      try {
        const controller = new AbortController();
        const aborted = abortAfterNextPoll(controller);
        const run = settle(
          runComfyUtilityGraph({
            baseUrl: comfy.url,
            label: 'relight',
            prompt: graph,
            read: () => undefined,
            timeoutMs: 60_000,
            signal: controller.signal,
          })
        );
        await aborted;
        // The owner's job queued behind it would be the next to run: an untargeted interrupt
        // there stops whatever runs.
        const error = await run;
        assert.deepEqual(comfy.cancels(), [
          { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
        ]);
        assert.deepEqual(comfy.running, ['app-1'], 'left to finish');
        assert.deepEqual(comfy.pending, ['owner-waiting']);
        assert.ok(
          info.mock.calls.some(call => /left to finish/.test(String(call.arguments[0]))),
          'the log says it was left to finish'
        );
        assert.ok(error instanceof RequestAbandonedError);
      } finally {
        info.mock.restore();
      }
    });
  }

  it('queues nothing when the page went away before the prompt was sent', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await settle(
      runComfyUtilityGraph({
        baseUrl: comfy.url,
        label: 'face-check',
        prompt: graph,
        read: () => undefined,
        signal: controller.signal,
      })
    );
    assert.equal(comfy.log.filter(entry => entry.path === '/prompt').length, 0, 'nothing queued');
    assert.deepEqual(comfy.cancels(), []);
    assert.ok(error instanceof RequestAbandonedError);
  });

  it('keepResultOnAbort: a result ComfyUI wrote before the page went away is returned', async () => {
    const controller = new AbortController();
    const cut = { filename: 'scene-master-cut_00001_.png', subfolder: '', type: 'output' };
    // ComfyUI finishes the cut; the page goes as that answer goes out (before it is read).
    comfy.afterHistory = id => {
      if (comfy.finished.has(id)) {
        comfy.afterHistory = null;
        controller.abort();
      } else {
        comfy.pending = comfy.pending.filter(entry => entry !== id);
        comfy.finished.set(id, { cut: { images: [cut] } });
      }
    };
    const run = await runComfyUtilityGraph({
      baseUrl: comfy.url,
      label: 'scene-master-detail',
      prompt: graph,
      read: entry => (entry.outputs?.cut as { images?: (typeof cut)[] } | undefined)?.images?.[0],
      timeoutMs: 60_000,
      signal: controller.signal,
      keepResultOnAbort: true,
    });
    assert.deepEqual(run.result, cut);
    assert.equal(controller.signal.aborted, true);
  });

  it('keepResultOnAbort: a prompt left running (older ComfyUI) is waited for, its result returned', async () => {
    comfy.running = [];
    comfy.startAtOnce = true;
    comfy.version = '0.3.50';
    const info = mock.method(console, 'info', () => undefined);
    try {
      const controller = new AbortController();
      const cut = { filename: 'scene-master-cut_00002_.png', subfolder: '', type: 'output' };
      const aborted = abortAfterNextPoll(controller);
      const run = runComfyUtilityGraph({
        baseUrl: comfy.url,
        label: 'scene-master-detail',
        prompt: graph,
        read: entry => (entry.outputs?.cut as { images?: (typeof cut)[] } | undefined)?.images?.[0],
        timeoutMs: 60_000,
        signal: controller.signal,
        keepResultOnAbort: true,
      });
      await aborted;
      // It could not be taken off: it runs on and finishes a moment later.
      await comfy.waitFor(() => comfy.cancels().length > 0);
      await sleep(300);
      comfy.running = [];
      comfy.finished.set('app-1', { cut: { images: [cut] } });
      assert.deepEqual((await run).result, cut);
      assert.equal(
        comfy.cancels().some(entry => entry.path === '/interrupt'),
        false,
        'never interrupted'
      );
    } finally {
      info.mock.restore();
    }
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
      assert.equal(response.status, PAGE_GONE_STATUS);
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

  it('POST /api/comfyui/lora-check: the page goes away mid-render, its prompt is dequeued and it answers quietly', async () => {
    const errors = mock.method(console, 'error', () => undefined);
    const warnings = mock.method(console, 'warn', () => undefined);
    try {
      // The still's own graph, which the check replays with the LoRA.
      comfy.pngPrompt = JSON.stringify({
        '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
        '9': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: 'day' } },
      });
      const controller = new AbortController();
      // As its request's user: here no request is being answered that could say whose it is.
      const reply = runAsComfyOwner('', () => loraCheckPost(
        new Request('http://127.0.0.1/api/comfyui/lora-check', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            stillUrl: '/api/comfyui/view?filename=still.png&subfolder=&type=output',
            referenceUrl: '/api/comfyui/view?filename=plate.png&subfolder=&type=input',
            loraFilename: 'look.safetensors',
            strength: 0.8,
          }),
          signal: controller.signal,
        })
      ));
      await comfy.waitFor(() => comfy.historyPolls() >= 1);
      assert.deepEqual(comfy.pending, ['app-1', 'owner-waiting']);
      controller.abort();
      // Without the request's signal the check polls on for its 5-minute limit.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const response = await Promise.race([
        reply,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error('the check was still waiting on ComfyUI 10 s after its page went away')),
            10_000
          );
        }),
      ]).finally(() => clearTimeout(timer));
      assert.equal(response.status, PAGE_GONE_STATUS);
      assert.equal(await response.text(), '');
      // Only its own prompt, by id; the owner's jobs are left alone.
      assert.deepEqual(comfy.cancels(), [
        { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
      ]);
      assert.deepEqual(comfy.running, ['owner-running']);
      assert.deepEqual(comfy.pending, ['owner-waiting']);
      const polls = comfy.historyPolls();
      await sleep(1500);
      assert.equal(comfy.historyPolls(), polls, 'no polling after the page went away');
      assert.equal(errors.mock.callCount(), 0, 'an abandoned request logs no error');
      assert.equal(warnings.mock.callCount(), 0, 'nor a warning');
    } finally {
      errors.mock.restore();
      warnings.mock.restore();
    }
  });
});

/**
 * reference-check (and face-match, face-locate) hand the request's signal to the face checks. With
 * the Castcut pack, those first ask its /castcut/analyze route directly (no queue): that call
 * must stop with the page too, and must not fall back to queueing the face graph for nobody.
 */
describe("an abandoned Castcut pack face call (issue #142)", () => {
  const plate = '/api/comfyui/view?filename=plate.png&subfolder=&type=input';
  const still = '/api/comfyui/view?filename=still.png&subfolder=&type=output';

  const cases: Array<{ op: string; run: (signal: AbortSignal) => Promise<unknown> }> = [
    {
      op: 'face-distance',
      run: signal =>
        measureFaceMatchInComfy({
          referenceUrl: plate,
          imageUrl: still,
          comfyUrl: comfy.url,
          // reference-check's own limit: before the fix the call was held this long.
          timeoutMs: 60_000,
          signal,
        }),
    },
    {
      op: 'face-boxes',
      run: signal =>
        locateFaceInComfy({ imageUrl: plate, width: 64, height: 64, comfyUrl: comfy.url, signal }),
    },
  ];

  for (const { op, run } of cases) {
    it(`${op}: the page goes away, the pack call is closed and nothing is queued instead`, async () => {
      const errors = mock.method(console, 'error', () => undefined);
      const warnings = mock.method(console, 'warn', () => undefined);
      try {
        comfy.analyze = [];
        const fallbacksBefore = castcutFallbackCounts()[op] ?? 0;
        const controller = new AbortController();
        const result = run(controller.signal).then(
          () => null,
          (error: unknown) => error
        );
        await comfy.waitFor(() => comfy.analyze!.length === 1);
        assert.equal(comfy.analyze[0]!.op, op);
        controller.abort();
        // Before the fix the call ran to its own limit (30-60 s); only the abort closes it here.
        await comfy.waitFor(() => comfy.analyze![0]!.closedByCaller !== undefined, 5_000);
        const error = await result;
        assert.ok(error instanceof RequestAbandonedError, `stopped as abandoned (got ${String(error)})`);
        assert.equal(
          comfy.log.filter(entry => entry.path === '/prompt' || entry.path === '/upload/image').length,
          0,
          'no fallback graph queued'
        );
        assert.equal(castcutFallbackCounts()[op] ?? 0, fallbacksBefore, 'not counted as a fallback');
        assert.equal(errors.mock.callCount(), 0, 'an abandoned request logs no error');
        assert.equal(warnings.mock.callCount(), 0, 'nor a warning');
      } finally {
        errors.mock.restore();
        warnings.mock.restore();
      }
    });
  }
});

/**
 * The routes that hand their request's signal to a ComfyUI wait: each POST is wrapped with
 * stopsWithPage, so a page gone mid-wait gets the quiet 499 and its abort logs no error.
 */
const COMFY_WAIT_ROUTES = [
  'cast-voice/audition',
  'clip-voice',
  'comfyui/lora-check',
  'cut/reframe',
  'duo-still-check',
  'face-finish',
  'face-locate',
  'face-match',
  'film/narration',
  'film/score',
  'isolate-subject',
  'pose-detect',
  'reference-check',
  'scene-master',
  'shot-reframe',
  'still/relight',
  'still/sketch',
];

describe('the ComfyUI wait routes stop with the page (issue #142)', () => {
  for (const route of COMFY_WAIT_ROUTES) {
    it(`/api/${route}`, () => {
      const source = fs.readFileSync(
        path.join(process.cwd(), 'src', 'app', 'api', ...route.split('/'), 'route.ts'),
        'utf8'
      );
      assert.match(source, /^export const POST = stopsWithPage\(handlePost\);$/m);
      assert.doesNotMatch(source, /export async function POST\b/);
      assert.match(source, /signal: request\.signal/);
    });
  }
});
