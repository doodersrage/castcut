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

  let adminId = '';
  let calls: string[] = [];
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
    const fetched = mock.method(
      globalThis,
      'fetch',
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== APP) return new Response(null, { status: 404 });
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

  const titles = () =>
    readServerNotices({ owner: adminId, admin: true, sinceAt: 0 }).notices.map(n => n.title);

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
});
