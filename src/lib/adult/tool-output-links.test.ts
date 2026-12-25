/**
 * A picture or clip a tool makes from another is held exactly while that one is: each tool is run
 * on a stand-in ComfyUI, then its source is held and let go. With sign-in off and on.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { cameraChoiceLine } from '../pose/camera-shot';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'COMFYUI_API_URL',
  'CASTCUT_EXTEND_KEYFRAMES',
  'PROMPT_SESSION_SECRET',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
const STILL = 'made_still.png';
const CLIP = 'made_clip.mp4';
const view = (filename: string, type = 'output') =>
  `/api/comfyui/view?${new URLSearchParams({ filename, subfolder: '', type })}`;

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  access: typeof import('../comfyui/file-access-server');
  auth: typeof import('../auth/store');
  held: typeof import('../sqlite/adult-held');
  heldServer: typeof import('../gallery/adult-held-server');
  seal: typeof import('../gallery/adult-seal-server');
  untraced: typeof import('./untraced-file-check-server');
};
// The tools' clips are made with ffmpeg. Like the film tests, these skip without it, except where
// CI says ffmpeg must be there (CASTCUT_REQUIRE_FFMPEG=1). The release job has no ffmpeg.
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}
const NEEDS_FFMPEG = { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' };

let m: Mods;
let inputs: typeof import('../comfyui/comfy-input-upload-server');
let media: { png: Buffer; mp4: Buffer; wav: Buffer };
let mediaDir = '';
let tempDir = '';
/** Kept between tests: the app doesn't send a file it has sent before again. */
let comfyFiles: Map<string, Buffer>;
/** What the stand-in's next graphs save. */
let saves: 'png' | 'mp4' = 'png';
let jobs = 0;
let probes: Array<Array<{ x: number; distance: number }>> = [];

before(async () => {
  inputs = await import('../comfyui/comfy-input-upload-server');
  // Nothing to wait for between graphs, and no local model to unload.
  const heavy = await import('../server/heavy-graph-server');
  mock.module('../server/heavy-graph-server', {
    namedExports: {
      ...heavy,
      freeComfyAndSettle: async () => undefined,
      runHeavyComfyGraph: (input: Parameters<typeof heavy.runHeavyComfyGraph>[0]) =>
        heavy.runHeavyComfyGraph(input, {
          freeLlm: async () => undefined as never,
          freeComfy: async () => true,
          wait: async () => undefined,
        }),
    },
  });
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    access: await import('../comfyui/file-access-server'),
    auth: await import('../auth/store'),
    held: await import('../sqlite/adult-held'),
    heldServer: await import('../gallery/adult-held-server'),
    seal: await import('../gallery/adult-seal-server'),
    untraced: await import('./untraced-file-check-server'),
  };
  mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-tool-media-'));
  const at = (name: string) => path.join(mediaDir, name);
  const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);
  if (hasFfmpeg) {
  ffmpeg('-f', 'lavfi', '-i', 'sine=d=4', at('a.wav'));
  ffmpeg(
    ...['-f', 'lavfi', '-i', 'testsrc=s=320x240:r=24:d=2', '-f', 'lavfi', '-i', 'sine=d=2'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', at('a.mp4')]
  );
  }
  const graph = JSON.stringify({
    '1': {
      class_type: 'TextEncodeQwenImage21',
      inputs: { prompt: `One woman alone. ${cameraChoiceLine({ shot: 'waist' })}` },
    },
    '2': { class_type: 'EmptySD3LatentImage', inputs: { width: 832, height: 1216 } },
  });
  const plain = await sharp({
    create: { width: 832, height: 1216, channels: 3, background: '#887766' },
  })
    .png()
    .toBuffer();
  media = {
    png: withText(plain, 'prompt', graph),
    mp4: hasFfmpeg ? fs.readFileSync(at('a.mp4')) : Buffer.alloc(0),
    wav: hasFfmpeg ? fs.readFileSync(at('a.wav')) : Buffer.alloc(0),
  };
});

/** A PNG with one text chunk after its header, as ComfyUI saves its graph. */
function withText(png: Buffer, key: string, text: string): Buffer {
  const data = Buffer.from(`${key}\0${text}`, 'latin1');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write('tEXt', 4, 'latin1');
  data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, 8 + data.length)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

after(() => {
  m.db.closeStudioDb();
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

const OPTIONS: Record<string, unknown> = {
  unet_name: [['qwen_image_edit_2511_fp8_e4m3fn.safetensors']],
  lora_name: [['Qwen-Image-Edit-2511-Lightning-4steps-V1.0-fp32.safetensors']],
  clip_name: [['qwen_2.5_vl_7b_fp8_scaled.safetensors']],
  vae_name: [['qwen_image_vae.safetensors']],
};

async function comfy(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input.toString());
  const none = new Response('nope', { status: 404 });
  if (url.host !== '127.0.0.1:8188') return none;
  const body = () => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (url.pathname === '/view') {
    const bytes = comfyFiles.get(url.searchParams.get('filename') ?? '');
    return bytes
      ? new Response(new Uint8Array(bytes), {
          headers: {
            'content-type': url.searchParams.get('filename')?.endsWith('.mp4')
              ? 'video/mp4'
              : 'image/png',
          },
        })
      : none;
  }
  if (url.pathname === '/upload/image') {
    const file = (init?.body as FormData).get('image') as File;
    comfyFiles.set(file.name, Buffer.from(await file.arrayBuffer()));
    return Response.json({ name: file.name, subfolder: '', type: 'input' });
  }
  if (url.pathname === '/models/checkpoints')
    return Response.json(['Qwen-Rapid-AIO-NSFW-v23.safetensors']);
  if (url.pathname === '/models/loras') {
    const { RELIGHT_LORA } = await import('../edit/relight');
    const models = [
      (await import('../clip/motion-brush')).MOTION_BRUSH_MODELS.lora,
      (await import('../audio/lip-sync')).LIP_SYNC_MODELS.lora,
      (await import('../audio/music-dance')).MUSIC_DANCE_MODELS.lora,
      (await import('../clip/realism')).CLIP_REALISM_MODELS.lora,
    ];
    return Response.json([RELIGHT_LORA, ...models]);
  }
  if (url.pathname.startsWith('/object_info/')) {
    const name = url.pathname.split('/').pop()!;
    return Response.json({ [name]: { input: { required: { ...OPTIONS, images: ['IMAGE'] } } } });
  }
  if (url.pathname === '/castcut/info')
    return Response.json({
      version: '9.9.9',
      routes: ['analyze'],
      analyze: { faceAnalysis: true, ops: ['face-boxes', 'face-probe'] },
    });
  if (url.pathname === '/castcut/analyze') {
    if (body().op === 'face-probe') return Response.json({ faces: probes.shift() ?? [] });
    return Response.json({
      results: [{ rotation: 'none', boxes: [{ x: 370, y: 180, width: 90, height: 110 }] }],
    });
  }
  if (url.pathname === '/prompt') {
    jobs += 1;
    const id = `job-${jobs}`;
    graphs.set(id, Object.keys(body().prompt as Record<string, unknown>));
    return Response.json({ prompt_id: id, number: jobs });
  }
  if (url.pathname.startsWith('/history/')) {
    const id = url.pathname.split('/').pop()!;
    const nodes = graphs.get(id);
    if (!nodes) return Response.json({});
    const filename = `Castcut-${id}.${saves}`;
    comfyFiles.set(filename, media[saves]);
    const saved = { images: [{ filename, subfolder: '', type: 'output' }] };
    return Response.json({
      [id]: {
        status: { completed: true, status_str: 'success', messages: [] },
        outputs: Object.fromEntries(nodes.map(node => [node, saved])),
      },
    });
  }
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  return none;
}
const graphs = new Map<string, string[]>();

function reset() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-tool-links-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.CASTCUT_EXTEND_KEYFRAMES = 'off';
  comfyFiles = new Map([
    [STILL, media.png],
    ['face.png', media.png],
    ['partner.png', media.png],
    [CLIP, media.mp4],
  ]);
  probes = [];
  graphs.clear();
  // ComfyUI and the database are new each test: what the app wrote before is written again.
  inputs.forgetKnownComfyInputs();
  globalThis.fetch = comfy as typeof fetch;
  reset();
  // The picture check passes what it reads, with no model.
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => true,
    log: () => undefined,
  });
});

afterEach(async () => {
  await m.untraced.untracedChecksIdle();
  m.untraced.setUntracedCheckDepsForTests(null);
  globalThis.fetch = realFetch;
  reset();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

type Who = { userId: string | null };
type Tool = {
  name: string;
  from: string;
  saves: 'png' | 'mp4';
  /** The address it answers with. */
  run: (who: Who) => Promise<string>;
};
const job = { signal: new AbortController().signal, progress: () => undefined } as never;
const viewOf = (image: { filename: string; subfolder?: string; type?: string }) =>
  view(image.filename, image.type ?? 'output');

const TOOLS: Tool[] = [
  {
    name: 'Relight',
    from: STILL,
    saves: 'png',
    run: async who =>
      (await import('../edit/relight-server')).relightStill({
        stillUrl: view(STILL),
        look: 'soft morning light',
        ...who,
      }),
  },
  {
    name: 'Upscale',
    from: STILL,
    saves: 'png',
    run: async who =>
      (await import('../still/upscale-server')).upscaleStill({
        stillUrl: view(STILL),
        target: '4k' as never,
        ...who,
      }),
  },
  {
    name: 'Motion brush',
    from: STILL,
    saves: 'mp4',
    run: async who =>
      (await import('../clip/motion-brush-server')).makeMotionBrushClip({
        stillUrl: view(STILL),
        strokes: [
          [
            { x: 0.2, y: 0.2 },
            { x: 0.6, y: 0.4 },
          ],
        ],
        ...who,
      }),
  },
  ...(['first', 'last'] as const).map(
    (edge): Tool => ({
      name: `a shot's ${edge} frame for a bridge`,
      from: CLIP,
      saves: 'png',
      run: async who =>
        view(
          (
            await (
              await import('../video/cut-bridge-server')
            ).uploadCutBridgeFrame({ url: view(CLIP), edge, baseUrl: COMFY, ...who })
          ).filename,
          'input'
        ),
    })
  ),
  {
    name: 'Face finish',
    from: STILL,
    saves: 'png',
    run: async who => {
      const result = await (
        await import('../face/finish-server')
      ).runFaceFinishInComfy({ imageUrl: view(STILL), faceUrl: view('face.png'), ...who });
      assert.ok(result.available, JSON.stringify(result));
      return viewOf(result.image);
    },
  },
  {
    name: 'the partner’s face finish',
    from: STILL,
    saves: 'png',
    run: async who => {
      probes = [
        [
          { x: 100, distance: 0.2 },
          { x: 500, distance: 0.95 },
        ],
        [
          { x: 100, distance: 0.95 },
          { x: 500, distance: 0.8 },
        ],
        [
          { x: 100, distance: 0.2 },
          { x: 500, distance: 0.95 },
        ],
        [
          { x: 100, distance: 0.95 },
          { x: 500, distance: 0.3 },
        ],
      ];
      const result = await (
        await import('../face/finish-server')
      ).runPartnerFaceFinishInComfy({
        imageUrl: view(STILL),
        leadFaceUrl: view('face.png'),
        partnerFaceUrl: view('partner.png'),
        noun: 'man',
        ...who,
      });
      assert.ok(result.finished, JSON.stringify(result));
      return viewOf(result.image);
    },
  },
  {
    name: 'a still cut to its picked shot',
    from: STILL,
    saves: 'png',
    run: async who => {
      const result = await (
        await import('../pose/shot-reframe-server')
      ).reframeStillInComfy({ imageUrl: view(STILL), ...who });
      assert.ok(result.available && 'image' in result, JSON.stringify(result));
      return viewOf(result.image);
    },
  },
  {
    name: 'Lip-sync',
    from: STILL,
    saves: 'mp4',
    run: async who =>
      (await import('../audio/lip-sync-server')).lipSyncStill({
        stillUrl: view(STILL),
        audio: new Uint8Array(media.wav),
        ...who,
      } as never),
  },
  {
    name: 'Dance to music',
    from: STILL,
    saves: 'mp4',
    run: async who =>
      (await import('../audio/music-dance-server')).danceToMusic({
        stillUrl: view(STILL),
        music: new Uint8Array(media.wav),
        ...who,
      } as never),
  },
  {
    name: 'Copy moves',
    from: STILL,
    saves: 'mp4',
    run: async who =>
      (
        await (
          await import('../video/motion-transfer-server')
        ).transferMotion({
          video: new Uint8Array(media.mp4),
          stillUrl: view(STILL),
          look: 'a woman in a coat',
          ...who,
        })
      ).url,
  },
  {
    name: 'Copy moves, carrying a clip on',
    from: CLIP,
    saves: 'mp4',
    run: async who =>
      (
        await (
          await import('../video/motion-transfer-server')
        ).transferMotion({
          video: new Uint8Array(media.mp4),
          stillUrl: '',
          continueClip: view(CLIP),
          look: 'a woman in a coat',
          ...who,
        })
      ).url,
  },
  {
    name: 'Add voice',
    from: CLIP,
    saves: 'mp4',
    run: async who =>
      (await import('../clip/dub-server')).dubClipWithVoice({
        clipUrl: view(CLIP),
        scene: 'a kitchen',
        ...who,
      }),
  },
  {
    name: 'Sharpen & smooth',
    from: CLIP,
    saves: 'mp4',
    run: async who =>
      (await import('../clip/finish-server')).finishClip({
        clipUrl: view(CLIP),
        job,
        ...who,
      } as never),
  },
  {
    name: 'a clip re-rendered in parts',
    from: CLIP,
    saves: 'mp4',
    run: async who =>
      (await import('../clip/realism-server')).makeClipRealistic({
        clipUrl: view(CLIP),
        strength: 'light' as never,
        ...who,
      }),
  },
  {
    name: 'Extend',
    from: CLIP,
    saves: 'mp4',
    run: async who =>
      (
        await (
          await import('../clip/extend-server')
        ).extendClip({
          clipUrl: view(CLIP),
          scene: 'a kitchen',
          targetSec: 5,
          beats: ['she looks up'],
          ...who,
        } as never)
      ).url,
  },
];

for (const [mode, who] of [
  ['sign-in off', { userId: null }],
  ['sign-in on', { userId: 'alice' }],
] as const) {
  describe(`what a tool made is held while its source is (${mode})`, NEEDS_FFMPEG, () => {
    for (const tool of TOOLS) {
      it(`${mode}: ${tool.name}`, async () => {
        process.env.PROMPT_AUTH_ENABLED = mode === 'sign-in on' ? 'true' : 'false';
        m.auth.invalidateAuthStoreCache();
        for (const filename of [STILL, CLIP])
          m.owners.recordComfyFileOwner(
            { filename, subfolder: '', type: 'output' },
            who.userId ?? '',
            'output'
          );
        saves = tool.saves;
        const made = await tool.run(who);
        // The copies a tool stages in ComfyUI's input folder are own uploads: their outputs also
        // wait for that copy's picture check (graph-job-sources-server), which passes them here.
        await m.untraced.untracedChecksIdle();
        const name = new URL(made, COMFY).searchParams.get('filename');
        assert.ok(name && comfyFiles.has(name) && name !== tool.from, made);
        const held = (state: 'pending' | 'withheld' | null) => {
          m.held.recordAdultHeldFile(
            who.userId,
            'entry-source',
            { file: { filename: tool.from, subfolder: '', type: 'output' } },
            state
          );
          m.held.resetAdultHeldRegisterCache();
          m.seal.resetAdultSealCaches();
          return m.heldServer.adultHeldIndexFor(who.userId).held({ url: made });
        };
        assert.equal(held('pending'), true);
        assert.equal(held('withheld'), true);
        assert.equal(held(null), false);
      });
    }
  });
}

describe('the pages’ own calls link to the person who asked', NEEDS_FFMPEG, () => {
  const ROUTES = [
    { name: 'face finish', body: { imageUrl: view(STILL), faceUrl: view('face.png') } },
    { name: 'shot reframe', body: { imageUrl: view(STILL) } },
  ];
  for (const mode of ['sign-in off', 'sign-in on'] as const) {
    for (const route of ROUTES) {
      it(`${mode}: ${route.name}`, async () => {
        process.env.PROMPT_AUTH_ENABLED = mode === 'sign-in on' ? 'true' : 'false';
        process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
        m.auth.invalidateAuthStoreCache();
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        let userId: string | null = null;
        if (mode === 'sign-in on') {
          const user = m.auth.upsertUser({
            id: 'bob',
            username: 'bob',
            password: 'bob-password-long-enough',
            role: 'user',
            groupIds: [],
            blockedFeatures: [],
            enabled: true,
          });
          const { createSessionToken } = await import('../auth/session');
          const { id, username, role } = user;
          headers.cookie = `prompt-studio-session=${createSessionToken({ userId: id, username, role })}`;
          userId = id;
        }
        for (const filename of [STILL, 'face.png'])
          m.owners.recordComfyFileOwner({ filename, subfolder: '', type: 'output' }, userId ?? '', 'output');
        saves = 'png';
        const { POST } =
          route.name === 'face finish'
            ? await import('../../app/api/face-finish/route')
            : await import('../../app/api/shot-reframe/route');
        const response = await POST(
          new Request('http://castcut.test/api/tool', {
            method: 'POST',
            headers,
            body: JSON.stringify(route.body),
          })
        );
        const answer = (await response.json()) as {
          image?: { filename: string; subfolder: string; type: string };
        };
        assert.ok(answer.image, JSON.stringify(answer));
        m.held.recordAdultHeldFile(
          userId,
          'entry-source',
          { file: { filename: STILL, subfolder: '', type: 'output' } },
          'pending'
        );
        m.held.resetAdultHeldRegisterCache();
        assert.equal(
          m.heldServer.adultHeldIndexFor(userId).held({ url: viewOf(answer.image) }),
          true
        );
      });
    }
  }
});

describe('a tool whose link can’t be recorded', NEEDS_FFMPEG, () => {
  for (const [mode, userId] of [
    ['sign-in off', null],
    ['sign-in on', 'alice'],
  ] as const) {
    it(`${mode}: fails instead of answering with the picture`, async () => {
      process.env.PROMPT_AUTH_ENABLED = userId ? 'true' : 'false';
      m.auth.invalidateAuthStoreCache();
      m.owners.recordComfyFileOwner(
        { filename: STILL, subfolder: '', type: 'output' },
        userId ?? '',
        'output'
      );
      const { relightStill } = await import('../edit/relight-server');
      m.db
        .getStudioDb()
        .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
        .run(userId ? `user:${userId}` : 'global', 'adult-derived-links', '{not json', 1);
      m.held.resetAdultHeldRegisterCache();
      saves = 'png';
      await assert.rejects(() => relightStill({ stillUrl: view(STILL), look: 'soft', userId }));
    });
  }
});
