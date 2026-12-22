/**
 * Slow ComfyUI reads (#294). A stand-in ComfyUI answers `/queue` and `/system_stats` after 8 s,
 * as a busy one did (6.2 s, 2026-12-12). Run paths (Scene runs, server takes, the render queue,
 * anything that decides whether to queue, wait, cancel or restart) wait for the answer; health
 * checks give up at their short limit and say they couldn't check. A read that fails is never an
 * empty queue, a lost job or a missing node, and a node lookup that failed is never cached.
 *
 * The clock is faked (setTimeout and AbortSignal.timeout), so 8 s take no time.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test';

import { saveEngineAddress } from '../server/engine-addresses';
import { cancelComfyPrompt } from './comfy-utility-graph-server';
import { readComfyVersion } from './targeted-interrupt';
import { confirmComfyPromptLost } from './status';
import { ensureComfyUiPoolStatsForQueue } from './pool';
import { phantomShotStatus } from '../video/phantom-server';
import { cancelComfyUiJobOnHost } from './job-cancel';
import { readFixAreaJob } from '../edit/fix-area-server';
import { fetchComfyQueueIdle, isComfyQueueIdle } from '../queue/held-max-queue';
import { fetchComfyNodeDefs } from './comfy-editor-workflows-server';
import { COMFY_RUN_READ_MS } from './read-limits';
import * as restartRoute from '../../app/api/comfyui/restart/route';

// Fix an area's and Phantom's result reads link the result to its source (the adult record): a
// throwaway data folder, never the checkout's.
const savedDataDir = process.env.PROMPT_DATA_DIR;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-read-limits-'));
process.env.PROMPT_DATA_DIR = dataDir;
after(async () => {
  (await import('../sqlite/studio-db')).closeStudioDb();
  if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const BASE = 'http://comfy-slow.test:8188';
const POOL = 'http://comfy-pool.test:8188';
saveEngineAddress('comfyui', BASE);

const SLOW_MS = 8_000;
/** Past the 10 s and 8 s limits Phantom's and Fix an area's queue reads had before. */
const SLOWER_MS = 12_000;

type Answer = { status?: number; body?: unknown; delayMs?: number };
type Route = (url: URL, init?: RequestInit) => Answer | undefined;

/** Global fetch answering by path, each answer after its delay on the fake clock. */
function standIn(route: Route) {
  const calls: Array<{ method: string; path: string; at: number }> = [];
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, at: clock.now });
    const answer = route(url, init) ?? { status: 404, body: {} };
    const signal = init?.signal;
    if (answer.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, answer.delayMs);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          { once: true }
        );
      });
    }
    return new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return calls;
}

/** Fake time: setTimeout and AbortSignal.timeout move only when `run` ticks. */
const clock = { now: 0 };

function fakeClock() {
  clock.now = 0;
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(AbortSignal, 'timeout', (ms: number) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      ms
    );
    return controller.signal;
  });
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

/** Runs `work` on the fake clock, ticking 100 ms at a time; resolves with its result and time. */
async function run<T>(work: () => Promise<T>, limitMs = 60_000): Promise<{ value: T; ms: number }> {
  let done = false;
  let value: T | undefined;
  let error: unknown;
  let ms = 0;
  void work().then(
    result => {
      done = true;
      value = result;
      ms = clock.now;
    },
    failure => {
      done = true;
      error = failure ?? new Error('rejected');
      ms = clock.now;
    }
  );
  for (let i = 0; i < 5; i += 1) await flush();
  while (!done && clock.now < limitMs) {
    mock.timers.tick(100);
    clock.now += 100;
    for (let i = 0; i < 5; i += 1) await flush();
  }
  if (!done) throw new Error(`still waiting after ${limitMs} ms`);
  if (error) throw error;
  return { value: value as T, ms };
}

beforeEach(() => fakeClock());
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

const slowQueue = (running: string[] = [], pending: string[] = []): Answer => ({
  delayMs: SLOW_MS,
  body: {
    queue_running: running.map((id, i) => [i, id, {}, {}, []]),
    queue_pending: pending.map((id, i) => [i, id, {}, {}, []]),
  },
});

describe('ComfyUI reads in run paths wait for a slow answer (#294)', () => {
  it('uses a 15 s limit', () => {
    assert.equal(COMFY_RUN_READ_MS, 15_000);
  });

  it('a Scene run cancel reads a queue that answers after 8 s, instead of leaving the prompt running', async () => {
    standIn((url, init) =>
      url.pathname === '/queue' && (init?.method ?? 'GET') === 'GET' ? slowQueue() : { body: {} }
    );
    const { value, ms } = await run(() => cancelComfyPrompt(BASE, 'scene-take-1', 'test'));
    assert.deepEqual(value, { stillQueued: false, leftRunning: false });
    assert.ok(ms >= 2 * SLOW_MS, `both queue reads were waited for (${ms} ms)`);
  });

  it('the cancel reads the version of a ComfyUI that answers /system_stats after 8 s', async () => {
    standIn(url =>
      url.pathname === '/system_stats'
        ? { delayMs: SLOW_MS, body: { system: { comfyui_version: '0.3.60' } } }
        : undefined
    );
    assert.equal((await run(() => readComfyVersion(BASE))).value, '0.3.60');
  });

  it('a server take is called lost only after the slow queue has answered', async () => {
    standIn(url =>
      url.pathname === '/queue' ? slowQueue() : url.pathname.startsWith('/history') ? { body: {} } : undefined
    );
    assert.equal((await run(() => confirmComfyPromptLost('gone-1', BASE, 0))).value, true);
  });

  it('the render queue picks a pool member whose stats come after 8 s, not "down"', async () => {
    standIn(url =>
      url.pathname === '/queue'
        ? slowQueue()
        : url.pathname === '/system_stats'
          ? { delayMs: SLOW_MS, body: { devices: [{ vram_free: 8e9, vram_total: 12e9 }] } }
          : undefined
    );
    const { value } = await run(() =>
      ensureComfyUiPoolStatsForQueue({ poolUrls: [POOL], maxCacheAgeMs: 0 })
    );
    const member = value?.find(stat => stat.url.startsWith(POOL));
    assert.equal(member?.ok, true);
    assert.equal(member?.queuePending, 0);
  });

  it('the render queue’s cancel stops its own running job when the queue answers after 8 s', async () => {
    const calls = standIn(url =>
      url.pathname === '/queue'
        ? slowQueue(['render-1'])
        : url.pathname === '/system_stats'
          ? { body: { system: { comfyui_version: '0.3.60' } } }
          : { body: {} }
    );
    const { value } = await run(() =>
      cancelComfyUiJobOnHost({ baseUrl: BASE, promptId: 'render-1' })
    );
    assert.deepEqual(value, { ok: true });
    assert.ok(calls.some(call => call.path === '/interrupt'), 'interrupted by its id');
  });

  it('Fix an area: a candidate in a queue that answers after 12 s is running', async () => {
    standIn(url =>
      url.pathname === '/queue'
        ? { ...slowQueue(['fix-1']), delayMs: SLOWER_MS }
        : url.pathname.startsWith('/history')
          ? { body: {} }
          : undefined
    );
    assert.deepEqual((await run(() => readFixAreaJob({ promptId: 'fix-1', comfyUrl: BASE }))).value, {
      status: 'running',
    });
  });

  it('a Phantom shot still in a queue that answers after 12 s is rendering, not lost', async () => {
    standIn(url =>
      url.pathname === '/queue'
        ? { ...slowQueue(['phantom-1']), delayMs: SLOWER_MS }
        : url.pathname.startsWith('/history')
          ? { body: {} }
          : undefined
    );
    assert.deepEqual((await run(() => phantomShotStatus('phantom-1', BASE))).value, {
      status: 'rendering',
    });
  });

  it('Fix an area: a 5xx history or queue is never "missing"', async () => {
    standIn(url =>
      url.pathname === '/queue'
        ? { status: 500, body: {} }
        : url.pathname.startsWith('/history')
          ? { body: {} }
          : undefined
    );
    await assert.rejects(
      run(() => readFixAreaJob({ promptId: 'fix-2', comfyUrl: BASE })),
      /queue didn't answer/
    );
    mock.timers.reset();
    mock.restoreAll();
    fakeClock();
    standIn(url => (url.pathname.startsWith('/history') ? { status: 502, body: {} } : undefined));
    await assert.rejects(
      run(() => readFixAreaJob({ promptId: 'fix-2', comfyUrl: BASE })),
      /history didn't answer/
    );
  });

  it('a pool member whose queue gives no counts is not picked as idle', async () => {
    standIn(url =>
      url.pathname === '/queue'
        ? { status: 500, body: {} }
        : url.pathname === '/system_stats'
          ? { body: { devices: [{ vram_free: 8e9, vram_total: 12e9 }] } }
          : undefined
    );
    const { value } = await run(() =>
      ensureComfyUiPoolStatsForQueue({ poolUrls: [POOL], maxCacheAgeMs: 0 })
    );
    assert.equal(value?.find(stat => stat.url.startsWith(POOL))?.ok, false);
  });

  it('a Phantom shot is never called lost on an unreadable queue answer', async () => {
    mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
      const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
      return path === '/queue'
        ? new Response('<html>busy</html>', { status: 200 })
        : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    await assert.rejects(run(() => phantomShotStatus('phantom-3', BASE)));
  });

  it('a Phantom shot is never called lost when the queue answers with an error', async () => {
    standIn(url =>
      url.pathname === '/queue'
        ? { status: 500, body: {} }
        : url.pathname.startsWith('/history')
          ? { body: {} }
          : undefined
    );
    await assert.rejects(run(() => phantomShotStatus('phantom-2', BASE)), /queue didn't answer/);
  });

  it('Restart waits for a slow queue and refuses while a job runs', async () => {
    const calls = standIn(url => (url.pathname === '/queue' ? slowQueue(['owner-job']) : undefined));
    const request = new Request('http://app.test/api/comfyui/restart', {
      method: 'POST',
      body: JSON.stringify({ comfyUrl: BASE }),
    });
    const { value: response } = await run(() => restartRoute.POST(request));
    assert.equal(response.status, 409);
    assert.equal(((await response.json()) as { busy?: boolean }).busy, true);
    assert.deepEqual(
      calls.map(call => call.path),
      ['/queue'],
      'no restart was asked for'
    );
  });

  it('Restart refuses when the queue could not be read, instead of reading it as empty', async () => {
    const calls = standIn(url => (url.pathname === '/queue' ? { status: 502, body: {} } : undefined));
    const request = new Request('http://app.test/api/comfyui/restart', {
      method: 'POST',
      body: JSON.stringify({ comfyUrl: BASE }),
    });
    const { value: response } = await run(() => restartRoute.POST(request));
    assert.equal(response.status, 409);
    const body = (await response.json()) as { unchecked?: boolean; error?: string };
    assert.equal(body.unchecked, true);
    assert.match(body.error ?? '', /Couldn’t read ComfyUI’s queue/);
    assert.deepEqual(
      calls.map(call => call.path),
      ['/queue']
    );
  });
});

describe('health checks keep their short limit and say they couldn’t check (#294)', () => {
  it('Hold Max reads the health check, gives up at 5 s, and holds instead of queueing as if idle', async () => {
    standIn(url =>
      url.pathname === '/api/health'
        ? { delayMs: SLOW_MS, body: { comfyui: { ok: true, queuePending: 0, queueRunning: 0 } } }
        : undefined
    );
    const { value, ms } = await run(() => fetchComfyQueueIdle());
    assert.equal(value, null, 'couldn’t check');
    assert.ok(ms <= 5_000 && ms < SLOW_MS, `gave up fast (${ms} ms)`);
  });

  it('a health answer without queue counts is not an idle queue', async () => {
    standIn(url => (url.pathname === '/api/health' ? { body: { comfyui: { ok: true } } } : undefined));
    assert.equal((await run(() => fetchComfyQueueIdle())).value, null);
    assert.equal(isComfyQueueIdle({}), false);
    assert.equal(isComfyQueueIdle({ queuePending: 0, queueRunning: 0 }), true);
  });
});

describe('a node lookup that failed is not cached as missing (#294)', () => {
  it('the ComfyUI editor’s node definitions: a failed answer is asked again', async () => {
    let fail = true;
    standIn(url =>
      url.pathname === '/object_info/CastcutSlowNode'
        ? fail
          ? { status: 500, body: {} }
          : { body: { CastcutSlowNode: { input: { required: {} } } } }
        : undefined
    );
    const first = (await run(() => fetchComfyNodeDefs(BASE, ['CastcutSlowNode']))).value;
    assert.equal(first.CastcutSlowNode, undefined);
    fail = false;
    const second = (await run(() => fetchComfyNodeDefs(BASE, ['CastcutSlowNode']))).value;
    assert.ok(second.CastcutSlowNode, 'found once ComfyUI answered');
  });
});
