/**
 * cancelComfyUiJobOnHost against a stand-in ComfyUI on a free local port that also holds the
 * owner's own jobs. `/interrupt` goes out only when the queue shows this prompt running and the
 * ComfyUI honours `prompt_id` (v0.3.57+, targeted-interrupt.ts); an older or unknown ComfyUI would
 * stop whatever runs — the owner's job — so the prompt is left to finish. Never the real ComfyUI.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

const deleteComfyUiHistoryItems = mock.fn(async (_base: string, _ids: string[]) => {});
mock.module('./status', { namedExports: { deleteComfyUiHistoryItems } });

type Logged = { method: string; path: string; body: unknown };

class StandInComfy {
  server!: http.Server;
  url = '';
  log: Logged[] = [];
  running: string[] = [];
  pending: string[] = [];
  version: string | null = '0.3.60';
  /** Routes that answer 500 ('fail') or drop the connection ('drop'). */
  failing = new Map<string, 'fail' | 'drop'>();

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://stand-in');
        const text = Buffer.concat(chunks).toString('utf8');
        let body: unknown = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        const method = req.method ?? 'GET';
        this.log.push({ method, path: url.pathname, body });
        const failure = this.failing.get(`${method} ${url.pathname}`);
        if (failure === 'drop') return req.socket.destroy();
        const json = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        if (failure === 'fail') return json(500, { error: 'failed' });
        if (method === 'GET' && url.pathname === '/queue') {
          return json(200, {
            queue_running: this.running.map((id, i) => [i, id, {}, {}, []]),
            queue_pending: this.pending.map((id, i) => [i, id, {}, {}, []]),
          });
        }
        if (method === 'POST' && url.pathname === '/queue') {
          const ids = (body as { delete?: string[] } | null)?.delete ?? [];
          this.pending = this.pending.filter(id => !ids.includes(id));
          return json(200, {});
        }
        if (method === 'POST' && url.pathname === '/interrupt') {
          const id = (body as { prompt_id?: string } | null)?.prompt_id;
          const targeted =
            this.version !== null && !/^0\.3\.(?:[0-4]?\d|5[0-6])$/.test(this.version);
          // An older ComfyUI stops whatever runs, whatever the body says.
          this.running = id && targeted ? this.running.filter(entry => entry !== id) : [];
          return json(200, {});
        }
        if (url.pathname === '/system_stats') {
          return json(200, { system: this.version ? { comfyui_version: this.version } : {} });
        }
        return json(404, { error: 'not here' });
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  posts(path: string): Logged[] {
    return this.log.filter(entry => entry.method === 'POST' && entry.path === path);
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}

describe('cancelComfyUiJobOnHost', async () => {
  const { cancelComfyUiJobOnHost } = await import('./job-cancel');
  let comfy: StandInComfy;
  const info = mock.method(console, 'info', () => undefined);

  beforeEach(async () => {
    comfy = new StandInComfy();
    await comfy.start();
    info.mock.resetCalls();
  });
  afterEach(async () => {
    await comfy.close();
  });

  it('rejects a blank prompt id without making any request', async () => {
    const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: '  ' });
    assert.deepEqual(result, { ok: false, error: 'Missing prompt id.' });
    assert.equal(comfy.log.length, 0);
  });

  it('a waiting job: taken off by its id, nothing interrupted, the owner’s running job untouched', async () => {
    comfy.running = ['owner-running'];
    comfy.pending = ['app-1', 'owner-waiting'];
    const result = await cancelComfyUiJobOnHost({ baseUrl: `${comfy.url}/`, promptId: 'app-1' });
    assert.deepEqual(result, { ok: true });
    assert.equal(comfy.posts('/api/jobs/app-1/cancel').length, 1);
    assert.deepEqual(
      comfy.posts('/queue').map(entry => entry.body),
      [{ delete: ['app-1'] }]
    );
    assert.equal(comfy.posts('/interrupt').length, 0);
    assert.deepEqual(comfy.running, ['owner-running']);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
  });

  it('its own running job on v0.3.57+: interrupted by prompt_id, the owner’s waiting job kept', async () => {
    comfy.version = '0.3.57';
    comfy.running = ['app-1'];
    comfy.pending = ['owner-waiting'];
    const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(
      comfy.posts('/interrupt').map(entry => entry.body),
      [{ prompt_id: 'app-1' }]
    );
    assert.deepEqual(comfy.running, []);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
  });

  for (const version of ['0.3.56', null]) {
    it(`its own running job on an older or unknown ComfyUI (${version ?? 'no version'}): no interrupt, left to finish`, async () => {
      comfy.version = version;
      comfy.running = ['app-1'];
      comfy.pending = ['owner-waiting'];
      const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
      assert.deepEqual(result, { ok: true, leftRunning: true });
      assert.equal(comfy.posts('/interrupt').length, 0);
      assert.deepEqual(comfy.running, ['app-1']);
      assert.deepEqual(comfy.pending, ['owner-waiting']);
      assert.ok(info.mock.calls.some(call => /left to finish/.test(String(call.arguments[0]))));
    });
  }

  it('the owner’s job running, not this one: never interrupted, on any version', async () => {
    for (const version of ['0.3.40', '0.3.60']) {
      comfy.version = version;
      comfy.running = ['owner-running'];
      comfy.pending = ['app-1'];
      const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
      assert.deepEqual(result, { ok: true });
      assert.equal(comfy.posts('/interrupt').length, 0, version);
      assert.deepEqual(comfy.running, ['owner-running'], version);
    }
  });

  it('a queue it cannot read: no interrupt, and a distinct "could not check" result, logged', async () => {
    comfy.running = ['owner-running'];
    comfy.failing.set('GET /queue', 'fail');
    const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
    assert.deepEqual(result, { ok: true, leftRunning: true, couldNotCheck: true });
    assert.equal(comfy.posts('/interrupt').length, 0);
    assert.deepEqual(comfy.running, ['owner-running']);
    assert.ok(info.mock.calls.some(call => /couldn't be read/.test(String(call.arguments[0]))));
  });

  it('tolerates an older ComfyUI with no jobs API', async () => {
    comfy.failing.set('POST /api/jobs/app-1/cancel', 'drop');
    comfy.pending = ['app-1'];
    const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(comfy.pending, []);
  });

  it('fails when the queue delete fails and nothing was interrupted', async () => {
    comfy.failing.set('POST /queue', 'fail');
    const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
    assert.deepEqual(result, { ok: false, error: 'ComfyUI cancel failed.' });
  });

  it('succeeds when the delete fails but its own running job was interrupted', async () => {
    comfy.failing.set('POST /queue', 'drop');
    comfy.running = ['app-1'];
    const result = await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'app-1' });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(comfy.running, []);
  });

  it('a prompt left running: its history is pruned again once it has finished', async () => {
    const { pruneHistoryWhenFinished } = await import('./job-cancel');
    comfy.running = ['app-1'];
    const before = deleteComfyUiHistoryItems.mock.calls.length;
    const pruned = pruneHistoryWhenFinished(comfy.url, 'app-1', { pollMs: 20, maxMs: 5000 });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(deleteComfyUiHistoryItems.mock.calls.length, before, 'not while it runs');
    comfy.running = [];
    assert.equal(await pruned, 'pruned');
    assert.equal(deleteComfyUiHistoryItems.mock.calls.length, before + 1);
    assert.deepEqual(deleteComfyUiHistoryItems.mock.calls[before]?.arguments, [comfy.url, ['app-1']]);
  });

  it('a prompt still running past the limit: gives up without pruning', async () => {
    const { pruneHistoryWhenFinished } = await import('./job-cancel');
    comfy.running = ['app-1'];
    const before = deleteComfyUiHistoryItems.mock.calls.length;
    assert.equal(
      await pruneHistoryWhenFinished(comfy.url, 'app-1', { pollMs: 20, maxMs: 100 }),
      'gave-up'
    );
    assert.equal(deleteComfyUiHistoryItems.mock.calls.length, before);
  });

  it('prunes history when deleteHistory is set, and skips it otherwise', async () => {
    const before = deleteComfyUiHistoryItems.mock.calls.length;
    await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'p1' });
    assert.equal(deleteComfyUiHistoryItems.mock.calls.length, before);
    await cancelComfyUiJobOnHost({ baseUrl: comfy.url, promptId: 'p1', deleteHistory: true });
    assert.equal(deleteComfyUiHistoryItems.mock.calls.length, before + 1);
    assert.deepEqual(deleteComfyUiHistoryItems.mock.calls[before]?.arguments, [comfy.url, ['p1']]);
  });
});

describe('honoursTargetedInterrupt', async () => {
  const { honoursTargetedInterrupt, parseComfyVersion } = await import('./targeted-interrupt');
  it('v0.3.57 and later only; unknown is no', () => {
    for (const yes of ['0.3.57', 'v0.3.57', '0.3.60', '0.4.0', '1.0.0', '0.3.57-rc1']) {
      assert.equal(honoursTargetedInterrupt(yes), true, yes);
    }
    for (const no of ['0.3.56', '0.3.9', '0.2.99', '', 'unknown', null, undefined, 3]) {
      assert.equal(honoursTargetedInterrupt(no), false, String(no));
    }
    assert.deepEqual(parseComfyVersion('v0.3.68'), [0, 3, 68]);
  });
});
