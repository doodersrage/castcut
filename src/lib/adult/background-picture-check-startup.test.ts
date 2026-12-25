/**
 * #171: the background picture check starts in the server's own process, so sign-in on with no
 * PROMPT_API_TOKEN doesn't stop it. Instrumentation's own registerNode is run and its timer fired;
 * a call to one of the app's routes meets the real proxy. ComfyUI and the classifier are stand-ins.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { NextRequest } from 'next/server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const APP = 'http://127.0.0.1:45871';
const COMFY = 'http://comfy.test:8188';
const PASS_DELAY_MS = 120_000;
const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'PROMPT_API_URL',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
  'LLM_MAX_INFLIGHT',
  'PORT',
] as const;
const SAVED = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
let tempDir = '';

describe('the background picture check at server start, sign-in on and no token (#171)', async () => {
  const { closeStudioDb, getStudioDb } = await import('../sqlite/studio-db');
  const auth = await import('../auth/store');
  const { proxy } = await import('@/proxy');
  const owners = await import('../sqlite/comfy-file-owners');
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  const { readServerNotices } = await import('../sqlite/server-notices');
  const { setUntracedCheckDepsForTests } = await import('./untraced-file-check-server');
  const { adultFileKey } = await import('../gallery/adult-check');
  const own = await import('../server/own-call');
  const pass = await import('./background-picture-check-server');
  const copy: string = 'route';
  /** The module as a route's bundle has it: a copy of its own. */
  const routeCopy = (await import(`./background-picture-check-server.ts?copy=${copy}`)) as typeof pass;
  const routeLlm = (await import(`../llm/backpressure.ts?copy=${copy}`)) as typeof import('../llm/backpressure');

  let adminId = '';
  let appCalls: Array<{ path: string; status: number }> = [];
  let read: string[] = [];
  const restores: Array<() => void> = [];

  beforeEach(() => {
    for (const key of KEYS) delete process.env[key];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-picture-pass-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_AUTH_ENABLED = 'true';
    process.env.PROMPT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    process.env.COMFYUI_API_URL = COMFY;
    process.env.LLM_MAX_INFLIGHT = '1';
    process.env.PORT = '45871';
    closeStudioDb();
    auth.invalidateAuthStoreCache();
    adminId = auth.createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' }).id;
    pass.resetPictureCheckPassForTests();
    appCalls = [];
    read = [];
    const fetched = mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === COMFY && url.pathname === '/view') {
        const name = url.searchParams.get('filename')!;
        read.push(name);
        return new Response(name, { headers: { 'content-type': 'image/png' } });
      }
      if (url.origin === APP) {
        const answer = proxy(new NextRequest(url, { method: init?.method ?? 'GET' }));
        appCalls.push({ path: url.pathname, status: answer.status });
        return answer;
      }
      return new Response(null, { status: 404 });
    });
    restores.push(() => fetched.mock.restore());
    setUntracedCheckDepsForTests({
      classify: async bytes =>
        Buffer.from(bytes).toString().startsWith('flag')
          ? { flag: 'adult', score: 0.99 }
          : { flag: 'clean', score: 0.01 },
    });
  });

  afterEach(async () => {
    await pass.pictureCheckPassGoing();
    // Not mock.restoreAll(): it would take the 'server-only' stand-in away too.
    for (const restore of restores.splice(0)) restore();
    setUntracedCheckDepsForTests(null);
    closeStudioDb();
    auth.invalidateAuthStoreCache();
    for (const key of KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** A picture one of the app's jobs made, with no server verdict yet. */
  const waiting = (filename: string, at: number) => {
    const file = { filename, subfolder: '', type: 'output' };
    owners.recordComfyJobOwner(`job-${filename}`, adminId, { comfyUrl: COMFY });
    owners.recordComfyJobOutputs(`job-${filename}`, [file]);
    upsertGalleryEntries(adminId, [
      {
        id: `entry-${filename}`,
        promptId: `job-${filename}`,
        prompt: 'a lighthouse',
        status: 'completed',
        queuedAt: at,
        completedAt: at,
        comfyUrl: COMFY,
        images: [file],
      } as never,
    ]);
    return () => owners.comfyFileCheckCleared(adultFileKey(file)!);
  };

  /** Instrumentation's start, and the function its two-minute timer would run. */
  const startServer = async (): Promise<() => void> => {
    const timers: Array<{ run: () => void; ms?: number }> = [];
    const never = { unref: () => undefined, hasRef: () => false } as never;
    const timeout = mock.method(globalThis, 'setTimeout', ((run: () => void, ms?: number) => {
      timers.push({ run, ms });
      return never;
    }) as never);
    const interval = mock.method(globalThis, 'setInterval', (() => never) as never);
    try {
      const { registerNode } = await import('../../instrumentation-node');
      await registerNode(
        () => undefined,
        async (route, body) => void (await own.postOwnRoute(route, body))
      );
    } finally {
      timeout.mock.restore();
      interval.mock.restore();
    }
    const at = timers.filter(timer => timer.ms === PASS_DELAY_MS);
    assert.equal(at.length, 1, 'one start of the pass');
    return at[0]!.run;
  };

  const until = async (done: () => boolean, what: string) => {
    const deadline = Date.now() + 5000;
    while (!done()) {
      assert.ok(Date.now() < deadline, `${what}; the app's routes: ${JSON.stringify(appCalls)}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };

  const noticeList = () =>
    readServerNotices({ owner: adminId, admin: true, sinceAt: 0 }).notices;

  it('runs without asking a route; a clean picture gets its verdict, a flagged one stays held', async () => {
    const cleanCleared = waiting('clean.png', 1000);
    const flaggedCleared = waiting('flag.png', 2000);
    (await startServer())();
    await until(() => pass.backgroundPictureCheckStatus().state === 'done', 'the pass never ran');
    assert.deepEqual(read, ['flag.png', 'clean.png']);
    assert.equal(cleanCleared(), true);
    assert.equal(flaggedCleared(), false);
    assert.deepEqual(appCalls, []);
    // Heal & ready's route, with its own copy of the module, reads the same count.
    assert.deepEqual(routeCopy.backgroundPictureCheckStatus(), {
      state: 'done',
      checked: 2,
      total: 2,
    });
    assert.deepEqual(noticeList(), []);
  });

  it('waits while a page’s LLM call takes the last slot, and one pass goes at a time', async () => {
    waiting('clean.png', 1000);
    const release = routeLlm.acquireLlmSlot();
    let wake = () => {};
    const slept = new Promise<void>(resolve => (wake = resolve));
    const deps = await pass.serverPictureCheckPassDeps(await pass.listPictureCheckWaiting());
    assert.equal(pass.schedulePictureCheckPass(() => deps, { sleep: () => slept }), true);
    try {
      await until(() => pass.backgroundPictureCheckStatus().state === 'waiting', 'it never waited');
      assert.deepEqual(read, []);
      assert.equal(await routeCopy.startBackgroundPictureCheckPass(), false, 'one is going');
    } finally {
      release();
      wake();
    }
    await pass.pictureCheckPassGoing();
    assert.deepEqual(read, ['clean.png']);
  });

  for (const [what, breakIt] of [
    ['what waits can’t be listed', () => getStudioDb().exec('DROP TABLE comfy_file_checks')],
    [
      'it stops part-way',
      () => pass.onPictureCheckPassRendering(() => {
        throw new Error('stand-in failure');
      }),
    ],
  ] as const) {
    it(`${what}: the administrator is told, once`, async () => {
      waiting('clean.png', 1000);
      const start = await startServer();
      const logged = mock.method(console, 'error', () => undefined);
      restores.push(() => logged.mock.restore());
      breakIt();
      try {
        start();
        await until(() => noticeList().length > 0, 'nothing was said');
        await pass.pictureCheckPassGoing();
      } finally {
        pass.onPictureCheckPassRendering(() => false);
      }
      assert.equal(noticeList().length, 1);
      assert.equal(noticeList()[0]!.title, "The background picture check didn't finish");
      assert.match(noticeList()[0]!.body ?? '', /stay held until they are checked/);
      assert.deepEqual(read, []);
    });
  }
});
