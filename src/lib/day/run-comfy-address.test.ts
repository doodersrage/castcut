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
  'LLM_VISION_MODEL',
  'PROMPT_NSFW_GENERATOR_ENABLED',
  'NEXT_PUBLIC_PLAYWRIGHT',
  'CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY',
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

/** A standing body, 0–1 of the still (OpenPose's 18 points). */
const STANDING = [
  [0.5, 0.1], [0.5, 0.2], [0.42, 0.2], [0.4, 0.35], [0.4, 0.48], [0.58, 0.2], [0.6, 0.35], [0.6, 0.48], [0.45, 0.5],
  [0.45, 0.7], [0.45, 0.9], [0.55, 0.5], [0.55, 0.7], [0.55, 0.9], [0.48, 0.08], [0.52, 0.08], [0.46, 0.09], [0.54, 0.09],
].map(([x, y]) => ({ x: x!, y: y! }));
/** DWPose's answer for a 512×768 picture with that many of her in it. */
const poseJson = (bodies: number) =>
  JSON.stringify({
    canvas_width: 512,
    canvas_height: 768,
    people: Array.from({ length: bodies }, () => ({
      pose_keypoints_2d: STANDING.flatMap(point => [point.x * 512, point.y * 768, 1]),
    })),
  });

/**
 * #558: two stand-in ComfyUIs, each knowing only the pictures uploaded to it and the jobs posted to
 * it. A run uploads, posts and waits on one of them.
 */
describe('a run stays on one ComfyUI (#558)', () => {
  type Host = {
    inputs: Set<string>;
    jobs: Set<string>;
    posted: string[];
    refuse?: () => Response;
    failed?: boolean;
    bodies?: number;
    holdFrom?: number;
    heldCount?: number;
  };
  let hosts: Record<string, Host>;
  /** Every step, as "step host". */
  let steps: string[];
  /** The pose reads: each job's bodies, and the host each was asked on. */
  let poseReads: Map<string, number>;
  let posesReadOn: string[];
  /** What the stand-in LLM answers every question with; '' is no LLM. */
  let llmSays: string;
  /** The picture every host's /view answers with. */
  let picture: Buffer;

  beforeEach(async () => {
    process.env.COMFYUI_POOL = `${COMFY},${SECOND}`;
    const { resetComfyUiPoolStatsCacheForTests } = await import('../comfyui/pool');
    resetComfyUiPoolStatsCacheForTests();
    const host = (): Host => ({ inputs: new Set(), jobs: new Set(), posted: [] });
    hosts = { [COMFY]: host(), [SECOND]: host() };
    steps = [];
    poseReads = new Map();
    // Each test's ComfyUIs are new: nothing the app uploaded before is in them.
    const { forgetKnownComfyInputs } = await import('../comfyui/comfy-input-upload-server');
    forgetKnownComfyInputs();
    // The pictures' own check reads clean, no model asked.
    const checks = await import('../adult/untraced-file-check-server');
    checks.setUntracedCheckDepsForTests({
      classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    });
    posesReadOn = [];
    llmSays = '';
    picture = png;
    let uploads = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const at = hosts[url.origin];
      if (!at && url.origin === 'http://127.0.0.1:9' && llmSays) {
        return url.pathname.endsWith('/chat/completions')
          ? Response.json({ choices: [{ message: { role: 'assistant', content: llmSays } }] })
          : Response.json({ data: [{ id: 'stand-in-vision' }] });
      }
      if (!at) {
        return url.pathname === '/icon.svg'
          ? new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })
          : new Response(null, { status: 404 });
      }
      if (url.pathname === '/prompt' && init?.method === 'POST') {
        steps.push(`post ${url.origin}`);
        if (at.refuse) return at.refuse();
        const body = JSON.parse(String(init.body)) as { prompt_id: string };
        // DWPose on a picture of this host's: how many bodies are in the one it holds.
        if (JSON.stringify(body).includes('"DWPreprocessor"')) {
          poseReads.set(body.prompt_id, at.bodies ?? 0);
          posesReadOn.push(url.origin);
          return Response.json({ prompt_id: body.prompt_id });
        }
        at.jobs.add(body.prompt_id);
        at.posted.push(body.prompt_id);
        return Response.json({ prompt_id: body.prompt_id });
      }
      if (url.pathname === '/upload/image') {
        const file = (init?.body as FormData).get('image') as File;
        const name = file?.name || `up-${(uploads += 1)}.png`;
        at.inputs.add(name);
        steps.push(`upload ${url.origin}`);
        return Response.json({ name, subfolder: '', type: 'input' });
      }
      const job = /^\/history\/([^/]+)$/.exec(url.pathname)?.[1];
      if (url.pathname === '/object_info/DWPreprocessor' && at.bodies !== undefined) {
        return Response.json({
          DWPreprocessor: { input: { required: { image: ['IMAGE'] }, optional: {} }, output: ['IMAGE'] },
        });
      }
      if (job && poseReads.has(job)) {
        return Response.json({
          [job]: {
            status: { status_str: 'success', completed: true },
            outputs: { '2': { openpose_json: [poseJson(poseReads.get(job)!)] } },
          },
        });
      }
      if (job) {
        steps.push(`wait ${url.origin}`);
        const held = at.holdFrom !== undefined && at.posted.indexOf(job) >= at.holdFrom;
        if (held) at.heldCount = (at.heldCount ?? 0) + 1;
        return Response.json(
          !held && at.jobs.has(job)
            ? {
                [job]: {
                  status: at.failed
                    ? { status_str: 'error', completed: false }
                    : { status_str: 'success', completed: true },
                  outputs: at.failed
                    ? {}
                    : { '9': { images: [{ filename: `${job}.png`, subfolder: '', type: 'output' }] } },
                },
              }
            : {}
        );
      }
      if (url.pathname === '/queue') {
        const running =
          at.holdFrom !== undefined ? at.posted.slice(at.holdFrom).map(id => [0, id]) : [];
        return Response.json({ queue_running: running, queue_pending: [] });
      }
      if (url.pathname === '/view') {
        const name = url.searchParams.get('filename') ?? '';
        const there =
          url.searchParams.get('type') === 'input'
            ? at.inputs.has(name)
            : at.jobs.has(name.replace(/\.png$/, ''));
        return there
          ? new Response(new Uint8Array(picture), { headers: { 'content-type': 'image/png' } })
          : new Response(null, { status: 404 });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
  });

  const hostsOf = (step: string) => [
    ...new Set(steps.filter(line => line.startsWith(`${step} `)).map(line => line.split(' ')[1])),
  ];

  /** The jobs posted, everywhere: a run of one Shot posts its dressed plate, then its take. */
  const posted = () => steps.filter(line => line.startsWith('post ')).length;
  const pinnedToSecond = () =>
    bundleWith(COMFY, { shared: { ipAdapterImageFilename: 'face.png', ipAdapterComfyUrl: SECOND } });

  it('its own: every step goes there, and each job once', async () => {
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(COMFY));
    await runToEnd('global');
    assert.deepEqual(
      { upload: hostsOf('upload'), post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
      { upload: [COMFY], post: [COMFY], wait: [COMFY], posted: 2 }
    );
  });

  it('its identity picture pinned to the other one: every step goes there, and each job once', async () => {
    m.bundles.writeRunBundle('global', 'run-1', pinnedToSecond());
    hosts[SECOND]!.inputs.add('face.png');
    await runToEnd('global');
    assert.deepEqual(
      { upload: hostsOf('upload'), post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
      { upload: [SECOND], post: [SECOND], wait: [SECOND], posted: 2 }
    );
    // Its re-check reads the takes there too.
    const { comfyUrl } = m.recheck.serverRecheckDeps({
      scope: 'global',
      runId: 'run-1',
      appOrigin: APP,
      isRendering: () => false,
    });
    assert.equal(comfyUrl, SECOND);
  });

  for (const [how, down] of [
    ['answers 502', () => new Response('Bad Gateway', { status: 502 })],
    [
      'refuses the connection',
      () => {
        throw new TypeError('fetch failed: connect ECONNREFUSED');
      },
    ],
  ] as const) {
    it(`its ComfyUI ${how} when a job is sent: the job goes to no other`, async () => {
      m.bundles.writeRunBundle('global', 'run-1', bundleWith(COMFY));
      const own = hosts[COMFY]!;
      own.refuse = () => {
        delete own.refuse;
        return down();
      };
      await runToEnd('global');
      assert.deepEqual(
        { post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
        { post: [COMFY], wait: [COMFY], posted: 2 }
      );
    });
  }

  it('a saved loopback address the queue reads as the server’s default: one pool member for every step', async () => {
    const pool = ['http://comfy-a.test:8188', 'http://comfy-b.test:8188'];
    for (const url of pool) hosts[url] = { inputs: new Set(), jobs: new Set(), posted: [] };
    process.env.COMFYUI_API_URL = pool[0];
    process.env.COMFYUI_POOL = pool.join(',');
    m.addresses.saveEngineAddress('comfyui', COMFY);
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(COMFY));
    await runToEnd('global');
    const [post] = hostsOf('post');
    assert.ok(post && pool.includes(post), post);
    assert.deepEqual(
      { upload: hostsOf('upload'), post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
      { upload: [post], post: [post], wait: [post], posted: 2 }
    );
  });

  it('an empty room’s picture isn’t sent to another when its ComfyUI is down', async () => {
    const { serverEmptyPlaceSteps } = await import('../location/picture-server');
    const { LOCATION_PICTURE_MODEL, locationPictureGraph } = await import('../location/picture');
    hosts[COMFY]!.refuse = () => new Response('Bad Gateway', { status: 502 });
    const queued = await serverEmptyPlaceSteps({ comfyUrl: COMFY }).queue!({
      prompt: 'an empty kitchen',
      negativePrompt: '',
      model: LOCATION_PICTURE_MODEL,
      workflowJson: JSON.stringify(locationPictureGraph({ name: 'Kitchen', look: '', setting: 'INT' }, 1)),
    } as never);
    assert.equal(queued.ok, false);
    assert.deepEqual(hostsOf('post'), [COMFY]);
  });

  /** The takes and clips the run filed, as the page gets them: the last word on each job. */
  const filed = () => {
    type Filed = { promptId: string; status: string; kind?: string; comfyUrl?: string; imageUrl?: string };
    const takes = m.patches
      .readRunPatches('global', 'run-1')
      .flatMap(row => (row.patch as { takes?: Filed[] }).takes ?? []);
    return [...new Map(takes.map(take => [take.promptId, take])).values()];
  };
  /** Stand-in pictures say nothing and no LLM looks at them: read by their words, as in e2e. */
  const checksByWords = () => {
    process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
    process.env.CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY = '1';
  };

  it('its clip too: made, waited for and filed there', async () => {
    checksByWords();
    const bundle = pinnedToSecond();
    bundle.page.sceneTool.run.auto.animate = true;
    m.bundles.writeRunBundle('global', 'run-1', bundle);
    hosts[SECOND]!.inputs.add('face.png');
    await runToEnd('global');
    // The dressed plate, the take and its clip.
    assert.deepEqual(
      { upload: hostsOf('upload'), post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
      { upload: [SECOND], post: [SECOND], wait: [SECOND], posted: 3 }
    );
    assert.deepEqual(
      filed().map(({ kind, status, comfyUrl }) => ({ kind, status, comfyUrl })),
      [
        { kind: undefined, status: 'completed', comfyUrl: SECOND },
        { kind: 'clip', status: 'completed', comfyUrl: SECOND },
      ]
    );
  });

  /** A mood whose adult check reads the pose too, of a picture that isn't one flat colour. */
  const asAdultRun = async (bundle: ReturnType<typeof bundleWith>) => {
    picture = await sharp({
      create: {
        width: 256,
        height: 256,
        channels: 3,
        background: '#777',
        noise: { type: 'gaussian', mean: 128, sigma: 60 },
      },
    })
      .png()
      .toBuffer();
    for (const host of Object.values(hosts)) host.bodies = 1;
    process.env.PROMPT_NSFW_GENERATOR_ENABLED = 'true';
    process.env.LLM_VISION_MODEL = 'stand-in-vision';
    llmSays = JSON.stringify({ answer: 'yes', confidence: 95, youngest_apparent_age: 35, people: 1 });
    Object.assign(bundle.settings, { intimateEnabled: true });
    bundle.page.sceneTool.dayMood = 'intimate';
    bundle.page.sceneTool.scenes[0]!.dayMood = 'intimate';
  };

  for (const ends of ['kept', 'withheld', 'failed', 'checked'] as const) {
    it(`picked up after a restart on another pool member: its take in flight is waited for where it was sent, and filed there (${ends})`, async () => {
      if (ends === 'kept') checksByWords();
      // No address of its own: the pool's next member at each start.
      const bundle = bundleWith('');
      if (ends === 'checked') {
        await asAdultRun(bundle);
      }
      // Hold the take back on the stand-in ComfyUI until the in-flight snapshot is taken (#960).
      // In "checked" the take is the first job (index 0); in the others the dressed plate is index 0.
      const holdFrom = ends === 'checked' ? 0 : 1;
      for (const host of Object.values(hosts)) {
        host.holdFrom = holdFrom;
        host.heldCount = 0;
      }
      let inFlight: unknown = null;
      try {
        m.bundles.writeRunBundle('global', 'run-1', bundle);
        assert.deepEqual(m.service.startServerRun('global', 'run-1', APP), { ok: true, started: true });
        await until(() => {
          const state = m.patches.readRunState('global', 'run-1') as {
            sceneTool?: { run?: { log?: { event: string }[] } };
          } | null;
          const log = state?.sceneTool?.run?.log ?? [];
          if (!log.some(line => line.event === 'queued')) return false;
          inFlight = structuredClone(state);
          return true;
        }, 'the take was never queued');
        const totalHeld = Object.values(hosts).reduce((sum, host) => sum + (host.heldCount ?? 0), 0);
        assert.ok(totalHeld > 0, `${ends}: expected take to be held in flight when snapshot was taken`);
        const snapshotLog =
          (inFlight as { sceneTool?: { run?: { log?: { event: string }[] } } })?.sceneTool?.run
            ?.log ?? [];
        assert.ok(
          !snapshotLog.some(line => line.event === 'completed' || line.event === 'failed'),
          `${ends}: snapshot must not already contain a finished take`
        );
      } finally {
        for (const host of Object.values(hosts)) host.holdFrom = undefined;
      }
      await until(() => !m.service.serverRunActive('global', 'run-1'), 'the run never ended');
      const [first] = hostsOf('post');
      const second = first === COMFY ? SECOND : COMFY;
      // The server stopped with the take in flight: what it had saved then, started again.
      steps = [];
      posesReadOn = [];
      m.patches.writeRunState('global', 'run-1', inFlight as never);
      const before = m.patches.readRunPatches('global', 'run-1').at(-1)!.seq;
      if (ends === 'failed') hosts[first!]!.failed = true;
      // The other member holds a file of the same name.
      if (ends === 'checked') hosts[second]!.jobs = new Set(hosts[first!]!.jobs);
      // The next start's pick is the other member.
      const { getComfyUiBaseUrl } = await import('../comfyui/client');
      while (getComfyUiBaseUrl() !== first);
      await runToEnd('global');
      if (ends === 'checked') {
        assert.deepEqual([...new Set(posesReadOn)], [first], `not ${second}`);
        return;
      }
      assert.deepEqual({ wait: hostsOf('wait'), posted: posted() }, { wait: [first], posted: 0 });
      // The page asks after the take where it says it is: the member it was sent to, not `second`.
      const [take] = m.patches
        .readRunPatches('global', 'run-1', before)
        .flatMap(row => (row.patch as { takes?: ReturnType<typeof filed> }).takes ?? []);
      assert.equal(take?.status, ends === 'failed' ? 'error' : 'completed');
      assert.equal(take?.comfyUrl, first, `not ${second}`);
      if (take?.imageUrl) {
        assert.equal(new URL(take.imageUrl, APP).searchParams.get('comfyUrl'), first);
      }
    });
  }

  for (const from of ['the page', 'the server'] as const) {
    it(`started by ${from}, its takes filed by a page meanwhile: a kept take the check passed isn’t on the list, and stays held`, async () => {
      const bundle = bundleWith(COMFY);
      await asAdultRun(bundle);
      // Its own run: nothing an earlier one still re-checks stops for it, or is in its way.
      const id = `from-${from.replace(' ', '-')}`;
      bundle.runId = id;
      bundle.page.sceneTool.run.id = id;
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      const inner = globalThis.fetch;
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
        const job = /\/history\/([^/?]+)$/.exec(String(args[0] instanceof Request ? args[0].url : args[0]))?.[1];
        if (job && hosts[COMFY]!.jobs.has(job)) {
          upsertGalleryEntries('', [
            {
              id: `row-${job}`,
              promptId: job,
              prompt: 'p',
              status: 'completed',
              queuedAt: 1,
              images: [{ filename: `${job}.png`, subfolder: '', type: 'output' }],
              adultCheck: { state: 'passed', at: 1 },
            },
          ]);
        }
        return inner(...args);
      }) as typeof fetch;
      m.bundles.writeRunBundle('global', id, bundle);
      const started =
        from === 'the page'
          ? await m.service.startServerRunFromPage('global', id, APP)
          : m.service.startServerRun('global', id, APP);
      assert.deepEqual(started, { ok: true, started: true });
      await until(() => !m.service.serverRunActive('global', id), 'the run never ended');
      const { sceneTool } = m.patches.readRunState('global', id) as {
        sceneTool: { run: { flagged?: object; log: { detail?: string }[] }; scenes: { keptTakeId?: string }[] };
      };
      const kept = sceneTool.scenes[0]!.keptTakeId;
      const lines = sceneTool.run.log.map(line => line.detail).join('\n');
      assert.ok(kept, lines);
      assert.equal(lines.includes('the server’s adult check isn’t finished'), true, 'it waits when picked');
      assert.equal(lines.includes('as the run ended'), false, lines);
      const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
      assert.equal(adultHeldIndexFor(null).held({ promptId: kept }), true);
    });
  }

  /** Two ComfyUIs that both hold Castcut_00001_.png: a woman standing on COMFY, no one on SECOND. */
  const sameName = async () => {
    hosts[COMFY]!.jobs.add('Castcut_00001_');
    hosts[SECOND]!.jobs.add('Castcut_00001_');
    hosts[COMFY]!.bodies = 1;
    hosts[SECOND]!.bodies = 0;
    // Auto-review asks its other questions too: answered with nothing wrong.
    process.env.LLM_VISION_MODEL = 'stand-in-vision';
    llmSays = JSON.stringify({ faceIntegrity: 5, outfitMatch: 5, anatomy: 5, flags: [] });
    const owners = await import('../comfyui/file-owner-server');
    await owners.noteQueuedComfyJob('Castcut_00001_', COMFY, '');
    owners.noteComfyJobOutputs('Castcut_00001_', [
      { filename: 'Castcut_00001_.png', subfolder: '', type: 'output' },
    ]);
  };
  const view = (comfyUrl?: string) =>
    `/api/comfyui/view?filename=Castcut_00001_.png&subfolder=&type=output${comfyUrl ? `&comfyUrl=${encodeURIComponent(comfyUrl)}` : ''}`;
  const takeReport = (autoReviewStills: boolean) =>
    ({
      prompt: 'a woman standing at the stove',
      slot: { id: 'evening', label: 'Evening', location: 'kitchen', sceneHints: 'standing' },
      toolSettings: { dayMood: 'everyday', redoPoseMisses: true, autoReviewStills },
      leadNoun: 'woman',
      plate: null,
      wardrobeLabel: () => '',
      poseExpectation: {
        keypoints: [STANDING],
        aspect: 512 / 768,
        style: 'openpose',
        poseKey: 'stand:1',
      },
    }) as never;
  /** The re-check of a run that is on SECOND now, one check of the take at `imageUrl`. */
  const recheckOnSecond = async (check: 'pose' | 'review', imageUrl: string) => {
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(SECOND));
    const deps = m.recheck.serverRecheckDeps({
      scope: 'global',
      runId: 'run-1',
      appOrigin: APP,
      isRendering: () => false,
    });
    assert.equal(deps.comfyUrl, SECOND);
    const report = takeReport(check === 'review');
    const done = await deps.checks[check]!({ imageUrl, sceneId: 's1', report, state: {} as never });
    return done?.checks;
  };

  for (const check of ['pose', 'review'] as const) {
    it(`a re-check on another pool member reads a take's pose where the take is (${check})`, async () => {
      await sameName();
      const checks = await recheckOnSecond(check, view(COMFY));
      assert.deepEqual([...new Set(posesReadOn)], [COMFY]);
      assert.ok((checks?.pose ?? 0) > 0.9, `her standing: ${JSON.stringify(checks)}`);
    });

    it(`a take with no address, or one no longer set up: its run's ComfyUI (${check})`, async () => {
      // Auto-review reads the picture itself first, and an address not set up is never asked.
      for (const imageUrl of check === 'pose' ? [view(), view(OLD)] : [view()]) {
        await sameName();
        posesReadOn = [];
        await recheckOnSecond(check, imageUrl);
        assert.deepEqual([...new Set(posesReadOn)], [SECOND], imageUrl);
      }
    });
  }

  it('one ComfyUI: a re-check reads there, however the take names it', async () => {
    delete process.env.COMFYUI_POOL;
    for (const imageUrl of [view(), view(COMFY), view(`${COMFY}/`)]) {
      await sameName();
      posesReadOn = [];
      m.bundles.writeRunBundle('global', 'run-1', bundleWith(COMFY));
      const deps = m.recheck.serverRecheckDeps({
        scope: 'global',
        runId: 'run-1',
        appOrigin: APP,
        isRendering: () => false,
      });
      await deps.checks.pose!({ imageUrl, sceneId: 's1', report: takeReport(false), state: {} as never });
      assert.deepEqual(posesReadOn, [COMFY], imageUrl);
    }
  });

  /** The pool members that answer a health read; the others refuse the connection. */
  const poolAnswers = (up: string[]) => {
    asked = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      asked.push(`GET ${url.origin}${url.pathname}`);
      if (!up.includes(url.origin)) throw new TypeError('fetch failed: connect ECONNREFUSED');
      return url.pathname === '/system_stats'
        ? Response.json({ devices: [{ vram_free: 8e9, vram_total: 24e9 }] })
        : Response.json({ queue_running: [], queue_pending: [] });
    }) as typeof fetch;
  };
  /** The pool's next turn is `url`. In step with the resolve that follows: nothing awaited. */
  const nextInTurn = async (url: string) => {
    const { pickComfyUiFromPool, parseComfyUiPool } = await import('../comfyui/pool');
    const pool = parseComfyUiPool();
    const last = pool[(pool.indexOf(url) + pool.length - 1) % pool.length];
    while (pickComfyUiFromPool() !== last);
  };

  it('no address of its own: a start asks the pool first, and leaves out a member that is down (#633)', async () => {
    for (const [down, up] of [
      [COMFY, SECOND],
      [SECOND, COMFY],
    ] as const) {
      const { resetComfyUiPoolStatsCacheForTests } = await import('../comfyui/pool');
      resetComfyUiPoolStatsCacheForTests();
      poolAnswers([up]);
      await nextInTurn(down);
      assert.equal(await m.address.runComfyUrlAtStart(bundleWith('') as never), up, `${down} is down`);
    }
  });

  it('a start that has its address, or one ComfyUI, doesn’t ask (#633)', async () => {
    poolAnswers([COMFY, SECOND]);
    assert.equal(await m.address.runComfyUrlAtStart(bundleWith(SECOND) as never), SECOND);
    assert.equal(await m.address.runComfyUrlAtStart(pinnedToSecond() as never), SECOND);
    delete process.env.COMFYUI_POOL;
    assert.equal(await m.address.runComfyUrlAtStart(bundleWith('') as never), COMFY);
    assert.deepEqual(asked, []);
    // A pool of one has nothing to choose, down or not.
    process.env.COMFYUI_POOL = COMFY;
    poolAnswers([]);
    assert.equal(await m.address.runComfyUrlAtStart(bundleWith('') as never), COMFY);
  });

  it('a run started with no address renders on the member that is up (#633)', async () => {
    m.bundles.writeRunBundle('global', 'run-1', bundleWith(''));
    const members = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === COMFY) throw new TypeError('fetch failed: connect ECONNREFUSED');
      return url.pathname === '/system_stats'
        ? Response.json({ devices: [{ vram_free: 8e9, vram_total: 24e9 }] })
        : members(input, init);
    }) as typeof fetch;
    await nextInTurn(COMFY);
    await runToEnd('global');
    assert.deepEqual(
      { upload: hostsOf('upload'), post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
      { upload: [SECOND], post: [SECOND], wait: [SECOND], posted: 2 }
    );
  });

  for (const how of ['picked for it', 'its own', 'its identity picture’s'] as const) {
    it(`a loopback pool member beside a server on another address, ${how}: every step goes there (#633)`, async () => {
      const lan = 'http://comfy-a.test:8188';
      hosts[lan] = { inputs: new Set(['face.png']), jobs: new Set(), posted: [] };
      hosts[SECOND]!.inputs.add('face.png');
      process.env.COMFYUI_API_URL = lan;
      process.env.COMFYUI_POOL = `${lan},${SECOND}`;
      const bundle =
        how === 'picked for it'
          ? bundleWith('')
          : how === 'its own'
            ? bundleWith(SECOND)
            : bundleWith(lan, {
                shared: { ipAdapterImageFilename: 'face.png', ipAdapterComfyUrl: SECOND },
              });
      m.bundles.writeRunBundle('global', 'run-1', bundle);
      await nextInTurn(SECOND);
      await runToEnd('global');
      assert.deepEqual(
        { upload: hostsOf('upload'), post: hostsOf('post'), wait: hostsOf('wait'), posted: posted() },
        { upload: [SECOND], post: [SECOND], wait: [SECOND], posted: 2 }
      );
      assert.deepEqual(filed().map(take => take.comfyUrl), [SECOND]);
    });
  }
});
