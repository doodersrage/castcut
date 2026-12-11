import http from 'node:http';
import sharp from 'sharp';
import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { gotoStable } from './helpers/navigation';
import { isolateServerStorage } from './helpers/storage';

/**
 * Issue #142: a page that goes away while the server waits on ComfyUI for it. The page asks for
 * a sketch (POST /api/still/sketch, queued at the front), and closes while the server polls.
 * The server takes its own prompt off ComfyUI's queue — by its id, nothing else — and stops
 * polling. The stand-in at the test server's ComfyUI address has the owner's own jobs in its
 * queue too (one rendering, one waiting): they are never deleted or interrupted.
 */

test.describe.configure({ mode: 'serial' });

type Logged = { method: string; path: string; body: unknown };

/** A ComfyUI that never finishes the app's prompt, with the owner's jobs around it. */
async function startStandIn() {
  const state = {
    log: [] as Logged[],
    running: ['owner-running'],
    pending: ['owner-waiting'],
    appPrompts: [] as string[],
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://stand-in');
      const text = Buffer.concat(chunks).toString('utf8');
      let body: unknown = null;
      if (!String(req.headers['content-type'] ?? '').includes('multipart')) {
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
      }
      state.log.push({ method: req.method ?? 'GET', path: url.pathname, body });
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (req.method === 'POST' && url.pathname === '/prompt') {
        const id = `app-${state.appPrompts.length + 1}`;
        state.appPrompts.push(id);
        const front = (body as { front?: unknown } | null)?.front === true;
        state.pending = front ? [id, ...state.pending] : [...state.pending, id];
        return json(200, { prompt_id: id, number: 0, node_errors: {} });
      }
      if (url.pathname.startsWith('/history/')) return json(200, {});
      if (req.method === 'GET' && url.pathname === '/queue') {
        return json(200, {
          queue_running: state.running.map((id, i) => [i, id, {}, {}, []]),
          queue_pending: state.pending.map((id, i) => [i, id, {}, {}, []]),
        });
      }
      if (req.method === 'POST' && url.pathname === '/queue') {
        const ids = (body as { delete?: string[] } | null)?.delete ?? [];
        state.pending = state.pending.filter(id => !ids.includes(id));
        return json(200, {});
      }
      if (req.method === 'POST' && url.pathname === '/interrupt') {
        const id = (body as { prompt_id?: string } | null)?.prompt_id;
        state.running = id ? state.running.filter(entry => entry !== id) : [];
        return json(200, {});
      }
      if (url.pathname === '/models/checkpoints') {
        return json(200, ['Qwen-Rapid-AIO-NSFW-v23.safetensors']);
      }
      if (req.method === 'POST' && url.pathname === '/upload/image') {
        return json(200, { name: 'castcut-sketch-standin.png', subfolder: '', type: 'input' });
      }
      if (url.pathname === '/system_stats') {
        return json(200, { system: {}, devices: [] });
      }
      return json(404, { error: 'not here' });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(new URL(FAKE_COMFY_URL).port), '127.0.0.1', resolve);
  });
  return {
    state,
    historyPolls: () => state.log.filter(entry => entry.path.startsWith('/history/')).length,
    cancels: () =>
      state.log.filter(
        entry =>
          entry.method === 'POST' &&
          (entry.path === '/interrupt' ||
            (entry.path === '/queue' && entry.body !== null) ||
            entry.path.startsWith('/api/jobs/'))
      ),
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test('a page that goes away takes its own ComfyUI prompt off the queue, and nothing else', async ({
  page,
  context,
}) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  const comfy = await startStandIn();
  try {
    await gotoStable(page, '/queue');
    const drawing = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 120, b: 160 } },
    })
      .png()
      .toBuffer();
    // The page asks for a sketch and doesn't wait for it here: it is about to go away.
    await page.evaluate(async base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const form = new FormData();
      form.set('image', new Blob([bytes], { type: 'image/png' }), 'sketch.png');
      form.set('words', 'a lamp on the table');
      void fetch('/api/still/sketch', { method: 'POST', body: form }).catch(() => undefined);
    }, drawing.toString('base64'));
    await expect.poll(() => comfy.historyPolls(), { timeout: 30_000 }).toBeGreaterThan(0);
    // The sketch jumped the owner's waiting job (front: true).
    expect(comfy.state.pending).toEqual(['app-1', 'owner-waiting']);

    // The page goes away mid-request.
    const other = await context.newPage();
    await page.close();

    await expect.poll(() => comfy.cancels().length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(comfy.cancels()).toEqual([
      { method: 'POST', path: '/queue', body: { delete: ['app-1'] } },
    ]);
    expect(comfy.state.running).toEqual(['owner-running']);
    expect(comfy.state.pending).toEqual(['owner-waiting']);
    // Polling stopped: no more history reads for a while after the cancel.
    const polls = comfy.historyPolls();
    await other.waitForTimeout(3000);
    expect(comfy.historyPolls()).toBe(polls);
    await other.close();
  } finally {
    await comfy.close();
  }
});
