/**
 * Interrupt with several ComfyUIs (#369, the owner's answer 2026-12-15, option 1): one button
 * that stops the job on whichever ComfyUI is rendering it. The owner's tests: one ComfyUI; two
 * with one rendering; two both rendering; a machine that doesn't answer — the words, and the
 * route (the stop goes to the picked machine only, never claimed when it didn't happen).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import {
  interruptQuestion,
  parseInterruptPoolRead,
  type InterruptMemberRead,
} from './interrupt-confirm';
import {
  formatPoolQueueTotal,
  poolHasStoppableJob,
  poolQueueBreakdown,
  summarizePoolQueueDepth,
} from './host-ready';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const A = 'http://10.0.0.5:8188';
const B = 'http://10.0.0.6:8188';
const member = (
  url: string,
  running: InterruptMemberRead['running'],
  waiting: InterruptMemberRead['waiting'] = []
): InterruptMemberRead => ({ url, label: url.slice(7), ok: true, running, waiting });
const down = (url: string): InterruptMemberRead => ({
  url,
  label: url.slice(7),
  ok: false,
  running: null,
  waiting: [],
});
const kitchen = (id: string) =>
  id === 'p-kitchen' ? { label: 'Shot · Kitchen', percent: 40 } : undefined;

describe('interruptQuestion (several ComfyUIs, #369)', () => {
  it('one ComfyUI: the #368 words, no machine named; the stop is that job on it', () => {
    const q = interruptQuestion(
      {
        members: [
          member(A, { promptId: 'p-kitchen', castcut: true }, [
            { promptId: 'p-2', castcut: true },
            { promptId: 'x-1', castcut: false },
          ]),
        ],
      },
      kitchen
    );
    assert.equal(q.title, 'Stop “Shot · Kitchen” (40% done)?');
    assert.equal(
      q.body,
      "Its progress is lost. Castcut's 1 waiting job carries on. 1 job Castcut didn't start stays in ComfyUI's queue."
    );
    assert.equal(q.confirmLabel, 'Stop this render');
    assert.equal(q.cancelLabel, 'Keep running');
    assert.deepEqual(q.stop, { kind: 'job', url: A, promptId: 'p-kitchen' });

    const idle = interruptQuestion({ members: [member(A, null)] });
    assert.equal(idle.title, 'Nothing is rendering right now.');
    assert.equal(idle.confirmLabel, undefined);
    assert.deepEqual(idle.stop, { kind: 'none' });
  });

  it('one ComfyUI not read: asked as before, whatever it runs', () => {
    for (const read of [null, { members: [down(A)] }]) {
      const q = interruptQuestion(read, undefined, { url: A });
      assert.equal(q.title, 'Stop the running job?');
      assert.equal(q.body, "Couldn't check what's running on ComfyUI.");
      assert.deepEqual(q.stop, { kind: 'whatever-runs', url: A });
    }
  });

  it('two, one rendering: the machine named; the stop is that job, there only', () => {
    const q = interruptQuestion(
      {
        members: [
          member(A, null, [{ promptId: 'p-3', castcut: true }]),
          member(B, { promptId: 'p-kitchen', castcut: true, run: 'pauses' }, [
            { promptId: 'x-1', castcut: false },
            { promptId: 'x-2', castcut: false },
          ]),
        ],
      },
      kitchen
    );
    assert.equal(q.title, 'Stop “Shot · Kitchen” (40% done) on 10.0.0.6:8188?');
    assert.equal(
      q.body,
      "Its progress is lost. The run pauses. Castcut's 1 waiting job carries on. 2 jobs Castcut didn't start stay in ComfyUI's queue."
    );
    assert.deepEqual(q.stop, { kind: 'job', url: B, promptId: 'p-kitchen' });

    const foreign = interruptQuestion({
      members: [member(A, null), member(B, { promptId: 'x-run', castcut: false })],
    });
    assert.equal(foreign.title, 'Stop the running job on 10.0.0.6:8188?');
    assert.equal(foreign.body, "This job wasn't started by Castcut. Its progress is lost.");
    // Keep running stays the answer offered first (danger tone: Cancel has the focus).
    assert.equal(foreign.cancelLabel, 'Keep running');
  });

  it('two, both rendering: each running job listed with its machine, and you pick (never guessed)', () => {
    const q = interruptQuestion(
      {
        members: [
          member(A, { promptId: 'p-kitchen', castcut: true, run: 'other-take' }),
          member(B, { promptId: 'x-run', castcut: false }, [{ promptId: 'p-4', castcut: true }]),
        ],
      },
      kitchen
    );
    assert.equal(q.title, '2 machines are rendering. Which job do you want to stop?');
    assert.equal(
      q.body,
      "Its progress is lost. The other job keeps running. Castcut's 1 waiting job carries on."
    );
    assert.equal(q.stop.kind, 'pick');
    assert.deepEqual(q.stop.kind === 'pick' ? q.stop.choices : null, [
      {
        url: A,
        promptId: 'p-kitchen',
        text: '“Shot · Kitchen” (40% done) on 10.0.0.5:8188',
        note: "The run goes on with this shot's other take, or pauses if that one fails too.",
      },
      {
        url: B,
        promptId: 'x-run',
        text: 'The running job on 10.0.0.6:8188',
        note: "This job wasn't started by Castcut.",
      },
    ]);
  });

  it('a machine that doesn’t answer: said, and nothing there is stopped or claimed stopped', () => {
    const q = interruptQuestion(
      { members: [member(A, { promptId: 'p-kitchen', castcut: true }), down(B)] },
      kitchen
    );
    assert.equal(q.title, 'Stop “Shot · Kitchen” (40% done) on 10.0.0.5:8188?');
    assert.equal(
      q.body,
      "Its progress is lost. Couldn't reach 10.0.0.6:8188, so nothing there was checked or stopped."
    );
    assert.deepEqual(q.stop, { kind: 'job', url: A, promptId: 'p-kitchen' });

    const idle = interruptQuestion({ members: [member(A, null), down(B)] });
    assert.equal(idle.title, 'Nothing is rendering on 10.0.0.5:8188.');
    assert.equal(idle.body, "Couldn't reach 10.0.0.6:8188, so nothing there was checked or stopped.");
    assert.deepEqual(idle.stop, { kind: 'none' });
    assert.equal(idle.cancelLabel, 'Close');

    const none = interruptQuestion({ members: [down(A), down(B)] });
    assert.equal(none.title, "Couldn't reach any ComfyUI.");
    assert.equal(none.body, 'Nothing was checked or stopped.');
    assert.deepEqual(none.stop, { kind: 'none' });

    // The whole read failed with several: nothing is guessed, only Close.
    const failed = interruptQuestion(null, undefined, { several: true });
    assert.equal(failed.title, "Couldn't check what's running on ComfyUI.");
    assert.deepEqual(failed.stop, { kind: 'none' });
  });
});

describe('the Queue strip with several ComfyUIs (#369)', () => {
  const summary = summarizePoolQueueDepth([
    { url: A, ok: true, queueRunning: 1, queuePending: 2 },
    { url: B, ok: false, queueRunning: 0, queuePending: 0 },
  ]);
  it('the count stays a total; each machine’s share is the breakdown', () => {
    assert.equal(formatPoolQueueTotal(summary), 'ComfyUI queue: 1 running · 2 pending');
    assert.deepEqual(poolQueueBreakdown(summary), [
      '10.0.0.5:8188: 1 running · 2 pending',
      "10.0.0.6:8188: couldn't be reached",
    ]);
    assert.deepEqual(
      poolQueueBreakdown(summarizePoolQueueDepth([{ url: A, queueRunning: 1 }])),
      []
    );
  });
  it('Interrupt shows only when a machine that answered is rendering', () => {
    assert.equal(poolHasStoppableJob(summary), true);
    const waitingOnly = summarizePoolQueueDepth([
      { url: A, ok: true, queueRunning: 0, queuePending: 3 },
      { url: B, ok: false, queueRunning: 1, queuePending: 0 },
    ]);
    assert.equal(poolHasStoppableJob(waitingOnly), false);
  });
});

describe('/api/comfyui/interrupt with a pool (#369)', () => {
  type Stand = {
    server: http.Server;
    url: string;
    running: string[];
    pending: string[];
    version: string | null;
    interrupts: unknown[];
  };
  const stands: Stand[] = [];
  let deadUrl = '';
  let tempDir = '';
  const saved: Record<string, string | undefined> = {};
  const KEYS = [
    'PROMPT_DATA_DIR',
    'COMFYUI_API_URL',
    'COMFYUI_POOL',
    'PROMPT_AUTH_ENABLED',
    'PROMPT_API_TOKEN',
  ];
  let route: typeof import('../../app/api/comfyui/interrupt/route');
  let db: typeof import('../sqlite/studio-db');

  const startStand = async (): Promise<Stand> => {
    const stand = { running: [], pending: [], version: null, interrupts: [] } as unknown as Stand;
    stand.server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => (raw += chunk));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/queue') {
          return res.end(
            JSON.stringify({
              queue_running: stand.running.map((id, i) => [i, id, {}, {}, []]),
              queue_pending: stand.pending.map((id, i) => [i + 1, id, {}, {}, []]),
            })
          );
        }
        if (req.url === '/system_stats') {
          return res.end(
            JSON.stringify({ system: stand.version ? { comfyui_version: stand.version } : {} })
          );
        }
        if (req.url === '/interrupt' && req.method === 'POST') {
          stand.interrupts.push(raw ? JSON.parse(raw) : {});
          return res.end('{}');
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => stand.server.listen(0, '127.0.0.1', resolve));
    stand.url = `http://127.0.0.1:${(stand.server.address() as AddressInfo).port}`;
    return stand;
  };

  before(async () => {
    route = await import('../../app/api/comfyui/interrupt/route');
    db = await import('../sqlite/studio-db');
    stands.push(await startStand(), await startStand());
    // A machine that doesn't answer: a port that was just free.
    const probe = http.createServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    deadUrl = `http://127.0.0.1:${(probe.address() as AddressInfo).port}`;
    await new Promise<void>(resolve => probe.close(() => resolve()));
  });
  after(async () => {
    for (const stand of stands) {
      stand.server.closeAllConnections();
      await new Promise<void>(resolve => stand.server.close(() => resolve()));
    }
  });
  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-interrupt-pool-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = stands[0]!.url;
    process.env.COMFYUI_POOL = `${stands[0]!.url},${stands[1]!.url}`;
    delete process.env.PROMPT_AUTH_ENABLED;
    delete process.env.PROMPT_API_TOKEN;
    for (const stand of stands) {
      stand.running = [];
      stand.pending = [];
      stand.version = null;
      stand.interrupts = [];
    }
  });
  afterEach(() => {
    db.closeStudioDb();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const readPool = async () =>
    parseInterruptPoolRead(
      await (await route.GET(new Request('http://127.0.0.1/api/comfyui/interrupt?pool=1'))).json()
    );
  const stop = (comfyUrl: string, runningPromptId: string) =>
    route.POST(
      new Request('http://127.0.0.1/api/comfyui/interrupt', {
        method: 'POST',
        body: JSON.stringify({ comfyUrl, runningPromptId }),
      })
    );
  const interrupts = () => stands.map(stand => stand.interrupts);

  it('one ComfyUI (no pool): read and stopped as the one the page uses', async () => {
    delete process.env.COMFYUI_POOL;
    const [one] = stands;
    one!.running = ['x-run'];
    const read = await readPool();
    assert.deepEqual(read?.members.map(m => [m.url, m.ok, m.running?.promptId]), [
      [one!.url, true, 'x-run'],
    ]);
    assert.equal((await stop(one!.url, 'x-run')).status, 200);
    assert.deepEqual(interrupts(), [[{}], []]);
  });

  it('two, one rendering: read each; the stop goes to that machine only, by its id where it can', async () => {
    const [a, b] = stands;
    a!.pending = ['p-wait'];
    b!.running = ['x-run'];
    b!.version = '0.3.60';
    const read = await readPool();
    assert.deepEqual(read?.members.map(m => [m.url, m.ok, m.running?.promptId ?? null]), [
      [a!.url, true, null],
      [b!.url, true, 'x-run'],
    ]);
    assert.equal((await stop(b!.url, 'x-run')).status, 200);
    assert.deepEqual(interrupts(), [[], [{ prompt_id: 'x-run' }]]);
  });

  it('two, both rendering: the one picked is stopped, the other never', async () => {
    const [a, b] = stands;
    a!.running = ['p-a'];
    b!.running = ['p-b'];
    const read = await readPool();
    const q = interruptQuestion(read);
    assert.equal(q.stop.kind, 'pick');
    assert.equal((await stop(a!.url, 'p-a')).status, 200);
    assert.deepEqual(interrupts(), [[{}], []]);
  });

  it('the picked job no longer running there: 409, nothing sent', async () => {
    const [a] = stands;
    a!.running = ['p-next'];
    const response = await stop(a!.url, 'p-gone');
    assert.equal(response.status, 409);
    assert.deepEqual(interrupts(), [[], []]);
  });

  it('a machine that doesn’t answer: said in the read; a stop there is refused, never claimed', async () => {
    process.env.COMFYUI_POOL = `${stands[0]!.url},${deadUrl}`;
    stands[0]!.running = ['p-a'];
    const read = await readPool();
    assert.deepEqual(read?.members.map(m => [m.url, m.ok]), [
      [stands[0]!.url, true],
      [deadUrl, false],
    ]);
    const response = await stop(deadUrl, 'p-a');
    assert.equal(response.status, 502);
    assert.match(((await response.json()) as { error: string }).error, /Nothing was stopped/);
    assert.deepEqual(interrupts(), [[], []]);
  });

  it('a ComfyUI not in the pool is never sent a stop (400)', async () => {
    process.env.COMFYUI_POOL = stands[0]!.url;
    stands[1]!.running = ['p-b'];
    assert.equal((await stop(stands[1]!.url, 'p-b')).status, 400);
    assert.deepEqual(interrupts(), [[], []]);
  });
});
