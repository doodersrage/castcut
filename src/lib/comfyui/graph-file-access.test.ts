/**
 * Cross-account checks with sign-in on (security batch 2):
 *
 *  1. a graph the page sends POST /api/comfyui loads only files its account may open
 *     (graph-file-access-server.ts): another account's output, or an untraced file, is "Not found."
 *     and nothing reaches ComfyUI;
 *  2. a ComfyUI live id (clientId) is its first account's (live-client-owner-server.ts): another
 *     account can't open its stream or queue under it; the server's own ids are no account's;
 *     the ComfyUI jobs list shows the asker's jobs only;
 *  4. GET /api/film/assemble tells the server's free disk space to the administrator only (the
 *     local user with sign-in off).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  access: typeof import('./file-access-server');
  graph: typeof import('./graph-file-access-server');
  live: typeof import('./live-client-owner-server');
  queueRoute: typeof import('../../app/api/comfyui/route');
  liveRoute: typeof import('../../app/api/comfyui/live/route');
  jobsRoute: typeof import('../../app/api/comfyui/jobs/route');
  assembleRoute: typeof import('../../app/api/film/assemble/route');
  untraced: typeof import('../adult/untraced-file-check-server');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    access: await import('./file-access-server'),
    graph: await import('./graph-file-access-server'),
    live: await import('./live-client-owner-server'),
    queueRoute: await import('../../app/api/comfyui/route'),
    liveRoute: await import('../../app/api/comfyui/live/route'),
    jobsRoute: await import('../../app/api/comfyui/jobs/route'),
    assembleRoute: await import('../../app/api/film/assemble/route'),
    untraced: await import('../adult/untraced-file-check-server'),
  };
});

/** A dead address: every request is answered by the stub below, never by a real ComfyUI. */
const COMFY = 'http://127.0.0.1:27999';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';
/** Graphs posted to ComfyUI's /prompt, and every address asked. */
let posted: Array<Record<string, unknown>> = [];
let asked: string[] = [];
let jobsList: Array<{ id: string; status: string }> = [];

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.live.resetLiveClientClaims();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-graph-files-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  // A queued graph's own upload starts its picture check (graph-job-sources-server.ts): a stand-in
  // answers it, so no real model is asked.
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => undefined,
  });
  posted = [];
  asked = [];
  jobsList = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    if (url.pathname === '/prompt' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as {
        prompt: Record<string, unknown>;
        prompt_id?: string;
      };
      posted.push(body.prompt);
      // ComfyUI runs the job under the id sent.
      return Response.json({
        prompt_id: body.prompt_id ?? `p-${posted.length}`,
        number: 1,
        node_errors: {},
      });
    }
    if (url.pathname === '/api/jobs') return Response.json({ jobs: jobsList });
    if (url.pathname === '/view') return new Response('png', { status: 200 });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  await m.untraced.untracedChecksIdle();
  m.untraced.setUntracedCheckDepsForTests(null);
  globalThis.fetch = realFetch;
  resetStores();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  m.db.closeStudioDb();
});

/** Sign-in on with these accounts (the first is the admin); their session cookies. */
function signIn(...names: string[]): Record<string, string> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookies: Record<string, string> = {};
  names.forEach((name, index) => {
    const user = m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: index === 0 ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    cookies[name] = `prompt-studio-session=${token}`;
  });
  return cookies;
}

const output = (name: string) => ({ filename: name, subfolder: '', type: 'output' });

/** A finished graph that loads `image` and saves it again: a copy of the file, as a render. */
function copyGraph(image: string, classType = 'LoadImage', field = 'image') {
  return JSON.stringify({
    '1': { class_type: classType, inputs: { [field]: image } },
    '2': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
  });
}

async function queueAs(
  cookie: string | undefined,
  workflowJson: string,
  extra: Record<string, unknown> = {}
) {
  return m.queueRoute.POST(
    new Request('http://castcut.test/api/comfyui', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({
        prompt: 'a copy',
        model: 'qwen-image-edit-2511',
        comfy: { apiUrl: COMFY, workflowJson, workflowFinal: true },
        ...extra,
      }),
    })
  );
}

describe('1. files a page-sent graph loads', () => {
  it('names every loader’s file, models aside; a name no ComfyUI file has reads as null', () => {
    const names = m.graph.graphFileNames({
      '1': { class_type: 'LoadImage', inputs: { image: 'theirs_00001_.png [output]' } },
      '2': { class_type: 'LoadImageMask', inputs: { image: 'sub/mask.png', channel: 'alpha' } },
      '3': { class_type: 'VHS_LoadVideo', inputs: { video: 'clip.mp4' } },
      '4': { class_type: 'LoadAudio', inputs: { audio: '../../etc/passwd' } },
      '5': { class_type: 'UNETLoader', inputs: { unet_name: 'model.safetensors' } },
      '6': { class_type: 'SomePackLoadImageByName', inputs: { name: 'other.webp [temp]' } },
      '7': {
        class_type: 'LoadImageFromUrl',
        inputs: { url: `${COMFY}/view?filename=far.png&subfolder=&type=output` },
      },
      '8': { class_type: 'LoadImage', inputs: { image: '/abs/path.png' } },
      '9': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
    });
    assert.deepEqual(
      names.map(name => name.ref),
      [
        { filename: 'theirs_00001_.png', subfolder: '', type: 'output' },
        { filename: 'mask.png', subfolder: 'sub', type: 'input' },
        { filename: 'clip.mp4', subfolder: '', type: 'input' },
        null,
        { filename: 'other.webp', subfolder: '', type: 'temp' },
        { filename: 'far.png', subfolder: '', type: 'output' },
        null,
      ]
    );
  });

  it('a job’s sources: the picture and clip loaders’ files from the same list; sound and models add nothing; what can’t be followed makes the output’s own check apply', () => {
    const plain = m.graph.graphJobSources({
      '1': { class_type: 'LoadImage', inputs: { image: 'up.png' } },
      '2': { class_type: 'LoadImageMask', inputs: { image: 'sub/mask.png', channel: 'alpha' } },
      '3': { class_type: 'LoadImageOutput', inputs: { image: 'take_00001_.png [output]' } },
      '4': { class_type: 'LoadVideo', inputs: { file: 'clip.mp4' } },
      '5': { class_type: 'VHS_LoadVideo', inputs: { video: 'vhs.mp4', force_rate: 0 } },
      '6': { class_type: 'LoadAudio', inputs: { audio: 'voice.wav' } },
      '7': { class_type: 'VHS_LoadAudioUpload', inputs: { audio: 'song.mp3' } },
      '8': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
      '9': { class_type: 'ImageOnlyCheckpointLoader', inputs: { ckpt_name: 'svd.safetensors' } },
      '10': {
        class_type: 'WanVideoModelLoader',
        inputs: { model: 'wan.safetensors', base_precision: 'bf16', quantization: 'disabled' },
      },
      '11': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
    });
    assert.deepEqual(plain, {
      files: [
        { filename: 'up.png', subfolder: '', type: 'input' },
        { filename: 'mask.png', subfolder: 'sub', type: 'input' },
        { filename: 'take_00001_.png', subfolder: '', type: 'output' },
        { filename: 'clip.mp4', subfolder: '', type: 'input' },
        { filename: 'vhs.mp4', subfolder: '', type: 'input' },
      ],
      ownCheck: false,
    });
    assert.deepEqual(
      m.graph.graphJobSources({ '6': { class_type: 'LoadAudio', inputs: { audio: 'v.wav' } } }),
      { files: [], ownCheck: false }
    );
    const ownCheck = (node: { class_type: string; inputs: Record<string, unknown> }) =>
      m.graph.graphJobSources({ '1': node }).ownCheck;
    assert.equal(
      ownCheck({ class_type: 'LoadImageFromUrl', inputs: { url: 'https://example.invalid/a.png' } }),
      true
    );
    assert.equal(
      ownCheck({
        class_type: 'LoadImageFromUrl',
        inputs: { url: `${COMFY}/view?filename=far.png&subfolder=&type=output` },
      }),
      true,
      'a /view address given to another loader: followed, and checked itself'
    );
    assert.equal(ownCheck({ class_type: 'SomePackLoadPicture', inputs: { path: 'x/y.png' } }), true);
    assert.equal(ownCheck({ class_type: 'VHS_LoadImagesPath', inputs: { directory: 'frames/a' } }), true);
    assert.equal(
      ownCheck({ class_type: 'ETN_LoadImageBase64', inputs: { image: 'iVBORw0KGgo'.repeat(8) } }),
      true
    );
    assert.equal(ownCheck({ class_type: 'LoadImage', inputs: { image: '/abs/path.png' } }), true);
    assert.equal(ownCheck({ class_type: 'VHS_LoadImages', inputs: { directory: 'frames' } }), true);
    assert.equal(ownCheck({ class_type: 'LoadLatent', inputs: { latent: 'saved.latent' } }), true);
    assert.equal(
      ownCheck({ class_type: 'ImageFromWeb', inputs: { address: 'https://example.invalid/p' } }),
      true,
      'a node named for fetching, given an address'
    );
    assert.equal(
      ownCheck({ class_type: 'SomeNode', inputs: { src: 'https://example.invalid/p.webp?x=1' } }),
      true,
      'any node given a picture’s address'
    );
    assert.equal(
      ownCheck({ class_type: 'CLIPTextEncode', inputs: { text: 'see https://example.invalid' } }),
      false
    );
    assert.equal(ownCheck({ class_type: 'LoraLoader', inputs: { lora_name: 'a.safetensors' } }), false);
    assert.equal(
      ownCheck({
        class_type: 'LoadWanVideoT5TextEncoder',
        inputs: { model_name: 'umt5.safetensors', precision: 'bf16' },
      }),
      false
    );
  });

  it('another account’s output, by name: 404, and nothing reaches ComfyUI', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    m.owners.recordComfyJobOwner('p-bob', 'bob', { comfyUrl: COMFY });
    m.owners.recordComfyJobOutputs('p-bob', [output('bob_00001_.png')]);
    const refused = await queueAs(cookies.alice, copyGraph('bob_00001_.png [output]'));
    assert.equal(refused.status, 404);
    assert.deepEqual(await refused.json(), { error: 'Not found.' });
    assert.equal(posted.length, 0);
    // Nothing looked for it in ComfyUI either (no answer says whether it is there).
    assert.equal(
      asked.some(entry => entry.includes('bob_00001_')),
      false
    );
    // Through any loader, and as a ComfyUI /view address.
    for (const graph of [
      copyGraph('bob_00001_.png [output]', 'LoadImageOutput'),
      copyGraph('bob_00001_.png [output]', 'AnyPackLoadImage', 'path'),
      copyGraph(`${COMFY}/view?filename=bob_00001_.png&type=output`, 'LoadImageFromUrl', 'url'),
    ]) {
      assert.equal((await queueAs(cookies.alice, graph)).status, 404, graph);
    }
    // As the page sends a take's picture: a server workflow's {{INPUT_IMAGE}}, filled from params.
    const placeholder = JSON.stringify({
      '1': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
    });
    const byParams = await m.queueRoute.POST(
      new Request('http://castcut.test/api/comfyui', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookies.alice! },
        body: JSON.stringify({
          prompt: 'a copy',
          comfy: { apiUrl: COMFY, workflowJson: placeholder },
          params: { inputImageFilename: 'bob_00001_.png [output]' },
        }),
      })
    );
    assert.equal(byParams.status, 404, await byParams.clone().text());
    assert.equal(posted.length, 0);
    // Bob's own graph loading it is queued.
    const own = await queueAs(cookies.bob, copyGraph('bob_00001_.png [output]'));
    assert.equal(own.status, 200, await own.clone().text());
    assert.equal(posted.length, 1);
  });

  it('an untraced file: the administrator’s only; an absolute path or ".." for no account', async () => {
    const cookies = signIn('admin', 'alice');
    assert.equal((await queueAs(cookies.alice, copyGraph('made-in-comfy.png [output]'))).status, 404);
    assert.equal((await queueAs(cookies.admin, copyGraph('made-in-comfy.png [output]'))).status, 200);
    assert.equal((await queueAs(cookies.alice, copyGraph('../input/x.png'))).status, 404);
    assert.equal((await queueAs(cookies.admin, copyGraph('/etc/x.png'))).status, 404);
    assert.equal(posted.length, 1);
  });

  it('a file the account uploaded, and shared work, are queued', async () => {
    const cookies = signIn('admin', 'alice');
    m.owners.recordComfyFileOwner(
      { filename: 'alice-plate.png', subfolder: '', type: 'input' },
      'alice',
      'upload'
    );
    m.owners.recordComfyFileOwner(output('shared_00001_.png'), '', 'output');
    assert.equal((await queueAs(cookies.alice, copyGraph('alice-plate.png'))).status, 200);
    assert.equal(
      (await queueAs(cookies.alice, copyGraph('shared_00001_.png [output]'))).status,
      200
    );
    assert.equal(posted.length, 2);
  });

  it('a batch whose graph loads another account’s file: 404, nothing queued', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    m.owners.recordComfyJobOwner('p-bob', 'bob', { comfyUrl: COMFY });
    m.owners.recordComfyJobOutputs('p-bob', [output('bob_00002_.png')]);
    const refused = await queueAs(cookies.alice, copyGraph('bob_00002_.png [output]'), {
      prompt: undefined,
      prompts: ['one', 'two'],
    });
    assert.equal(refused.status, 404);
    assert.equal(posted.length, 0);
  });

  it('sign-in off (the one local user) and the operator’s token: as before', async () => {
    assert.equal((await queueAs(undefined, copyGraph('anything.png [output]'))).status, 200);
    signIn('admin');
    process.env.PROMPT_API_TOKEN = 'operator-token-long-enough-0123456789';
    const response = await m.queueRoute.POST(
      new Request('http://castcut.test/api/comfyui', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer operator-token-long-enough-0123456789',
        },
        body: JSON.stringify({
          prompt: 'a copy',
          comfy: { apiUrl: COMFY, workflowJson: copyGraph('anything.png [output]'), workflowFinal: true },
        }),
      })
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(posted.length, 2);
  });
});

describe('2. live ids and the jobs list', () => {
  const liveAs = (cookie: string | undefined, clientId: string) =>
    m.liveRoute.GET(
      new Request(`http://castcut.test/api/comfyui/live?clientId=${encodeURIComponent(clientId)}`, {
        headers: cookie ? { cookie } : {},
      })
    );

  it('an id is its first account’s: another can’t open its stream or queue under it', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    const plain = JSON.stringify({
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
    });
    const own = await queueAs(cookies.alice, plain, { clientId: 'alice-tab-1' });
    assert.equal(own.status, 200, await own.clone().text());
    // Bob names Alice's id: no stream (nothing opened toward ComfyUI), no job under it.
    assert.equal((await liveAs(cookies.bob, 'alice-tab-1')).status, 404);
    assert.equal((await queueAs(cookies.bob, plain, { clientId: 'alice-tab-1' })).status, 403);
    assert.equal(posted.length, 1);
    // The administrator is another account too.
    assert.equal((await liveAs(cookies.admin, 'alice-tab-1')).status, 404);
  });

  it('the server’s own ids carry every account’s jobs: no signed-in user opens them', async () => {
    const cookies = signIn('admin', 'alice');
    for (const id of ['castcut-run-watch', 'castcut-fix-area', 'castcut-pose', 'srv18c2f0a1b']) {
      assert.equal((await liveAs(cookies.alice, id)).status, 404, id);
      assert.equal((await liveAs(cookies.admin, id)).status, 404, id);
    }
    // No account at all: nothing.
    assert.equal((await liveAs(undefined, 'fresh-id')).status, 404);
  });

  it('the claim: first use wins, the operator and sign-in off use any id', () => {
    const alice = { kind: 'user' as const, id: 'alice' };
    const bob = { kind: 'user' as const, id: 'bob' };
    assert.equal(m.live.claimLiveClientId('tab', alice), true);
    assert.equal(m.live.claimLiveClientId('tab', alice), true);
    assert.equal(m.live.claimLiveClientId('tab', bob), false);
    assert.equal(m.live.claimLiveClientId('tab', { kind: 'operator' }), true);
    assert.equal(m.live.claimLiveClientId('castcut-run-watch', { kind: 'local' }), true);
    assert.equal(m.live.claimLiveClientId('tab', null), false);
    assert.equal(m.live.claimLiveClientId('  ', alice), false);
  });

  it('the jobs list: the asker’s jobs only (the administrator: theirs and untraced)', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    m.owners.recordComfyJobOwner('p-alice', 'alice', { comfyUrl: COMFY });
    m.owners.recordComfyJobOwner('p-bob', 'bob', { comfyUrl: COMFY });
    jobsList = [
      { id: 'p-alice', status: 'completed' },
      { id: 'p-bob', status: 'in_progress' },
      { id: 'p-comfy-made', status: 'completed' },
    ];
    const listFor = async (cookie: string) =>
      (
        (await (
          await m.jobsRoute.GET(
            new Request('http://castcut.test/api/comfyui/jobs', { headers: { cookie } })
          )
        ).json()) as { jobs: Array<{ id: string }> }
      ).jobs.map(job => job.id);
    assert.deepEqual(await listFor(cookies.alice), ['p-alice']);
    assert.deepEqual(await listFor(cookies.bob), ['p-bob']);
    assert.deepEqual(await listFor(cookies.admin), ['p-comfy-made']);
  });
});

describe('4. the film encoder’s free disk space', () => {
  const freeBytesFor = async (cookie?: string) =>
    (
      (await (
        await m.assembleRoute.GET(
          new Request('http://castcut.test/api/film/assemble', {
            headers: cookie ? { cookie } : {},
          })
        )
      ).json()) as { ok: boolean; freeBytes: number | null; available: boolean }
    );

  it('the administrator and the local user see it; any other account gets null', async () => {
    const local = await freeBytesFor();
    assert.equal(typeof local.freeBytes, 'number');
    const cookies = signIn('admin', 'alice');
    const admin = await freeBytesFor(cookies.admin);
    assert.equal(typeof admin.freeBytes, 'number');
    const alice = await freeBytesFor(cookies.alice);
    assert.equal(alice.freeBytes, null);
    // The rest of the answer is the same for everyone.
    assert.equal(alice.ok, true);
    assert.equal(alice.available, admin.available);
  });
});
