/**
 * Settings → Free VRAM after Max on server runs (settings-parity audit B9): a finished Max take or
 * clip frees ComfyUI's memory on a run as on the page (the gallery's completion hook) — but a free
 * unloads everyone's models, so only for a run whose account may act on the whole queue, only on
 * the configured ComfyUI, and only when its queue, read just before, is empty. Every free and skip
 * is counted for What it did.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const ENV_KEYS = [
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
  'COMFYUI_ALLOW_CLIENT_URL',
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let tempDir = '';

type QueueAnswer = 'idle' | 'running' | 'pending' | 'error' | 'garbled';

/** A stand-in ComfyUI: its /queue answers `queue`; counts every request it gets. */
async function standInComfy() {
  const asked: string[] = [];
  let queue: QueueAnswer = 'idle';
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    if (request.method === 'GET' && request.url === '/queue') {
      if (queue === 'error') {
        response.statusCode = 500;
        response.end();
        return;
      }
      response.setHeader('content-type', 'application/json');
      if (queue === 'garbled') {
        response.end('not json');
        return;
      }
      const job = [0, 'someone-else', {}, {}, []];
      response.end(
        JSON.stringify({
          queue_running: queue === 'running' ? [job] : [],
          queue_pending: queue === 'pending' ? [job] : [],
        })
      );
      return;
    }
    if (request.method === 'POST' && request.url === '/free') {
      response.setHeader('content-type', 'application/json');
      response.end('{}');
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    frees: () => asked.filter(entry => entry === 'POST /free').length,
    answer: (next: QueueAnswer) => void (queue = next),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

/** This address is the server's configured ComfyUI (env), as on an install. */
async function configure(url: string) {
  process.env.COMFYUI_API_URL = url;
  const { resetEngineAddressesForTests } = await import('../server/engine-addresses');
  resetEngineAddressesForTests();
}

/** Sign-in on with an administrator ("ada") and a user ("bob"). */
async function signIn() {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  const auth = await import('../auth/store');
  auth.invalidateAuthStoreCache();
  for (const [id, role] of [
    ['ada', 'admin'],
    ['bob', 'user'],
  ] as const) {
    auth.upsertUser({
      id,
      username: id,
      password: `${id}-password-long-enough`,
      role,
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
  }
}

beforeEach(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-free-vram-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.COMFYUI_POOL;
  delete process.env.COMFYUI_ALLOW_CLIENT_URL;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  (await import('../sqlite/studio-db')).closeStudioDb();
  (await import('../auth/store')).invalidateAuthStoreCache();
});

afterEach(async () => {
  (await import('../sqlite/studio-db')).closeStudioDb();
  (await import('../auth/store')).invalidateAuthStoreCache();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  (await import('../server/engine-addresses')).resetEngineAddressesForTests();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** A run's queue and job watch on `comfyUrl` (ComfyUI's own /queue and /free). */
async function runSteps(input: { enabled?: boolean; comfyUrl: string; scope?: string }) {
  const { freeVramAfterMaxSteps } = await import('./run-free-vram-server');
  let next = 0;
  const steps = freeVramAfterMaxSteps({
    enabled: 'enabled' in input ? input.enabled : true,
    comfyUrl: input.comfyUrl,
    scope: input.scope ?? 'global',
    queue: (async () => ({ ok: true, promptId: `job-${++next}` })) as never,
  });
  const queue = async (profile = 'max') =>
    (
      (await steps.queue({ comfy: { queueQualityProfile: profile } } as never, 'a take')) as {
        promptId: string;
      }
    ).promptId;
  /** A job seen in this state; then a moment for anything it started. */
  const finished = async (promptId: string, status: 'completed' | 'error' = 'completed') => {
    await steps.seen({ promptId, status, comfyUrl: input.comfyUrl }, promptId);
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  return { steps, queue, finished };
}

describe('Free VRAM after Max on server runs (audit B9)', () => {
  it('a finished Max job frees an idle ComfyUI on a run when the page would', async () => {
    const { freesVramAfterMax } = await import('../queue/free-after-max');
    const comfy = await standInComfy();
    await configure(comfy.url);
    try {
      for (const [enabled, profile] of [
        [true, 'max'],
        [true, 'final'],
        [false, 'max'],
        [undefined, 'max'],
      ] as const) {
        const before = comfy.frees();
        const run = await runSteps({ enabled, comfyUrl: comfy.url });
        await run.finished(await run.queue(profile));
        // The page: its gallery completion hook's rule for the same job.
        const page = freesVramAfterMax(enabled, profile);
        assert.equal(comfy.frees() - before, page ? 1 : 0, `${String(enabled)} / ${profile}`);
      }
    } finally {
      await comfy.close();
    }
  });

  it('once per job, only once it finished: not while it runs, not when it failed', async () => {
    const comfy = await standInComfy();
    await configure(comfy.url);
    try {
      const run = await runSteps({ comfyUrl: comfy.url });
      const first = await run.queue();
      const second = await run.queue();
      await run.finished(second, 'error');
      await run.finished(first);
      await run.finished(first);
      assert.equal(comfy.frees(), 1);
    } finally {
      await comfy.close();
    }
  });

  it('(a) ComfyUI busy with anyone’s job, running or waiting: never freed', async () => {
    const comfy = await standInComfy();
    await configure(comfy.url);
    try {
      const run = await runSteps({ comfyUrl: comfy.url });
      comfy.answer('running');
      await run.finished(await run.queue());
      comfy.answer('pending');
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 0, 'no /free while ComfyUI is busy');
      assert.deepEqual(run.steps.counts?.(), { busy: 2 });
      comfy.answer('idle');
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 1, 'freed once it is idle');
    } finally {
      await comfy.close();
    }
  });

  it('(b) ComfyUI’s queue can’t be read: never freed', async () => {
    const comfy = await standInComfy();
    await configure(comfy.url);
    try {
      const run = await runSteps({ comfyUrl: comfy.url });
      comfy.answer('error');
      await run.finished(await run.queue());
      comfy.answer('garbled');
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 0, 'no /free when the queue is unknown');
      assert.deepEqual(run.steps.counts?.(), { unreadable: 2 });
    } finally {
      await comfy.close();
    }
  });

  it('(c) only a run whose account may act on the whole queue frees it', async () => {
    const comfy = await standInComfy();
    await configure(comfy.url);
    try {
      // Sign-in off: the one local user ("global").
      let run = await runSteps({ comfyUrl: comfy.url, scope: 'global' });
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 1, 'sign-in off frees');
      await signIn();
      // A user on a shared install: a free would unload everyone's models.
      run = await runSteps({ comfyUrl: comfy.url, scope: 'user:bob' });
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 1, 'a user’s run never frees');
      assert.deepEqual(run.steps.counts?.(), { 'not-allowed': 1 });
      assert.ok(
        !comfy.asked.slice(1).some(entry => entry.startsWith('GET /queue')),
        'nor reads the queue for it'
      );
      // No account with sign-in on (no run is made so; fail closed).
      run = await runSteps({ comfyUrl: comfy.url, scope: 'global' });
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 1, 'no account: never');
      // The administrator.
      run = await runSteps({ comfyUrl: comfy.url, scope: 'user:ada' });
      await run.finished(await run.queue());
      assert.equal(comfy.frees(), 2, 'the administrator’s run frees');
    } finally {
      await comfy.close();
    }
  });

  it('(d) a ComfyUI that isn’t the configured one is never asked anything', async () => {
    const configured = await standInComfy();
    const other = await standInComfy();
    await configure(configured.url);
    try {
      const run = await runSteps({ comfyUrl: other.url });
      await run.finished(await run.queue());
      assert.deepEqual(other.asked, [], 'zero requests of any kind');
      assert.deepEqual(configured.asked, []);
      assert.deepEqual(run.steps.counts?.(), { 'not-configured': 1 }, 'its own reason');
    } finally {
      await configured.close();
      await other.close();
    }
  });

  it('the queue read and the free go to one resolved host, never split across two', async () => {
    const first = await standInComfy();
    const second = await standInComfy();
    // Two configured ComfyUIs; sign-in on, so a run's own address is routed, not taken as sent.
    process.env.COMFYUI_POOL = second.url;
    await configure(first.url);
    await signIn();
    // The address the server routes to is not the run's own (here: a per-user ComfyUI override).
    const { setUserComfyUiUrlOverride } = await import('../comfyui/user-comfy-url');
    setUserComfyUiUrlOverride(first.url);
    try {
      const run = await runSteps({ comfyUrl: second.url, scope: 'user:ada' });
      await run.finished(await run.queue());
      assert.deepEqual(first.asked, ['GET /queue', 'POST /free'], 'both on the routed host');
      assert.deepEqual(second.asked, [], 'the run’s own address is never asked');
      assert.deepEqual(run.steps.counts?.(), { freed: 1 });
    } finally {
      setUserComfyUiUrlOverride(null);
      await first.close();
      await second.close();
    }
  });

  it('(e) freed and skipped are counted, carried over a restart, and said in What it did', async () => {
    const { freeVramLine, normalizeRunFreeVram } = await import('./run-free-vram');
    const { freeVramAfterMaxSteps } = await import('./run-free-vram-server');
    const comfy = await standInComfy();
    await configure(comfy.url);
    try {
      const steps = freeVramAfterMaxSteps({
        enabled: true,
        comfyUrl: comfy.url,
        scope: 'global',
        // Picked up again: what the run's record already counted.
        counted: { freed: 1 },
        queue: (async (body: { comfy: { queueQualityProfile: string } }) => ({
          ok: true,
          promptId: `job-${body.comfy.queueQualityProfile}-${comfy.asked.length}`,
        })) as never,
      });
      const once = async (answer: QueueAnswer) => {
        comfy.answer(answer);
        const { promptId } = (await steps.queue(
          { comfy: { queueQualityProfile: 'max' } } as never,
          'a take'
        )) as { promptId: string };
        return steps.seen({ promptId, status: 'completed', comfyUrl: comfy.url });
      };
      assert.equal(await once('idle'), 'freed');
      assert.equal(await once('running'), 'busy');
      assert.equal(await once('pending'), 'busy');
      assert.equal(await once('error'), 'unreadable');
      assert.deepEqual(steps.counts(), { freed: 2, busy: 2, unreadable: 1 });
      assert.equal(
        freeVramLine(steps.counts() ?? undefined),
        "Free VRAM after Max: freed 2, skipped 2 (ComfyUI busy), 1 (ComfyUI's queue could not be read)."
      );
      assert.equal(
        freeVramLine({ 'not-allowed': 1 }),
        'Free VRAM after Max: freed 0, skipped 1 (not allowed for this account).'
      );
      assert.equal(freeVramLine(undefined), '');
      assert.deepEqual(normalizeRunFreeVram({ freed: 2, busy: 0, junk: 4, failed: -1 }), {
        freed: 2,
      });
      assert.equal(normalizeRunFreeVram({ busy: 0 }), null);
      assert.equal(
        freeVramLine({ 'not-configured': 2 }),
        'Free VRAM after Max: freed 0, skipped 2 (not the configured ComfyUI).'
      );
    } finally {
      await comfy.close();
    }
  });

  it('a stored run keeps freeVram through normalizeSceneRun; without it, unchanged; bad counts dropped', async () => {
    const { normalizeSceneRun } = await import('./scene-run');
    const stored = {
      id: 'run-1',
      castId: 'cast-1',
      label: 'A run',
      items: [{ sceneId: 's1', include: true }],
      maxTakes: 10,
      maxMinutes: 60,
      skipKept: false,
      state: 'done',
      position: 1,
      log: [],
      createdAt: 1,
      updatedAt: 2,
    };
    const plain = normalizeSceneRun(stored)!;
    assert.equal('freeVram' in plain, false, 'a run from before has no freeVram');
    assert.deepEqual(normalizeSceneRun(JSON.parse(JSON.stringify(plain))), plain, 'round trip');
    assert.deepEqual(normalizeSceneRun({ ...stored, freeVram: { freed: 2, busy: 1 } })?.freeVram, {
      freed: 2,
      busy: 1,
    });
    for (const bad of [
      { freed: -1 },
      { freed: '2' },
      { busy: Number.NaN },
      [3],
      'freed',
      7,
      null,
    ]) {
      assert.equal(
        'freeVram' in normalizeSceneRun({ ...stored, freeVram: bad })!,
        false,
        JSON.stringify(bad)
      );
    }
    assert.deepEqual(
      normalizeSceneRun({ ...stored, freeVram: { freed: 1, busy: -2, failed: 'x' } })?.freeVram,
      { freed: 1 },
      'only the good counts kept'
    );
  });

  it('the server run waits on every job through it: takes, their steps and clips', () => {
    const source = readFileSync(path.join(import.meta.dirname, 'run-service-server.ts'), 'utf8');
    const renderOnServer = source.slice(source.indexOf('async function renderOnServer('));
    assert.match(renderOnServer, /enabled: bundle\.queue\?\.shared\?\.freeVramAfterMax/);
    assert.match(renderOnServer, /scope,\n/);
    assert.match(renderOnServer, /await freeAfterMax\.seen\(status, promptId\)/);
    assert.match(renderOnServer, /jobStatus,\n\s+status: jobStatus,/, 'the loop and the take steps');
    assert.match(renderOnServer, /freeVramCounts: freeAfterMax\.counts/, 'counted on the record');
    assert.equal(
      renderOnServer.match(/queue: freeAfterMax\.queue,/g)?.length,
      2,
      'the take deps and the clip deps both queue through it'
    );
    assert.match(
      renderOnServer,
      /queue: freeAfterMax\.queue,\n\s+status: jobStatus,/,
      'the clip deps wait through it'
    );
  });
});
