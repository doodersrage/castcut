/**
 * #632: sign-in on and no server token. The scheduled batch's tick was refused by its own route
 * every minute before anything looked at the schedule, so an install with nothing scheduled was
 * told its batch didn't run. The real start-up (instrumentation.ts) is run and its ticks fired; a
 * call to one of the app's routes meets the real sign-in gate.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { NextRequest } from 'next/server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const APP = 'http://127.0.0.1:45873';
const TICK_MS = 60_000;
const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'PROMPT_API_URL',
  'PROMPT_SESSION_SECRET',
  'SERVER_SCHEDULED_BATCH',
  'SERVER_SCHEDULED_BATCH_INTERVAL_MIN',
  'CASTCUT_RUN_WATCH',
  'NEXT_RUNTIME',
  'PORT',
] as const;
const SAVED = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
let tempDir = '';

describe('the scheduled batch’s tick, sign-in on and no token (#632)', async () => {
  const { closeStudioDb } = await import('../sqlite/studio-db');
  const auth = await import('../auth/store');
  const { proxy } = await import('@/proxy');
  const { readServerNotices } = await import('../sqlite/server-notices');
  const { writeServerStorage } = await import('../storage/server-storage');
  const { resetOwnRouteNoticesForTest } = await import('../server/own-call-notice-server');
  const { register } = await import('../../instrumentation');
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { POST: runRoute } = await import('../../app/api/scheduled-batch/run/route');

  let adminId = '';
  let calls: string[] = [];
  /** Routes answered by the test itself, past the sign-in gate. */
  let answers: Record<string, (request: Request) => Promise<Response>> = {};
  const restores: Array<() => void> = [];

  beforeEach(() => {
    for (const key of KEYS) delete process.env[key];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-batch-tick-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_AUTH_ENABLED = 'true';
    process.env.PROMPT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    process.env.CASTCUT_RUN_WATCH = 'off';
    process.env.NEXT_RUNTIME = 'nodejs';
    process.env.PORT = '45873';
    closeStudioDb();
    auth.invalidateAuthStoreCache();
    resetOwnRouteNoticesForTest();
    adminId = auth.createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' }).id;
    calls = [];
    answers = {};
    const fetched = mock.method(
      globalThis,
      'fetch',
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== APP) return new Response(null, { status: 404 });
        const own = answers[url.pathname];
        if (own) {
          calls.push(url.pathname);
          return own(new Request(url, init));
        }
        const answer = proxy(new NextRequest(url, { method: init?.method ?? 'GET' }));
        calls.push(`${url.pathname} ${answer.status}`);
        return answer;
      }
    );
    const logged = mock.method(console, 'error', () => undefined);
    restores.push(
      () => fetched.mock.restore(),
      () => logged.mock.restore()
    );
  });

  afterEach(() => {
    for (const restore of restores.splice(0)) restore();
    closeStudioDb();
    auth.invalidateAuthStoreCache();
    for (const key of KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** Start the server; the function its minute timer runs. */
  const startServer = async (): Promise<() => void> => {
    const ticks: Array<() => void> = [];
    const never = { unref: () => undefined } as never;
    const timeout = mock.method(globalThis, 'setTimeout', (() => never) as never);
    const interval = mock.method(globalThis, 'setInterval', ((run: () => void, ms?: number) => {
      if (ms === TICK_MS) ticks.push(run);
      return never;
    }) as never);
    try {
      await register();
    } finally {
      timeout.mock.restore();
      interval.mock.restore();
    }
    assert.equal(ticks.length, 1, 'one tick a minute');
    return ticks[0]!;
  };

  /** Two ticks, each with time to finish. */
  const tickTwice = async () => {
    const tick = await startServer();
    for (let n = 0; n < 2; n += 1) {
      tick();
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  };

  const notices = () =>
    readServerNotices({ owner: adminId, admin: true, sinceAt: 0 }).notices.map(n => [n.title, n.body]);
  const titles = () => notices().map(([title]) => title);

  it('nothing scheduled: nothing asked, nothing said', async () => {
    await tickTwice();
    assert.deepEqual(titles(), []);
    assert.deepEqual(calls, []);
  });

  it('scheduled, but not due yet: nothing asked, nothing said', async () => {
    writeServerStorage('scheduled-batch', {
      schedulerEnabled: true,
      intervalMinutes: 60,
      lastRunAt: Date.now() - 60_000,
    });
    await tickTwice();
    assert.deepEqual(titles(), []);
    assert.deepEqual(calls, []);
  });

  it('scheduled and due, and refused: still said, once', async () => {
    writeServerStorage('scheduled-batch', { schedulerEnabled: true, intervalMinutes: 60 });
    await tickTwice();
    assert.deepEqual(calls, ['/api/scheduled-batch/run 401', '/api/scheduled-batch/run 401']);
    assert.deepEqual(titles(), ["The scheduled batch didn't run"]);
  });

  it('switched on by the server’s setting (SERVER_SCHEDULED_BATCH), and refused: said too', async () => {
    process.env.SERVER_SCHEDULED_BATCH = 'true';
    await tickTwice();
    assert.deepEqual(titles(), ["The scheduled batch didn't run"]);
  });

  it('a schedule record with broken JSON: said, with what to do, and left as it is', async () => {
    writeServerStorage('scheduled-batch', { schedulerEnabled: true, intervalMinutes: 60 });
    const broken = '{"schedulerEnabled":true,"interv';
    getStudioDb().prepare("UPDATE kv SET json = ? WHERE key = 'scheduled-batch'").run(broken);
    await tickTwice();
    assert.deepEqual(calls, []);
    assert.deepEqual(notices(), [
      [
        "The scheduled batch didn't run",
        'The saved batch schedule is damaged and can’t be read, so no batch will start. Open Settings → Automation → Scheduled batch, switch on “Enable headless server batch” again, and check the options there.',
      ],
    ]);
    const row = getStudioDb().prepare("SELECT json FROM kv WHERE key = 'scheduled-batch'").get();
    assert.equal((row as { json: string }).json, broken);
  });

  for (const due of [true, false]) {
    it(`set to the removed Adult generator, ${due ? 'due' : 'not due yet'}: nothing runs, said once, and it stays as saved`, async () => {
      process.env.PROMPT_API_TOKEN = 'test-token-0123456789abcdef';
      writeServerStorage('scheduled-batch', {
        schedulerEnabled: true,
        intervalMinutes: 60,
        ...(due ? {} : { lastRunAt: Date.now() - 60_000 }),
        profile: { target: 'nsfw-generator', count: 1, autoQueueComfyUi: true },
      });
      const row = () =>
        (getStudioDb().prepare("SELECT json FROM kv WHERE key = 'scheduled-batch'").get() as {
          json: string;
        }).json;
      const before = row();
      answers['/api/scheduled-batch/run'] = runRoute;
      for (const path of ['/api/nsfw-generate', '/api/random-scene', '/api/topics/batch']) {
        answers[path] = async () => Response.json({ prompt: 'A woman by the window.' });
      }
      await tickTwice();
      assert.deepEqual(calls, []);
      assert.deepEqual(notices(), [
        [
          "The scheduled batch didn't run",
          'It is set to the Adult generator, which was removed from Castcut, so no batch starts. Its settings are kept. Open Settings → Automation and turn off the scheduled batch there.',
        ],
      ]);
      assert.equal(row(), before);
    });
  }

  it('set to the removed Adult generator and switched off: nothing said', async () => {
    writeServerStorage('scheduled-batch', {
      schedulerEnabled: false,
      profile: { target: 'nsfw-generator' },
    });
    await tickTwice();
    assert.deepEqual(titles(), []);
    assert.deepEqual(calls, []);
  });

  it('a database that can’t be read: said, in plain words', async () => {
    writeServerStorage('scheduled-batch', { schedulerEnabled: true, intervalMinutes: 60 });
    const tick = await startServer();
    getStudioDb().exec('ALTER TABLE kv RENAME TO kv_gone');
    tick();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(calls, []);
    assert.deepEqual(notices(), [
      [
        "The scheduled batch didn't run",
        'Castcut couldn’t read the batch schedule from its database, so it can’t tell whether a batch is due. It looks again every minute. If this comes back after a restart, check that the disk with the data folder works and isn’t full. (no such table: kv)',
      ],
    ]);
  });

  describe('a batch still running when the call to it gives up (#668)', () => {
    /** A due batch whose one prompt takes until `finish`; its call gives up at once. */
    const slowBatch = () => {
      process.env.PROMPT_API_TOKEN = 'test-token-0123456789abcdef';
      writeServerStorage('scheduled-batch', {
        schedulerEnabled: true,
        intervalMinutes: 60,
        profile: { target: 'random-scene', count: 1 },
      });
      const running: Array<Promise<Response>> = [];
      let finish: (answer: Response) => void = () => undefined;
      const scene = new Promise<Response>(resolve => (finish = resolve));
      answers['/api/random-scene'] = async () => (await scene).clone();
      answers['/api/scheduled-batch/run'] = async request => {
        running.push(runRoute(request));
        await new Promise(resolve => setTimeout(resolve, 100));
        throw new TypeError('fetch failed');
      };
      return { running, finish: (answer: Response) => finish(answer) };
    };
    const started = () => calls.filter(call => call === '/api/random-scene').length;

    it('no second batch, and no notice that it didn’t run', async () => {
      const { running, finish } = slowBatch();
      await tickTwice();
      assert.equal(started(), 1, 'one batch started');
      assert.deepEqual(titles(), []);
      finish(Response.json({ prompt: 'A quiet harbour at dawn.' }));
      const answered = await Promise.all(running);
      assert.deepEqual(
        await Promise.all(answered.map(async answer => (await answer.json()).prompts)),
        [['A quiet harbour at dawn.']]
      );
      assert.deepEqual(titles(), []);
    });

    it('that fails later: said then, and the next tick tries again', async () => {
      const { running, finish } = slowBatch();
      const tick = await startServer();
      tick();
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.deepEqual(titles(), []);
      finish(new Response('The writer is out.', { status: 503 }));
      await Promise.all(running);
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.deepEqual(titles(), ["The scheduled batch didn't run"]);
      tick();
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(started(), 2);
      await Promise.all(running);
    });
  });
});
