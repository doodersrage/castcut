/**
 * "Fix an area" re-runs a picture's graph (fix-area-server.ts) and posts it to ComfyUI itself, so
 * the loader-file rule of /api/comfyui (graph-file-access-server.ts) must hold here too: with
 * sign-in on, an account's fix may load only files it may open. The files the fix stages itself
 * (the still, the grey fill, the masks, a face cut) are the request's own.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  access: typeof import('../comfyui/file-access-server');
  live: typeof import('../comfyui/live-client-owner-server');
  route: typeof import('../../app/api/fix-area/route');
};
let m: Mods;
let png: Buffer;
let maskDataUrl: string;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    access: await import('../comfyui/file-access-server'),
    live: await import('../comfyui/live-client-owner-server'),
    route: await import('../../app/api/fix-area/route'),
  };
  png = await sharp({
    create: { width: 64, height: 64, channels: 3, background: '#808080' },
  })
    .png()
    .toBuffer();
  const mask = await sharp({
    create: { width: 64, height: 64, channels: 3, background: '#000000' },
  })
    .composite([
      {
        input: await sharp({
          create: { width: 24, height: 24, channels: 3, background: '#ffffff' },
        })
          .png()
          .toBuffer(),
        left: 20,
        top: 20,
      },
    ])
    .png()
    .toBuffer();
  maskDataUrl = `data:image/png;base64,${mask.toString('base64')}`;
});

/** A dead address: every request is answered by the stub below, never by a real ComfyUI. */
const COMFY = 'http://127.0.0.1:27998';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'COMFYUI_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';
let posted: Array<Record<string, unknown>> = [];
/** Every file name ComfyUI was asked to serve (/view). */
let viewed: string[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-fix-area-files-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.live.resetLiveClientClaims();
  posted = [];
  viewed = [];
  let uploads = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.pathname === '/prompt' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { prompt: Record<string, unknown> };
      posted.push(body.prompt);
      return Response.json({ prompt_id: `fix-${posted.length}`, number: 1, node_errors: {} });
    }
    if (url.pathname === '/view') {
      if (init?.method === 'HEAD') return new Response(null, { status: 404 });
      viewed.push(url.searchParams.get('filename') ?? '');
      return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname === '/upload/image' || url.pathname === '/upload/mask') {
      uploads += 1;
      return Response.json({ name: `fix-area-upload-${uploads}.png`, subfolder: '', type: 'input' });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  m.db.closeStudioDb();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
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
    cookies[name] = `prompt-studio-session=${m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    })}`;
  });
  return cookies;
}

const input = (filename: string) => ({ filename, subfolder: '', type: 'input' });

/** Alice's still (her render) and the inputs named below, each recorded to its owner. */
function seedFiles() {
  m.owners.recordComfyJobOwner('p-alice', 'alice', { comfyUrl: COMFY });
  m.owners.recordComfyJobOutputs('p-alice', [
    { filename: 'alice_00001_.png', subfolder: '', type: 'output' },
  ]);
  m.owners.recordComfyFileOwner(input('alice-face.png'), 'alice', 'upload');
  m.owners.recordComfyFileOwner(input('alice-plate.png'), 'alice', 'upload');
  m.owners.recordComfyFileOwner(input('bob-plate.png'), 'bob', 'upload');
  m.owners.recordComfyJobOwner('p-bob', 'bob', { comfyUrl: COMFY });
  m.owners.recordComfyJobOutputs('p-bob', [
    { filename: 'bob_00001_.png', subfolder: '', type: 'output' },
  ]);
}

/** A trimmed Qwen-Image 2.1 still graph whose two pictures are `face` and `plate`. */
function stillGraph(face: string, plate: string) {
  return {
    '8': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['925', 0],
        guider: ['926', 0],
        sampler: ['927', 0],
        sigmas: ['928', 0],
        latent_image: ['924', 0],
      },
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['920', 0] } },
    '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'Castcut' } },
    '900': { class_type: 'LoadImage', inputs: { image: face } },
    '903': { class_type: 'LoadImage', inputs: { image: plate } },
    '918': {
      class_type: 'UNETLoader',
      inputs: { unet_name: 'qwen_image_2.1_bf16.safetensors', weight_dtype: 'default' },
    },
    '919': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl.safetensors', type: 'qwen_image' } },
    '920': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae.safetensors' } },
    '923': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['919', 0],
        vae: ['920', 0],
        prompt: 'Edit <image1>: a walk.',
        negative_prompt: '',
        resolution: 1280,
        'images.image_1': ['900', 0],
        'images.image_2': ['903', 0],
      },
    },
    '924': { class_type: 'EmptyLatentImage', inputs: { width: 64, height: 64, batch_size: 1 } },
    '925': { class_type: 'RandomNoise', inputs: { noise_seed: 5 } },
    '926': { class_type: 'BasicGuider', inputs: { model: ['918', 0], conditioning: ['923', 0] } },
    '927': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '928': { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.5, 0.0' } },
  };
}

async function fixAs(cookie: string, body: Record<string, unknown>) {
  return m.route.POST(
    new Request('http://castcut.test/api/fix-area', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        imageUrl: `${COMFY}/view?filename=alice_00001_.png&subfolder=&type=output`,
        mask: maskDataUrl,
        candidates: 1,
        seeds: [7],
        comfyUrl: COMFY,
        ...body,
      }),
    })
  );
}

/** Every LoadImage file name in the graphs posted to ComfyUI. */
function postedImages(): string[] {
  return posted.flatMap(graph =>
    Object.values(graph as Record<string, { class_type?: string; inputs?: { image?: unknown } }>)
      .filter(node => node.class_type === 'LoadImage' && typeof node.inputs?.image === 'string')
      .map(node => String(node.inputs!.image))
  );
}

describe('Fix an area: the files its graph loads (sign-in on)', () => {
  it('another account’s output named in the graph: "Not found.", and nothing is queued', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    seedFiles();
    const response = await fixAs(cookies.alice!, {
      workflow: stillGraph('alice-face.png', 'bob_00001_.png [output]'),
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Not found.' });
    assert.equal(posted.length, 0);
  });

  it('Fix the face: another account’s plate in the graph is never read or cut', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    seedFiles();
    const response = await fixAs(cookies.alice!, {
      mode: 'face',
      workflow: stillGraph('pose-guide.png', 'bob-plate.png'),
    });
    assert.equal(response.status, 404);
    assert.equal(viewed.includes('bob-plate.png'), false, `viewed: ${viewed.join(', ')}`);
    assert.equal(posted.length, 0);
  });

  it('her own still and inputs: queued, with the files the fix staged itself', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    seedFiles();
    const response = await fixAs(cookies.alice!, {
      workflow: stillGraph('alice-face.png', 'alice-plate.png'),
    });
    const body = (await response.json()) as { available?: boolean; jobs?: unknown[] };
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.available, true, JSON.stringify(body));
    assert.equal(posted.length, 1);
    // Her own picture stays; the fix's own staged uploads are in the graph too.
    const images = postedImages();
    assert.ok(images.some(name => name.startsWith('fix-area-upload-')), images.join(', '));
    assert.equal(
      images.some(name => name.includes('bob')),
      false
    );
  });

  it('the administrator: the same rule as /api/comfyui (untraced files yes, another account’s no)', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    seedFiles();
    const untracedStill = `${COMFY}/view?filename=made-in-comfy_00001_.png&subfolder=&type=output`;
    const own = await fixAs(cookies.admin!, {
      imageUrl: untracedStill,
      workflow: stillGraph('made-in-comfy-face.png [output]', 'made-in-comfy-plate.png [output]'),
    });
    assert.equal(own.status, 200, await own.clone().text());
    assert.equal(posted.length, 1);
    const theirs = await fixAs(cookies.admin!, {
      imageUrl: untracedStill,
      workflow: stillGraph('made-in-comfy-face.png [output]', 'bob_00001_.png [output]'),
    });
    assert.equal(theirs.status, 404);
    assert.equal(posted.length, 1);
  });

  it('sign-in off: unchanged (the one local user)', async () => {
    seedFiles();
    const response = await m.route.POST(
      new Request('http://castcut.test/api/fix-area', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          imageUrl: `${COMFY}/view?filename=alice_00001_.png&subfolder=&type=output`,
          mask: maskDataUrl,
          candidates: 1,
          seeds: [7],
          comfyUrl: COMFY,
          workflow: stillGraph('alice-face.png', 'bob_00001_.png [output]'),
        }),
      })
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(posted.length, 1);
  });
});

describe('Fix an area: its live id (sign-in on), as on /api/comfyui', () => {
  it('another account’s live id, or one of the server’s: refused, nothing queued', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    seedFiles();
    // Bob's page holds its live id (it opened its stream or queued with it first).
    assert.equal(m.live.claimLiveClientId('page-bob-1', { kind: 'user', id: 'bob' }), true);
    for (const clientId of ['page-bob-1', 'castcut-run-watch', 'castcut-fix-area']) {
      const response = await fixAs(cookies.alice!, {
        clientId,
        workflow: stillGraph('alice-face.png', 'alice-plate.png'),
      });
      assert.equal(response.status, 403, clientId);
    }
    assert.equal(posted.length, 0);
  });

  it('her own new live id: claimed and queued; no id: the server’s own, as before', async () => {
    const cookies = signIn('admin', 'alice', 'bob');
    seedFiles();
    const mine = await fixAs(cookies.alice!, {
      clientId: 'page-alice-1',
      workflow: stillGraph('alice-face.png', 'alice-plate.png'),
    });
    assert.equal(mine.status, 200, await mine.clone().text());
    // Now hers: Bob can't take it.
    assert.equal(m.live.claimLiveClientId('page-alice-1', { kind: 'user', id: 'bob' }), false);
    const none = await fixAs(cookies.alice!, {
      workflow: stillGraph('alice-face.png', 'alice-plate.png'),
    });
    assert.equal(none.status, 200, await none.clone().text());
    assert.equal(posted.length, 2);
  });
});
