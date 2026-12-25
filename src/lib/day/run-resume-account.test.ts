/**
 * Server runs picked up at start (resumeServerRuns, run-service-server.ts) only for an account that
 * may still render them: with sign-in on, the run's account must exist, be enabled, and keep Play
 * and the ComfyUI API (SERVER_RUN_FEATURES, the start's check). A run that may not is paused with
 * the reason in What it did, and nothing is queued for it. The same check runs before each step,
 * so an account disabled mid-run stops its run. With sign-in off there are no accounts: runs resume.
 *
 * ComfyUI is a fetch stub: nothing leaves this process. Needs --experimental-test-module-mocks
 * (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// The run's LLM (its hold, its checks) is a port nothing answers on, for the whole file.
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';

const COMFY = 'http://127.0.0.1:7871';
const APP = 'http://castcut.test';
const CAST = 'cast-1';
const RUN = 'run-1';

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'CASTCUT_INPUT_STORE_DIR',
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
  'COMFYUI_ALLOW_CLIENT_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
const realWarn = console.warn;

type Mods = {
  service: typeof import('./run-service-server');
  recheck: typeof import('./run-recheck-server');
  bundles: typeof import('../sqlite/scene-run-bundles');
  patches: typeof import('../sqlite/scene-run-patches');
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('../auth/store');
  addresses: typeof import('../server/engine-addresses');
  settings: typeof import('../settings/cache');
  comfySettings: typeof import('../comfyui/settings');
};
let m: Mods;
let tempDir = '';
let png: Buffer;
/** Every request made, as "METHOD url". */
let asked: string[] = [];
/** Called on each job queued (POST /prompt), with how many so far. */
let onQueued: ((count: number) => void) | null = null;
/** What the server logged as a warning. */
let warned: string[] = [];

before(async () => {
  m = {
    service: await import('./run-service-server'),
    recheck: await import('./run-recheck-server'),
    bundles: await import('../sqlite/scene-run-bundles'),
    patches: await import('../sqlite/scene-run-patches'),
    db: await import('../sqlite/studio-db'),
    auth: await import('../auth/store'),
    addresses: await import('../server/engine-addresses'),
    settings: await import('../settings/cache'),
    comfySettings: await import('../comfyui/settings'),
  };
  png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#555' } })
    .png()
    .toBuffer();
});

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-resume-owner-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.CASTCUT_INPUT_STORE_DIR = path.join(tempDir, 'inputs');
  process.env.COMFYUI_API_URL = COMFY;
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.addresses.resetEngineAddressesForTests();
  asked = [];
  warned = [];
  onQueued = null;
  console.warn = (...args: unknown[]) => {
    warned.push(args.map(String).join(' '));
  };
  let jobs = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    asked.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
    if (url.pathname === '/prompt' && init?.method === 'POST') {
      jobs += 1;
      onQueued?.(jobs);
      const sent = (JSON.parse(String(init.body)) as { prompt_id?: string }).prompt_id;
      return Response.json({ prompt_id: sent ?? `job-${jobs}` });
    }
    if (url.pathname === '/upload/image') {
      return Response.json({ name: 'up.png', subfolder: '', type: 'input' });
    }
    const job = /^\/history\/([^/]+)$/.exec(url.pathname)?.[1];
    if (job) {
      return Response.json({
        [job]: {
          status: { status_str: 'success', completed: true },
          outputs: { '9': { images: [{ filename: `${job}.png`, subfolder: '', type: 'output' }] } },
        },
      });
    }
    if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
    if (url.pathname === '/view' || url.pathname === '/icon.svg') {
      return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  // Nothing left rendering into the folder about to go.
  for (const scope of ['global', 'user:bob', 'user:ghost']) {
    m.service.pauseServerRun(scope, RUN);
    await until(() => !m.service.serverRunActive(scope, RUN), 'a run never stopped');
    // And its checks run again after it, while the fakes are still here.
    await m.recheck.runRecheckGoing(`${scope}\u0000${RUN}`);
  }
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  m.db.closeStudioDb();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  m.auth.invalidateAuthStoreCache();
  m.addresses.resetEngineAddressesForTests();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, what);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** A run of `shots` Shots as the page sends it. */
function bundleWith(shots = 1) {
  const shared = { ...m.settings.DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
  m.settings.normalizeSharedSettingsInPlace(shared);
  const scenes = Array.from({ length: shots }, (_, at) => ({
    id: `s${at + 1}`,
    castId: CAST,
    name: `Kitchen ${at + 1}`,
    slot: {
      id: `evening-${at + 1}`,
      label: 'Evening',
      location: 'kitchen',
      sceneHints: 'stirring a pot',
    },
    dayMood: 'everyday',
    takes: [],
    createdAt: 1,
    updatedAt: 1,
  }));
  return {
    version: 1,
    runId: RUN,
    castId: CAST,
    capturedAt: 1,
    settings: { model: shared.model, clothingGender: 'women' },
    pagePlate: { hasPlate: true },
    cast: [
      {
        id: CAST,
        name: 'Mara',
        version: 1,
        updatedAt: 1,
        descriptor: 'a woman in her thirties with short dark hair',
        traits: { sex: 'woman' },
        ipAdapter: { imageFilename: 'mara.png', imageUrl: '/icon.svg' },
      },
    ],
    scenes: [],
    metrics: { weakLayouts: [] },
    queue: {
      shared,
      comfyUi: {
        ...m.comfySettings.loadComfyUiSettings(),
        useServerDefaults: false,
        apiUrl: '',
      },
      workflowFiles: [],
      queueParams: {},
      samplerMemory: {},
    },
    page: {
      sceneTool: {
        isolateSubject: false,
        scenes,
        activeSceneId: 's1',
        slots: scenes.map(scene => scene.slot),
        stills: [],
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        run: {
          id: RUN,
          castId: CAST,
          label: 'Shots',
          items: scenes.map(scene => ({ sceneId: scene.id, include: true })),
          maxTakes: shots,
          maxMinutes: 600,
          skipKept: false,
          state: 'prepared',
          position: 0,
          log: [],
          createdAt: 1,
          updatedAt: 1,
          auto: { keep: true, redo: 0, animate: false },
        },
      },
      gallery: [],
      leanChrome: false,
      locations: [],
      poseLibrary: [],
    },
  };
}

/** A run the server was rendering when it stopped: its bundle, and its working copy "running". */
function savedRunning(scope: string, shots = 1) {
  const bundle = bundleWith(shots);
  m.bundles.writeRunBundle(scope, RUN, bundle);
  const sceneTool = bundle.page.sceneTool;
  m.patches.writeRunState(scope, RUN, {
    sceneTool: { ...sceneTool, run: { ...sceneTool.run, state: 'running' } },
    patches: [],
    checks: {},
  });
}

/** Sign-in on, with bob's account as given. */
function signInWith(bob: { enabled?: boolean; blocked?: string[] } | null) {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  // An admin, so the store is never empty.
  m.auth.upsertUser({
    id: 'admin',
    username: 'admin',
    password: 'admin-password-long-enough',
    role: 'admin',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  if (!bob) return;
  m.auth.upsertUser({
    id: 'bob',
    username: 'bob',
    password: 'bob-password-long-enough',
    role: 'user',
    groupIds: [],
    blockedFeatures: (bob.blocked ?? []) as never,
    enabled: bob.enabled ?? true,
  });
}

type SavedRun = {
  state: string;
  stopReason?: string;
  outcomes?: Record<string, string>;
  log: Array<{ event: string; detail?: string }>;
};
const savedRun = (scope: string) =>
  (m.patches.readRunState(scope, RUN) as { sceneTool: { run: SavedRun } }).sceneTool.run;
const jobsQueued = () => asked.filter(line => line === `POST ${COMFY}/prompt`).length;

/** Resumed at start; then left until nothing renders. */
async function resumeAndSettle(scope: string) {
  const resumed = m.service.resumeServerRuns(APP);
  await until(() => !m.service.serverRunActive(scope, RUN), 'the run never ended');
  return resumed;
}

/** Not resumed: nothing queued, paused with `why` in What it did and the server's log. */
function assertNotResumed(scope: string, resumed: number, why: RegExp) {
  assert.equal(resumed, 0, 'not resumed');
  assert.equal(jobsQueued(), 0, `nothing queued: ${asked.join(', ')}`);
  const run = savedRun(scope);
  assert.equal(run.state, 'paused');
  assert.match(run.stopReason ?? '', why);
  const last = run.log.at(-1);
  assert.equal(last?.event, 'paused');
  assert.match(last?.detail ?? '', why, 'the reason in What it did');
  assert.ok(
    warned.some(line => line.includes(RUN) && why.test(line)),
    `the reason in the server log: ${warned.join(' | ')}`
  );
}

describe('a server run picked up at start, for its account', () => {
  it('sign-in on: a disabled account’s run is not resumed', async () => {
    signInWith({ enabled: false });
    savedRunning('user:bob');
    assertNotResumed('user:bob', await resumeAndSettle('user:bob'), /account is disabled/);
  });

  it('sign-in on: an account that lost Play is not resumed', async () => {
    signInWith({ blocked: ['play'] });
    savedRunning('user:bob');
    assertNotResumed('user:bob', await resumeAndSettle('user:bob'), /access to play is blocked/);
  });

  it('sign-in on: an account that lost the ComfyUI API is not resumed', async () => {
    signInWith({ blocked: ['comfyui-api'] });
    savedRunning('user:bob');
    assertNotResumed(
      'user:bob',
      await resumeAndSettle('user:bob'),
      /access to comfyui-api is blocked/
    );
  });

  it('sign-in on: an account that no longer exists is not resumed', async () => {
    signInWith(null);
    savedRunning('user:ghost');
    assertNotResumed('user:ghost', await resumeAndSettle('user:ghost'), /no longer exists/);
  });

  it('sign-in on: a run started with sign-in off (no account) is not resumed', async () => {
    signInWith({});
    savedRunning('global');
    assertNotResumed('global', await resumeAndSettle('global'), /has no account/);
  });

  it('sign-in on: a disabled account’s ended run has its missed checks not queued again', async () => {
    signInWith({ enabled: false });
    const bundle = bundleWith();
    m.bundles.writeRunBundle('user:bob', RUN, bundle);
    const sceneTool = bundle.page.sceneTool;
    m.patches.writeRunState('user:bob', RUN, {
      sceneTool: { ...sceneTool, run: { ...sceneTool.run, state: 'done' } },
      patches: [],
      checks: {},
      recheck: { left: 1 },
    });
    assert.equal(m.service.resumeServerRuns(APP), 0);
    assert.equal(m.recheck.runRecheckGoing(`user:bob\u0000${RUN}`), undefined);
    assert.ok(
      warned.some(line => line.includes('[run-recheck]') && /account is disabled/.test(line)),
      `said in the server log: ${warned.join(' | ')}`
    );
    assert.equal(jobsQueued(), 0);
  });

  it('sign-in on: an allowed account’s run resumes and renders', async () => {
    signInWith({});
    savedRunning('user:bob');
    assert.equal(await resumeAndSettle('user:bob'), 1);
    assert.ok(jobsQueued() > 0, 'its take queued');
    assert.notEqual(savedRun('user:bob').state, 'paused');
  });

  it('sign-in on: an account disabled mid-run stops its run before the next step', async () => {
    signInWith({});
    savedRunning('user:bob', 2);
    let queuedWhenDisabled = -1;
    onQueued = count => {
      if (queuedWhenDisabled >= 0) return;
      queuedWhenDisabled = count;
      m.auth.upsertUser({
        id: 'bob',
        username: 'bob',
        role: 'user',
        groupIds: [],
        blockedFeatures: [],
        enabled: false,
      });
    };
    assert.equal(await resumeAndSettle('user:bob'), 1);
    const run = savedRun('user:bob');
    assert.equal(run.state, 'paused');
    assert.match(run.stopReason ?? '', /account is disabled/);
    assert.equal(run.outcomes?.s2, undefined, 'the second Shot never rendered');
  });

  for (const scope of ['global', 'user:bob']) {
    it(`sign-in off: a run in ${scope} resumes as before`, async () => {
      savedRunning(scope);
      assert.equal(await resumeAndSettle(scope), 1);
      assert.ok(jobsQueued() > 0, 'its take queued');
      assert.notEqual(savedRun(scope).state, 'paused');
    });
  }
});
