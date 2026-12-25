/**
 * #171: after a restart the server resumes each user's Scene run in the scope it was saved in
 * (resumeServerRuns, called at start by instrumentation-play.ts). With sign-in on and two users'
 * runs, each renders as its own user: its takes are saved in its own scope, and its ComfyUI jobs
 * are recorded as that user's, never the other's, the shared scope's or no one's.
 *
 * ComfyUI is a fetch stub: nothing leaves this process.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const COMFY = 'http://127.0.0.1:7871';
const APP = 'http://castcut.test';
const CAST = 'cast-1';

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_API_TOKEN',
  'CASTCUT_INPUT_STORE_DIR',
  'COMFYUI_API_URL',
  'COMFYUI_POOL',
  'LLM_API_BASE_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;

type Mods = {
  service: typeof import('./run-service-server');
  recheck: typeof import('./run-recheck-server');
  bundles: typeof import('../sqlite/scene-run-bundles');
  patches: typeof import('../sqlite/scene-run-patches');
  owners: typeof import('../sqlite/comfy-file-owners');
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('../auth/store');
  addresses: typeof import('../server/engine-addresses');
  settings: typeof import('../settings/cache');
  comfySettings: typeof import('../comfyui/settings');
};
let m: Mods;
let tempDir = '';
let png: Buffer;
/** Each job queued: its prompt id. */
let jobIds: string[] = [];

before(async () => {
  m = {
    service: await import('./run-service-server'),
    recheck: await import('./run-recheck-server'),
    bundles: await import('../sqlite/scene-run-bundles'),
    patches: await import('../sqlite/scene-run-patches'),
    owners: await import('../sqlite/comfy-file-owners'),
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
  process.env.LLM_API_BASE_URL = 'http://127.0.0.1:9/v1';
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.addresses.resetEngineAddressesForTests();
  jobIds = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/prompt' && init?.method === 'POST') {
      // The app sends its own job id (ComfyUI 0.3.45 and later keep it); older ones answer theirs.
      const sent = (JSON.parse(String(init.body)) as { prompt_id?: string }).prompt_id;
      const id = sent ?? `job-${jobIds.length + 1}`;
      jobIds.push(id);
      return Response.json({ prompt_id: id });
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
  // Nothing left rendering into the folder about to go, nor asking after the fakes are gone.
  for (const scope of ['user:alice', 'user:bob']) {
    m.service.pauseServerRun(scope, 'run-1');
    await until(() => !m.service.serverRunActive(scope, 'run-1'), 'a run never stopped');
    // And its checks run again after it, while the fakes are still here.
    await m.recheck.runRecheckGoing(`${scope}\u0000run-1`);
  }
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

function addUser(id: string) {
  m.auth.upsertUser({
    id,
    username: id,
    password: `${id}-password-long-enough`,
    role: 'user',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
}

/** A run the server was rendering when it stopped: its bundle, and its copy saved as running. */
function seedRunning(scope: string) {
  const bundle = bundleWith(COMFY);
  m.bundles.writeRunBundle(scope, 'run-1', bundle);
  const sceneTool = bundle.page.sceneTool;
  m.patches.writeRunState(scope, 'run-1', {
    sceneTool: { ...sceneTool, run: { ...sceneTool.run, state: 'running' } },
    patches: [],
    checks: {},
  });
}

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, what);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

type SavedState = {
  sceneTool: { run?: { state?: string }; stills: Array<{ promptId?: string }> };
};

describe('runs resumed after a restart, with sign-in on', () => {
  it("each renders in its saved scope, as its own user: nothing under the other's or the shared scope", async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    m.auth.invalidateAuthStoreCache();
    addUser('alice');
    addUser('bob');
    seedRunning('user:alice');
    seedRunning('user:bob');

    assert.equal(m.service.resumeServerRuns(APP), 2);
    await until(
      () =>
        !m.service.serverRunActive('user:alice', 'run-1') &&
        !m.service.serverRunActive('user:bob', 'run-1'),
      'the runs never ended'
    );

    const takenBy: Record<string, string[]> = {};
    for (const scope of ['user:alice', 'user:bob']) {
      const state = m.patches.readRunState(scope, 'run-1') as SavedState;
      assert.notEqual(state.sceneTool.run?.state, 'running', `${scope} ran to its end`);
      // Its take (the still the run queued): saved here, and its job recorded as this user's.
      const user = scope.slice('user:'.length);
      const taken = state.sceneTool.stills.flatMap(still => (still.promptId ? [still.promptId] : []));
      assert.ok(taken.length > 0, `${scope} has its take`);
      for (const id of taken) assert.deepEqual(m.owners.comfyJobOwners(id), [user], `${scope}: ${id}`);
      takenBy[user] = taken;
    }
    // Neither user's takes are in the other's run.
    assert.ok(!takenBy.alice!.some(id => takenBy.bob!.includes(id)));
    assert.equal(m.patches.readRunState('global', 'run-1'), null, 'nothing in the shared scope');
    const scopes = (
      m.db.getStudioDb().prepare('SELECT DISTINCT scope FROM scene_run_state').all() as Array<{
        scope: string;
      }>
    ).map(row => row.scope);
    assert.deepEqual(scopes.sort(), ['user:alice', 'user:bob']);

    // Every ComfyUI job is one user's alone, and each user's run queued its own.
    assert.ok(jobIds.length >= 2, `jobs: ${jobIds.join(', ')}`);
    const ownersOf = jobIds.map(id => m.owners.comfyJobOwners(id));
    for (const [index, owners] of ownersOf.entries()) {
      assert.equal(owners.length, 1, `${jobIds[index]}: ${owners.join(', ')}`);
      assert.ok(['alice', 'bob'].includes(owners[0]!), `${jobIds[index]}: ${owners[0]}`);
    }
    const flat = ownersOf.flat();
    assert.ok(flat.includes('alice') && flat.includes('bob'));
  });
});
