/**
 * cancelComfyPrompt — how a server job's cancel signal (clip jobs, utility graphs) stops the app's
 * own ComfyUI prompt — and POST /api/comfyui/interrupt with a prompt id, against a stand-in
 * ComfyUI on a free local port that also holds the owner's jobs. `/interrupt` goes out only for
 * the app's own running prompt on a ComfyUI that honours `prompt_id` (v0.3.57+); an older or
 * unknown one would stop whatever runs, so the prompt is left to finish, and the log says so.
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
  running: string[] = [];
  pending: string[] = [];
  version: string | null = '0.3.60';
  queueReadable = true;

  async start() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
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
        if (method === 'GET' && url.pathname === '/queue') {
          if (!this.queueReadable) return json(500, {});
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
        return json(404, {});
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  interrupts(): unknown[] {
    return this.log
      .filter(entry => entry.method === 'POST' && entry.path === '/interrupt')
      .map(entry => entry.body);
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}

type Module = typeof import('./comfy-utility-graph-server');
let cancelComfyPrompt: Module['cancelComfyPrompt'];
let interruptPost: (request: Request) => Promise<Response>;
let comfy: StandInComfy;
const info = mock.method(console, 'info', () => undefined);
const originalComfyEnv = process.env.COMFYUI_API_URL;

before(async () => {
  ({ cancelComfyPrompt } = await import('./comfy-utility-graph-server'));
  ({ POST: interruptPost } = await import('../../app/api/comfyui/interrupt/route'));
});
after(() => {
  info.mock.restore();
  if (originalComfyEnv === undefined) delete process.env.COMFYUI_API_URL;
  else process.env.COMFYUI_API_URL = originalComfyEnv;
});
beforeEach(async () => {
  comfy = new StandInComfy();
  await comfy.start();
  process.env.COMFYUI_API_URL = comfy.url;
  info.mock.resetCalls();
});
afterEach(async () => {
  await comfy.close();
});

const loggedLeftToFinish = () =>
  info.mock.calls.some(call => /left to finish|couldn't be read/.test(String(call.arguments[0])));

describe('cancelComfyPrompt (a server job’s cancel)', () => {
  it('its own running prompt on v0.3.57+: interrupted by prompt_id', async () => {
    comfy.version = '0.3.57';
    comfy.running = ['app-1'];
    comfy.pending = ['owner-waiting'];
    await cancelComfyPrompt(comfy.url, 'app-1');
    assert.deepEqual(comfy.interrupts(), [{ prompt_id: 'app-1' }]);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
  });

  for (const version of ['0.3.56', null]) {
    it(`its own running prompt on an older or unknown ComfyUI (${version ?? 'no version'}): no interrupt, left to finish`, async () => {
      comfy.version = version;
      comfy.running = ['app-1'];
      comfy.pending = ['owner-waiting'];
      const result = await cancelComfyPrompt(comfy.url, 'app-1');
      assert.deepEqual(comfy.interrupts(), []);
      assert.deepEqual(comfy.running, ['app-1']);
      assert.deepEqual(comfy.pending, ['owner-waiting']);
      assert.equal(result?.leftRunning, true);
      assert.ok(loggedLeftToFinish());
    });
  }

  it('a queue it cannot read: no interrupt, said so', async () => {
    comfy.queueReadable = false;
    comfy.running = ['owner-running'];
    const result = await cancelComfyPrompt(comfy.url, 'app-1');
    assert.deepEqual(comfy.interrupts(), []);
    assert.deepEqual(comfy.running, ['owner-running']);
    assert.equal(result?.leftRunning, true);
    assert.ok(loggedLeftToFinish());
  });

  it('its own waiting prompt: deleted by id; the owner’s running job never interrupted', async () => {
    comfy.version = '0.3.40';
    comfy.running = ['owner-running'];
    comfy.pending = ['app-1', 'owner-waiting'];
    await cancelComfyPrompt(comfy.url, 'app-1');
    assert.deepEqual(comfy.interrupts(), []);
    assert.deepEqual(comfy.running, ['owner-running']);
    assert.deepEqual(comfy.pending, ['owner-waiting']);
  });
});

describe('POST /api/comfyui/interrupt with a prompt id', () => {
  const ask = (promptId: string) =>
    interruptPost(
      new Request('http://127.0.0.1/api/comfyui/interrupt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ promptId }),
      })
    );

  it('on an older ComfyUI: nothing sent, and the reply says it was left running', async () => {
    comfy.version = '0.3.50';
    comfy.running = ['owner-running'];
    const response = await ask('app-1');
    assert.deepEqual(await response.json(), { ok: true, leftRunning: true });
    assert.deepEqual(comfy.interrupts(), []);
    assert.deepEqual(comfy.running, ['owner-running']);
  });

  it('on v0.3.57+: sent with its prompt id', async () => {
    comfy.version = '0.3.57';
    comfy.running = ['app-1'];
    const response = await ask('app-1');
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(comfy.interrupts(), [{ prompt_id: 'app-1' }]);
  });
});
