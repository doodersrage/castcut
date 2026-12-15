/**
 * The question before "Interrupt queue": its words from the queue as read, and GET
 * /api/comfyui/interrupt (what ComfyUI runs and holds, each job marked Castcut's or not) against a
 * stand-in ComfyUI on a free local port.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import {
  interruptConfirmText,
  parseInterruptQueueRead,
  type InterruptQueueRead,
  type KnownQueueJob,
} from './interrupt-confirm';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const known =
  (jobs: Record<string, KnownQueueJob>) =>
  (promptId: string): KnownQueueJob | undefined =>
    jobs[promptId];

describe('interruptConfirmText', () => {
  it('names the running job by its label, with its progress, and counts the jobs Castcut didn’t start', () => {
    const read: InterruptQueueRead = {
      running: { promptId: 'p-ours', castcut: true },
      waiting: [
        { promptId: 'p-other-1', castcut: false },
        { promptId: 'p-ours-2', castcut: true },
        { promptId: 'p-other-2', castcut: false },
      ],
    };
    const text = interruptConfirmText(
      read,
      known({ 'p-ours': { label: 'Shot 4 take 2', percent: 60.4 } })
    );
    assert.equal(text.title, 'Stop “Shot 4 take 2” (60% done)?');
    assert.equal(text.body, "2 waiting jobs Castcut didn't start stay in ComfyUI's queue.");
    assert.equal(text.confirmLabel, 'Interrupt');
    assert.equal(text.cancelLabel, 'Keep running');
  });

  it('leaves out what it doesn’t know or has nothing in it: no progress, no foreign jobs', () => {
    const text = interruptConfirmText(
      { running: { promptId: 'p-ours', castcut: true }, waiting: [] },
      known({ 'p-ours': { label: 'Shot 4 take 2', percent: null } })
    );
    assert.equal(text.title, 'Stop “Shot 4 take 2”?');
    assert.equal('body' in text, false);
  });

  it('a job of Castcut’s with no label here: "the running job"', () => {
    const text = interruptConfirmText({
      running: { promptId: 'p-server-run', castcut: true },
      waiting: [{ promptId: 'p-x', castcut: true }],
    });
    assert.equal(text.title, 'Stop the running job?');
    assert.equal(text.body, undefined);
  });

  it('a running job Castcut didn’t start says so; one foreign waiting job is singular', () => {
    const text = interruptConfirmText({
      running: { promptId: 'p-other', castcut: false },
      waiting: [{ promptId: 'p-other-2', castcut: false }],
    });
    assert.equal(text.title, "Stop a job Castcut didn't start?");
    assert.equal(text.body, "1 waiting job Castcut didn't start stays in ComfyUI's queue.");
  });

  it('a job in this Gallery is Castcut’s even without the server’s record', () => {
    const text = interruptConfirmText(
      {
        running: { promptId: 'p-gallery', castcut: false },
        waiting: [{ promptId: 'p-gallery-2', castcut: false }],
      },
      known({ 'p-gallery': { label: 'Shot 1 take 1', percent: 0 }, 'p-gallery-2': {} })
    );
    assert.equal(text.title, 'Stop “Shot 1 take 1” (0% done)?');
    assert.equal(text.body, undefined);
  });

  it('nothing running: the plain question', () => {
    assert.equal(interruptConfirmText({ running: null, waiting: [] }).title, 'Stop the running job?');
  });

  it('the read failed or timed out: still asks, and says it couldn’t check', () => {
    const text = interruptConfirmText(null, known({ 'p-ours': { label: 'Shot 4 take 2' } }));
    assert.equal(text.title, 'Stop the running job?');
    assert.equal(text.body, "Couldn't check what's running on ComfyUI.");
    assert.equal(text.confirmLabel, 'Interrupt');
  });
});

describe('parseInterruptQueueRead', () => {
  it('takes the route’s answer and refuses anything else', () => {
    assert.deepEqual(
      parseInterruptQueueRead({
        ok: true,
        running: { promptId: 'a', castcut: true },
        waiting: [{ promptId: 'b', castcut: false }],
      }),
      { running: { promptId: 'a', castcut: true }, waiting: [{ promptId: 'b', castcut: false }] }
    );
    assert.deepEqual(parseInterruptQueueRead({ ok: true, running: null, waiting: [] }), {
      running: null,
      waiting: [],
    });
    assert.equal(parseInterruptQueueRead({ ok: false, error: 'x' }), null);
    assert.equal(parseInterruptQueueRead({ ok: true, running: { promptId: 1 }, waiting: [] }), null);
    assert.equal(parseInterruptQueueRead({ ok: true, running: null, waiting: [{}] }), null);
    assert.equal(parseInterruptQueueRead(null), null);
  });
});

describe('GET /api/comfyui/interrupt (what an interrupt would stop)', () => {
  let server: http.Server;
  let comfyUrl = '';
  let queue: { running: string[]; pending: string[]; status: number } = {
    running: [],
    pending: [],
    status: 200,
  };
  let posts = 0;
  let tempDir = '';
  const saved: Record<string, string | undefined> = {};
  const KEYS = ['PROMPT_DATA_DIR', 'COMFYUI_API_URL', 'PROMPT_AUTH_ENABLED', 'PROMPT_API_TOKEN'];
  let GET: (request: Request) => Promise<Response>;
  let owners: typeof import('../sqlite/comfy-file-owners');
  let db: typeof import('../sqlite/studio-db');

  before(async () => {
    ({ GET } = await import('../../app/api/comfyui/interrupt/route'));
    owners = await import('../sqlite/comfy-file-owners');
    db = await import('../sqlite/studio-db');
    server = http.createServer((req, res) => {
      if (req.method !== 'GET') posts += 1;
      if (req.url === '/queue' && req.method === 'GET') {
        res.writeHead(queue.status, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            queue_running: queue.running.map((id, i) => [i, id, {}, {}, []]),
            queue_pending: queue.pending.map((id, i) => [i + 1, id, {}, {}, []]),
          })
        );
      }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    comfyUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-interrupt-read-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = comfyUrl;
    delete process.env.PROMPT_AUTH_ENABLED;
    delete process.env.PROMPT_API_TOKEN;
    queue = { running: [], pending: [], status: 200 };
    posts = 0;
  });
  afterEach(() => {
    db.closeStudioDb();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const read = () => GET(new Request('http://127.0.0.1/api/comfyui/interrupt'));

  it('marks each job Castcut queued (the server’s record) and sends ComfyUI nothing', async () => {
    owners.recordComfyJobOwner('p-ours', '', { comfyUrl });
    owners.recordComfyJobOwner('p-ours-2', '', { comfyUrl });
    queue.running = ['p-ours'];
    queue.pending = ['p-other-1', 'p-ours-2', 'p-other-2'];
    const response = await read();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(parseInterruptQueueRead(body), {
      running: { promptId: 'p-ours', castcut: true },
      waiting: [
        { promptId: 'p-other-1', castcut: false },
        { promptId: 'p-ours-2', castcut: true },
        { promptId: 'p-other-2', castcut: false },
      ],
    });
    assert.equal(posts, 0);
    assert.equal(
      interruptConfirmText(parseInterruptQueueRead(body)).body,
      "2 waiting jobs Castcut didn't start stay in ComfyUI's queue."
    );
  });

  it('nothing on ComfyUI: nothing running, nothing waiting', async () => {
    assert.deepEqual(parseInterruptQueueRead(await (await read()).json()), {
      running: null,
      waiting: [],
    });
  });

  it('ComfyUI’s queue unreadable: 502, so the page says it couldn’t check', async () => {
    queue.status = 500;
    const response = await read();
    assert.equal(response.status, 502);
    assert.equal(parseInterruptQueueRead(await response.json()), null);
  });

  it('with sign-in on, only those who may stop the whole queue may read it (403)', async () => {
    process.env.PROMPT_AUTH_ENABLED = '1';
    assert.equal((await read()).status, 403);
  });
});
