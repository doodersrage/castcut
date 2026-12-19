/**
 * Which ComfyUI a server run uses (run-comfy-address-server.ts): the one its bundle names when
 * this server is configured with it, else the configured one — when the bundle arrives, and at
 * every read of a stored one, which is never rewritten. A run whose jobs move says so once.
 *
 * ComfyUI is a fetch stub: nothing leaves this process. Needs --experimental-test-module-mocks
 * (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { SESSION_COOKIE_NAME } from '../auth/config';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const COMFY = 'http://127.0.0.1:7871';
const SECOND = 'http://127.0.0.1:7872';
const OLD = 'http://comfy-before.test:8188';
const APP = 'http://castcut.test';
const CAST = 'cast-1';
const NOTE =
  "Rendered on a ComfyUI this server is set up with: an address in this run's settings isn't one of them.";

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'CASTCUT_INPUT_STORE_DIR',
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
  'COMFYUI_ALLOW_CLIENT_URL',
  'LLM_API_BASE_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;

type Mods = {
  address: typeof import('./run-comfy-address-server');
  service: typeof import('./run-service-server');
  recheck: typeof import('./run-recheck-server');
  shadow: typeof import('./run-bundle-server');
  bundles: typeof import('../sqlite/scene-run-bundles');
  patches: typeof import('../sqlite/scene-run-patches');
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  addresses: typeof import('../server/engine-addresses');
  route: typeof import('../../app/api/scene-runs/bundle/route');
  settings: typeof import('../settings/cache');
  comfySettings: typeof import('../comfyui/settings');
};
let m: Mods;
let tempDir = '';
let png: Buffer;
/** Every request made, as "METHOD url". */
let asked: string[] = [];

before(async () => {
  m = {
    address: await import('./run-comfy-address-server'),
    service: await import('./run-service-server'),
    recheck: await import('./run-recheck-server'),
    shadow: await import('./run-bundle-server'),
    bundles: await import('../sqlite/scene-run-bundles'),
    patches: await import('../sqlite/scene-run-patches'),
    db: await import('../sqlite/studio-db'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    addresses: await import('../server/engine-addresses'),
    route: await import('../../app/api/scene-runs/bundle/route'),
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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-comfy-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.CASTCUT_INPUT_STORE_DIR = path.join(tempDir, 'inputs');
  process.env.COMFYUI_API_URL = COMFY;
  process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.addresses.resetEngineAddressesForTests();
  asked = [];
  let jobs = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    asked.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
    if (url.pathname === '/prompt' && init?.method === 'POST') {
      jobs += 1;
      // ComfyUI runs the job under the id sent.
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

afterEach(() => {
  globalThis.fetch = realFetch;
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
});

/** A run of one Shot as the page sends it, with Settings' ComfyUI address `apiUrl`. */
function bundleWith(apiUrl: string | undefined, over: { shared?: object; comfyUi?: object } = {}) {
  const shared = {
    ...m.settings.DEFAULT_SHARED_SETTINGS,
    activeCharacterId: CAST,
    ...over.shared,
  };
  m.settings.normalizeSharedSettingsInPlace(shared);
  const scene = {
    id: 's1',
    castId: CAST,
    name: 'Kitchen',
    slot: { id: 'evening', label: 'Evening', location: 'kitchen', sceneHints: 'stirring a pot' },
    dayMood: 'everyday',
    takes: [],
    createdAt: 1,
    updatedAt: 1,
  };
  return {
    version: 1,
    runId: 'run-1',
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
        apiUrl,
        ...over.comfyUi,
      },
      workflowFiles: [],
      queueParams: {},
      samplerMemory: {},
    },
    page: {
      sceneTool: {
        isolateSubject: false,
        scenes: [scene],
        activeSceneId: 's1',
        slots: [scene.slot],
        stills: [],
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        run: {
          id: 'run-1',
          castId: CAST,
          label: 'One Shot',
          items: [{ sceneId: 's1', include: true }],
          maxTakes: 1,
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

/** Sign-in on, with one ordinary user; their request headers. */
function signIn(): Record<string, string> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  m.auth.upsertUser({
    id: 'bob',
    username: 'bob',
    password: 'bob-password-long-enough',
    role: 'user',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  const token = m.session.createSessionToken({ userId: 'bob', username: 'bob', role: 'user' });
  return { cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

async function send(bundle: unknown, headers: Record<string, string> = {}) {
  const response = await m.route.POST(
    new Request(`${APP}/api/scene-runs/bundle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ bundle }),
    })
  );
  assert.equal(response.status, 200, await response.clone().text());
}

type Stored = ReturnType<typeof bundleWith>;
const storedAddress = (scope: string) =>
  (m.bundles.readRunBundle(scope, 'run-1') as Stored).queue.comfyUi.apiUrl;

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, what);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** The run started on the server and left to end; its saved record. */
async function runToEnd(scope: string) {
  const started = m.service.startServerRun(scope, 'run-1', APP);
  assert.deepEqual(started, { ok: true, started: true });
  await until(() => !m.service.serverRunActive(scope, 'run-1'), 'the run never ended');
  const state = m.patches.readRunState(scope, 'run-1') as {
    sceneTool: { run: { planNotes?: string[] } };
  };
  return state.sceneTool.run;
}

const jobsAt = (address: string) => asked.filter(line => line === `POST ${address}/prompt`).length;
const notesSaid = (run: { planNotes?: string[] }) =>
  (run.planNotes ?? []).filter(line => line === NOTE).length;

describe('the ComfyUI a server run uses', () => {
  for (const signedIn of [false, true]) {
    const who = signedIn ? 'sign-in on' : 'sign-in off';

    it(`${who}: a bundle that arrives is kept with a configured address, or none`, async () => {
      const headers = signedIn ? signIn() : {};
      const scope = signedIn ? 'user:bob' : 'global';
      process.env.COMFYUI_POOL = SECOND;
      await send(bundleWith(SECOND), headers);
      assert.equal(storedAddress(scope), SECOND, 'a configured one as sent');
      await send(bundleWith(OLD), headers);
      assert.equal(storedAddress(scope), '');
    });

    it(`${who}: a run already stored with another address renders on the configured ComfyUI, and says so once`, async () => {
      if (signedIn) signIn();
      const scope = signedIn ? 'user:bob' : 'global';
      m.bundles.writeRunBundle(scope, 'run-1', bundleWith(OLD));
      const before = JSON.stringify(m.bundles.readRunBundle(scope, 'run-1'));
      const run = await runToEnd(scope);
      assert.ok(jobsAt(COMFY) > 0, `its takes queued there: ${asked.join(', ')}`);
      assert.ok(!asked.some(line => line.includes('comfy-before.test')), 'the other never asked');
      assert.equal(notesSaid(run), 1);
      assert.equal(JSON.stringify(m.bundles.readRunBundle(scope, 'run-1')), before, 'kept as it was');
    });

    it(`${who}: a run sent with another address says so once too, started and started again`, async () => {
      const headers = signedIn ? signIn() : {};
      const scope = signedIn ? 'user:bob' : 'global';
      await send(bundleWith(OLD), headers);
      assert.equal(notesSaid(await runToEnd(scope)), 1);
      assert.ok(jobsAt(COMFY) > 0);
      await send(bundleWith(OLD), headers);
      assert.equal(notesSaid(await runToEnd(scope)), 1, 'not again');
    });

    it(`${who}: a re-check and a take’s comparison ask the configured ComfyUI`, async () => {
      if (signedIn) signIn();
      const scope = signedIn ? 'user:bob' : 'global';
      m.bundles.writeRunBundle(scope, 'run-1', bundleWith(OLD));
      const deps = m.recheck.serverRecheckDeps({
        scope,
        runId: 'run-1',
        appOrigin: APP,
        isRendering: () => false,
      });
      assert.equal(deps.comfyUrl, COMFY);
      // A Shot with its own engine: the installed models are asked for.
      const slot = { id: 'evening', label: 'Evening', sceneHints: 'at the stove', engine: 'sdxl' };
      const compared = await m.shadow.shadowTakeDecisions(scope, {
        runId: 'run-1',
        sceneId: 's1',
        slot,
        outfitScenes: [],
        workingSlots: [slot],
        latestSlots: [slot],
        scriptShot: false,
        settings: {},
        look: { hasPlate: true },
        decisions: {},
      } as never);
      assert.ok(compared.ok);
      assert.ok(
        asked.some(line => line.startsWith(`GET ${COMFY}/`)),
        `its models read there: ${asked.join(', ')}`
      );
    });
  }

  it('a configured address is used as it is, and nothing is said', async () => {
    process.env.COMFYUI_POOL = SECOND;
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(SECOND));
    const run = await runToEnd('global');
    assert.ok(jobsAt(SECOND) > 0, asked.join(', '));
    assert.equal(jobsAt(COMFY), 0);
    assert.equal(notesSaid(run), 0);
  });

  it('a run resumed after its address stopped being configured says so', async () => {
    process.env.COMFYUI_POOL = SECOND;
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(SECOND));
    assert.equal(notesSaid(await runToEnd('global')), 0);
    delete process.env.COMFYUI_POOL;
    const run = await runToEnd('global');
    assert.equal(notesSaid(run), 1);
    assert.equal(run.planNotes?.[0], NOTE, 'first: the page keeps 12 of these notes');
  });

  it('nothing is said when the jobs don’t move: server defaults, or a container’s loopback default', () => {
    const noted = (bundle: unknown) => {
      m.bundles.writeRunBundle('global', 'run-1', bundle);
      const read = m.address.readServerRunBundle('global', 'run-1')!;
      assert.equal(read.queue?.comfyUi.apiUrl, '');
      return m.address.runComfyNote(read);
    };
    assert.equal(noted(bundleWith(OLD, { comfyUi: { useServerDefaults: true } })), '');
    process.env.COMFYUI_API_URL = 'http://host.docker.internal:8188';
    assert.equal(noted(bundleWith('http://127.0.0.1:8188')), '');
    assert.equal(noted(bundleWith(OLD)), NOTE);
  });

  it('the address an identity picture is pinned to: the same rule', () => {
    const read = (ipAdapterComfyUrl: string) => {
      m.bundles.writeRunBundle(
        'global',
        'run-1',
        bundleWith('', { shared: { ipAdapterImageFilename: 'face.png', ipAdapterComfyUrl } })
      );
      const bundle = m.address.readServerRunBundle('global', 'run-1')!;
      return [bundle.queue?.shared.ipAdapterComfyUrl, m.address.runComfyNote(bundle)];
    };
    assert.deepEqual(read(COMFY), [COMFY, '']);
    assert.deepEqual(read(OLD), [undefined, NOTE]);
  });

  it('an address that isn’t text is taken as none', () => {
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(5 as never));
    const bundle = m.address.readServerRunBundle('global', 'run-1')!;
    assert.equal(bundle.queue?.comfyUi.apiUrl, '');
    assert.equal(m.address.runComfyNote(bundle), '');
  });

  it('every server read of a stored bundle goes through the one reader', () => {
    const src = fileURLToPath(new URL('../../', import.meta.url));
    const readers = fs
      .readdirSync(src, { recursive: true, encoding: 'utf8' })
      .map(file => file.split(path.sep).join('/'))
      .filter(file => /\.(?:ts|tsx|mts|js|mjs)$/.test(file) && !/\.test\.[a-z]+$/.test(file))
      .filter(file => /\breadRunBundle\(/.test(fs.readFileSync(path.join(src, file), 'utf8')));
    assert.deepEqual(readers.sort(), [
      'lib/day/run-comfy-address-server.ts',
      'lib/sqlite/scene-run-bundles.ts',
    ]);
  });
});
