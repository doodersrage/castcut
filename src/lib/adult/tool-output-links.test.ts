/**
 * A picture or clip a tool makes from another is held exactly while that one is: each tool is run
 * on a stand-in ComfyUI, then its source is held and let go. With sign-in off and on.
 */

import { cleanStillsPass } from './clean-stills-harness';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { cameraChoiceLine } from '../pose/camera-shot';
import { leavesBy, loadExits, signIn, withText, type Who } from './copies-of-held-harness';
import {
  afterEachAnswer,
  FOLLOWS,
  LOCK,
  placed,
  shaOf,
  shownContent,
  storedPicture,
  type Source,
  type Stored,
} from './turned-source-harness';

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'COMFYUI_API_URL',
  'CASTCUT_EXTEND_KEYFRAMES',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
const STILL = 'made_still.png';
const CLIP = 'made_clip.mp4';
/** Longer than one part, with a sound that starts and stops. */
const LONG = 'made_long.mp4';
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
let media: { png: Buffer; mp4: Buffer; long: Buffer; wav: Buffer };
/** The still's graph, as ComfyUI saves it in the picture. */
let graphText = '';
let mediaDir = '';
let tempDir = '';
/** Kept between tests: the app doesn't send a file it has sent before again. */
let comfyFiles: Map<string, Buffer>;
/** What the stand-in's next graphs save. */
let saves: 'png' | 'mp4' = 'png';
let jobs = 0;
/** Its list of video models is asked for, and has Phantom's (else that list can't be read). */
let forPhantom = false;
/** Castcut's own nodes are installed there. */
let pack = true;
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
  await loadExits();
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
  if (hasFfmpeg)
    ffmpeg(
      ...['-f', 'lavfi', '-i', 'testsrc=s=320x240:r=24:d=5', '-f', 'lavfi', '-i', 'sine=d=5'],
      ...['-af', "volume='if(lt(mod(t,1.6),0.7),1,0)':eval=frame", '-c:v', 'libx264'],
      ...['-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', at('long.mp4')]
    );
  graphText = JSON.stringify({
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
    png: withText(plain, 'prompt', graphText),
    mp4: hasFfmpeg ? fs.readFileSync(at('a.mp4')) : Buffer.alloc(0),
    long: hasFfmpeg ? fs.readFileSync(at('long.mp4')) : Buffer.alloc(0),
    wav: hasFfmpeg ? fs.readFileSync(at('a.wav')) : Buffer.alloc(0),
  };
});

after(() => {
  m.db.closeStudioDb();
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

const OPTIONS: Record<string, unknown> = {
  unet_name: [['qwen_image_edit_2511_fp8_e4m3fn.safetensors']],
  lora_name: [['Qwen-Image-Edit-2511-Lightning-4steps-V1.0-fp32.safetensors']],
  clip_name: [['qwen_2.5_vl_7b_fp8_scaled.safetensors']],
  vae_name: [['qwen_image_vae.safetensors']],
  model_name: [['bbox/face_yolov8m.pt', 'bbox/hand_yolov8s.pt']],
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
    return Response.json([
      'Qwen-Rapid-AIO-NSFW-v23.safetensors',
      (await import('../clip/vace')).CLIP_TRACK_MODEL,
    ]);
  if (forPhantom && /^\/models\/(diffusion_models|unet)$/.test(url.pathname))
    return Response.json([(await import('../video/phantom')).PHANTOM_FILES.unet]);
  if (url.pathname === '/models/loras') {
    const { RELIGHT_LORA } = await import('../edit/relight');
    const models = [
      (await import('../clip/motion-brush')).MOTION_BRUSH_MODELS.lora,
      (await import('../audio/lip-sync')).LIP_SYNC_MODELS.lora,
      (await import('../audio/music-dance')).MUSIC_DANCE_MODELS.lora,
      (await import('../clip/realism')).CLIP_REALISM_MODELS.lora,
      (await import('../clip/vace')).CLIP_VACE_MODELS.loraHigh,
      (await import('../clip/vace')).CLIP_VACE_MODELS.loraLow,
    ];
    return Response.json([RELIGHT_LORA, ...models]);
  }
  if (url.pathname.startsWith('/object_info/')) {
    const name = url.pathname.split('/').pop()!;
    return Response.json({ [name]: { input: { required: { ...OPTIONS, images: ['IMAGE'] } } } });
  }
  if (url.pathname.startsWith('/castcut/') && !pack) return none;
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
    // Each job's file its own: none is known by another's content.
    if (!comfyFiles.has(filename)) comfyFiles.set(filename, ownBytes(id));
    // A pose read finds nobody there: a miss.
    const pose = JSON.stringify({ canvas_width: 832, canvas_height: 1216, people: [] });
    const saved = {
      images: [{ filename, subfolder: '', type: 'output' }],
      openpose_json: [pose],
    };
    return Response.json({
      [id]: {
        status: { completed: true, status_str: 'success', messages: [] },
        outputs: Object.fromEntries(nodes.map(node => [node, FACE[node] ? { text: [FACE[node]] } : saved])),
      },
    });
  }
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  return none;
}
/** The face a graph that asks for its box is told of, by node. */
const FACE: Record<string, string> = { fx: '370', fy: '180', fw: '90', fh: '110' };
const graphs = new Map<string, string[]>();

/** What a job saves: the stand-in's picture or clip, with the job's id in it. */
function ownBytes(id: string): Buffer {
  if (saves === 'png') return withText(media.png, 'made', id);
  const box = Buffer.from(`\0\0\0\0free${id}`, 'latin1');
  box.writeUInt32BE(box.length, 0);
  return Buffer.concat([media.mp4, box]);
}

function reset() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

/** The picture check reads everything as clean, and the vision model gives no answer. */
const NO_MODEL = {
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => true,
    log: () => undefined,
  };

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-tool-links-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.CASTCUT_EXTEND_KEYFRAMES = 'off';
  // The app's own address: nothing listens there.
  process.env.PROMPT_API_URL = 'http://127.0.0.1:1';
  comfyFiles = new Map([
    [STILL, media.png],
    ['face.png', media.png],
    ['partner.png', media.png],
    [CLIP, media.mp4],
    [LONG, media.long],
  ]);
  probes = [];
  pack = true;
  graphs.clear();
  void import('../castcut/routes-server').then(each => each.forgetCastcutRoutes());
  // ComfyUI and the database are new each test: what the app wrote before is written again.
  inputs.forgetKnownComfyInputs();
  globalThis.fetch = comfy as typeof fetch;
  reset();
  m.untraced.setUntracedCheckDepsForTests(cleanStillsPass(NO_MODEL));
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

/** Where the tools read the still. */
let at = () => view(STILL);
afterEach(() => {
  at = () => view(STILL);
});

const TOOLS: Tool[] = [
  {
    name: 'Relight',
    from: STILL,
    saves: 'png',
    run: async ({ userId }) =>
      (await import('../edit/relight-server')).relightStill({
        stillUrl: at(),
        look: 'soft morning light',
        userId,
      }),
  },
  {
    name: 'Upscale',
    from: STILL,
    saves: 'png',
    run: async ({ userId }) =>
      (await import('../still/upscale-server')).upscaleStill({
        stillUrl: at(),
        target: '4k' as never,
        userId,
      }),
  },
  {
    name: 'Motion brush',
    from: STILL,
    saves: 'mp4',
    run: async ({ userId }) =>
      (await import('../clip/motion-brush-server')).makeMotionBrushClip({
        stillUrl: at(),
        strokes: [
          [
            { x: 0.2, y: 0.2 },
            { x: 0.6, y: 0.4 },
          ],
        ],
        userId,
      }),
  },
  ...(['first', 'last'] as const).map(
    (edge): Tool => ({
      name: `a shot's ${edge} frame for a bridge`,
      from: CLIP,
      saves: 'png',
      run: async ({ userId }) =>
        view(
          (
            await (
              await import('../video/cut-bridge-server')
            ).uploadCutBridgeFrame({ url: view(CLIP), edge, baseUrl: COMFY, userId })
          ).filename,
          'input'
        ),
    })
  ),
  {
    name: 'Face finish',
    from: STILL,
    saves: 'png',
    run: async ({ userId }) => {
      const result = await (
        await import('../face/finish-server')
      ).runFaceFinishInComfy({ imageUrl: at(), faceUrl: view('face.png'), userId });
      assert.ok(result.available, JSON.stringify(result));
      return viewOf(result.image);
    },
  },
  {
    name: 'the partner’s face finish',
    from: STILL,
    saves: 'png',
    run: async ({ userId }) => {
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
        imageUrl: at(),
        leadFaceUrl: view('face.png'),
        partnerFaceUrl: view('partner.png'),
        noun: 'man',
        userId,
      });
      assert.ok(result.finished, JSON.stringify(result));
      return viewOf(result.image);
    },
  },
  {
    name: 'a still cut to its picked shot',
    from: STILL,
    saves: 'png',
    run: async ({ userId }) => {
      const result = await (
        await import('../pose/shot-reframe-server')
      ).reframeStillInComfy({ imageUrl: at(), userId });
      assert.ok(result.available && 'image' in result, JSON.stringify(result));
      return viewOf(result.image);
    },
  },
  {
    name: 'Lip-sync',
    from: STILL,
    saves: 'mp4',
    run: async ({ userId }) =>
      (await import('../audio/lip-sync-server')).lipSyncStill({
        stillUrl: at(),
        audio: new Uint8Array(media.wav),
        userId,
      } as never),
  },
  {
    name: 'Dance to music',
    from: STILL,
    saves: 'mp4',
    run: async ({ userId }) =>
      (await import('../audio/music-dance-server')).danceToMusic({
        stillUrl: at(),
        music: new Uint8Array(media.wav),
        userId,
      } as never),
  },
  {
    name: 'Copy moves',
    from: STILL,
    saves: 'mp4',
    run: async ({ userId }) =>
      (
        await (
          await import('../video/motion-transfer-server')
        ).transferMotion({
          video: new Uint8Array(media.mp4),
          stillUrl: at(),
          look: 'a woman in a coat',
          userId,
        })
      ).url,
  },
  {
    name: 'Copy moves, carrying a clip on',
    from: CLIP,
    saves: 'mp4',
    run: async ({ userId }) =>
      (
        await (
          await import('../video/motion-transfer-server')
        ).transferMotion({
          video: new Uint8Array(media.mp4),
          stillUrl: '',
          continueClip: view(CLIP),
          look: 'a woman in a coat',
          userId,
        })
      ).url,
  },
  {
    name: 'Add voice',
    from: CLIP,
    saves: 'mp4',
    run: async ({ userId }) =>
      (await import('../clip/dub-server')).dubClipWithVoice({
        clipUrl: view(CLIP),
        scene: 'a kitchen',
        userId,
      }),
  },
  {
    name: 'Sharpen & smooth',
    from: CLIP,
    saves: 'mp4',
    run: async ({ userId }) =>
      (await import('../clip/finish-server')).finishClip({
        clipUrl: view(CLIP),
        job,
        userId,
      } as never),
  },
  {
    name: 'a clip re-rendered in parts',
    from: CLIP,
    saves: 'mp4',
    run: async ({ userId }) =>
      (await import('../clip/realism-server')).makeClipRealistic({
        clipUrl: view(CLIP),
        strength: 'light' as never,
        userId,
      }),
  },
  {
    name: 'Extend',
    from: CLIP,
    saves: 'mp4',
    run: async ({ userId }) =>
      (
        await (
          await import('../clip/extend-server')
        ).extendClip({
          clipUrl: view(CLIP),
          scene: 'a kitchen',
          targetSec: 5,
          beats: ['she looks up'],
          userId,
        } as never)
      ).url,
  },
];

/** Tools that put a copy in ComfyUI for a check. */
const STAGES: (Omit<Tool, 'run'> & { made: false; run: (who: Who) => Promise<unknown> })[] = [
  {
    name: 'Restyle, in two parts',
    from: LONG,
    saves: 'mp4',
    made: false,
    run: async ({ userId }) => (await import('../clip/vace-server')).restyleClip({ clipUrl: view(LONG), look: 'a pencil drawing', userId }),
  },
  {
    name: 'Remove from a clip, followed through it',
    from: CLIP,
    saves: 'mp4',
    made: false,
    run: async ({ userId }) => (await import('../clip/vace-server')).removeFromClip({ clipUrl: view(CLIP), mask: new Uint8Array(media.png), userId }),
  },
  {
    name: 'Change the background',
    from: CLIP,
    saves: 'mp4',
    made: false,
    run: async ({ userId }) => (await import('../clip/vace-server')).changeClipBackground({ clipUrl: view(CLIP), words: 'a rainy street', userId }),
  },
  {
    name: 'a clip heard for its line',
    from: CLIP,
    saves: 'png',
    made: false,
    run: async ({ userId }) => (await import('../clip/hear-server')).hearClip({ url: view(CLIP), line: 'Hello.', userId }),
  },
  {
    name: 'a clip heard for a sound',
    from: CLIP,
    saves: 'png',
    made: false,
    run: async ({ userId }) => (await import('../clip/hear-server')).hearClip({ url: view(CLIP), line: 'Mmm...', userId }),
  },
  {
    name: 'a clip heard up to a pause',
    from: LONG,
    saves: 'png',
    made: false,
    run: async ({ userId }) => (await import('../audio/speech-spans-server')).speechSpans([{ key: 'one', url: view(LONG), spoken: 'Hello there.' }], { userId }),
  },
  {
    name: 'a still looked at by a check',
    from: STILL,
    saves: 'png',
    made: false,
    run: async () => (await import('../comfyui/comfy-utility-graph-server')).stageComfyImageAsInput(COMFY, { filename: STILL, subfolder: '', type: 'output' }, 'pose-check'),
  },
  {
    name: "a film shot's frame, to find its face",
    from: CLIP,
    saves: 'png',
    made: false,
    run: async () => {
      await withoutPack();
      await (await import('../video/cut-reframe-server')).shotReframePath({
        shot: { url: view(CLIP), readFrom: null },
        bytes: new Uint8Array(media.mp4),
        kind: 'clip',
        // Kept by what was asked: another length, asked again.
        playSec: 1 + ++jobs / 100,
        output: { width: 720, height: 1280 },
      });
    },
  },
  {
    name: 'a picture cut out for a face plate',
    from: STILL,
    saves: 'png',
    made: false,
    run: async ({ userId }) => {
      const { serverFacePlateOps } = await import('../day/face-plate-ops-server');
      const ops = serverFacePlateOps({ comfyUrl: COMFY, userId });
      const blob = await ops.loadBlob([at()]);
      await withoutPack();
      await ops.locate!(blob);
      await ops.isolateOnWhite!(new File([blob], 'plate.png', { type: 'image/png' }));
    },
  },
  {
    name: "a shot cut from its scene's master",
    from: STILL,
    saves: 'png',
    made: false,
    run: async ({ userId }) => {
      const cut = await (await import('../day/scene-master-server')).cutShotFromMaster({
        masterUrl: at(), cut: { who: 'lead', shot: 'waist' }, comfyUrl: COMFY, plain: true, userId,
      });
      assert.ok(cut.available, JSON.stringify(cut));
    },
  },
  {
    name: 'Smooth motion, for a cut',
    from: CLIP,
    saves: 'mp4',
    made: false,
    run: async ({ userId }) => {
      const { smoothClipFile } = await import('../video/cut-smooth-server');
      const bytes = comfyFiles.get(CLIP)!;
      const at = (name: string) => path.join(tempDir, name);
      // Slower than the film, so that there is something to smooth.
      fs.writeFileSync(at('clip.mp4'), bytes);
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', at('clip.mp4'), '-r', '12', at('slow.mp4')]);
      const sha256 = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
      const done = await smoothClipFile({
        ffmpeg: 'ffmpeg',
        file: at('slow.mp4'),
        out: at('smooth.mp4'),
        source: async () => ({ url: view(CLIP), sha256, owner: userId, passed: true }),
      });
      assert.equal(done, true);
    },
  },
];
async function withoutPack(): Promise<void> {
  pack = false;
  (await import('../castcut/routes-server')).forgetCastcutRoutes();
}

const MODES = [
  ['sign-in off', { userId: null }],
  ['sign-in on', { userId: 'alice' }],
] as const;
function signedIn(mode: string, userId: string | null): Who {
  process.env.PROMPT_AUTH_ENABLED = mode === 'sign-in on' ? 'true' : 'false';
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  m.auth.invalidateAuthStoreCache();
  for (const filename of [STILL, CLIP, LONG, 'face.png', 'partner.png'])
    m.owners.recordComfyFileOwner({ filename, subfolder: '', type: 'output' }, userId ?? '', 'output');
  return userId ? { userId, cookie: signIn(userId) } : { userId };
}
const asOwner = async <T>(who: Who, work: () => Promise<T>) =>
  (await import('../comfyui/file-owner-server')).runAsComfyOwner(who.userId ?? '', work);
function hold(who: Who, filename: string, state: 'pending' | 'withheld' | null): void {
  m.held.recordAdultHeldFile(
    who.userId,
    'entry-source',
    { file: { filename, subfolder: '', type: 'output' } },
    state
  );
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

/** Each file a run left in ComfyUI, with the ways it leaves by. */
async function left(who: Who, had: ReadonlySet<string>): Promise<Record<string, string[]>> {
  const ways: Record<string, string[]> = {};
  for (const name of [...comfyFiles.keys()].filter(each => !had.has(each))) {
    const url = view(name, name.startsWith('Castcut-job-') ? 'output' : 'input');
    await leavesBy(who, url);
    await m.untraced.untracedChecksIdle();
    ways[name] = await leavesBy(who, url);
  }
  return ways;
}
/**
 * Files that have no picture of the source: sound, a drawn mask, the user's own driving video, and
 * the copies of a face picture, which follow that one.
 */
const NOT_OF_IT = /\.(wav|m4a)$|^fix-area-mask-(hard|soft)-[0-9a-f]{16}\.png$|^castcut-lipsync-mask-|^castcut-remove-mask-[0-9a-f]{16}\.png$|^castcut-moves-[0-9a-f]{16}\.mp4$|^(face|partner)-finish-ref-/;

for (const [mode, { userId }] of MODES) {
  describe(`what a tool puts in ComfyUI is recorded with its source (${mode})`, NEEDS_FFMPEG, () => {
    for (const tool of [...TOOLS, ...STAGES]) {
      it(`${mode}: ${tool.name}`, async () => {
        const who = signedIn(mode, userId);
        saves = tool.saves;
        const had = new Set(comfyFiles.keys());
        const made = await asOwner(who, () => tool.run(who));
        await m.untraced.untracedChecksIdle();
        if (!('made' in tool)) {
          const name = new URL(made as string, COMFY).searchParams.get('filename');
          assert.ok(name && comfyFiles.has(name) && name !== tool.from, String(made));
        }
        const free = await left(who, had);
        const names = Object.keys(free).filter(name => !NOT_OF_IT.test(name));
        assert.ok(names.length > 0, 'it left a file');
        assert.deepEqual(names.filter(name => free[name]!.length < 5), [], 'guard');
        for (const state of ['pending', 'withheld'] as const) {
          hold(who, tool.from, state);
          const ways = await left(who, had);
          assert.deepEqual(names.filter(name => ways[name]!.length > 0), [], state);
        }
        hold(who, tool.from, null);
        const again = await left(who, had);
        assert.deepEqual(names.filter(name => again[name]!.length < 5), [], 'let go: they go');
      });
    }
  });
}

for (const [mode, { userId }] of MODES) {
  describe(`what a tool makes is checked as its source must be (${mode})`, NEEDS_FFMPEG, () => {
    for (const tool of TOOLS) {
      it(`${mode}: ${tool.name}`, async () => {
        const who = signedIn(mode, userId);
        saves = tool.saves;
        const submitted = await import('../sqlite/submitted-graphs');
        const verdicts = await import('./server-verdict-server');
        const source = { filename: tool.from, subfolder: '', type: 'output' };
        /** The source's job has these words, and the full check passed the source. */
        const words = async (text: string) => {
          const graph = { '6': { class_type: 'CLIPTextEncode', inputs: { text } } };
          submitted.recordSubmittedGraph({ promptId: 'job-of-the-source', graph });
          const promptId = 'job-of-the-source';
          m.owners.recordComfyFileOwner(source, userId ?? '', 'output', { promptId });
          const sha256 = (await import('../gallery/adult-seal-server')).sha256Hex(
            comfyFiles.get(tool.from)!
          );
          const key = verdicts.gateFileKey(source)!;
          verdicts.writeGateVerdict(key, sha256, 'clear', ['age', 'bare', 'frames'], 'passed');
        };
        await words('a portrait in a garden');
        const made = await asOwner(who, () => tool.run(who));
        await m.untraced.untracedChecksIdle();
        const ways = async () => {
          await leavesBy(who, made);
          await m.untraced.untracedChecksIdle();
          return (await leavesBy(who, made)).length;
        };
        assert.ok((await ways()) >= 5, 'guard: an ordinary source, the picture read is enough');
        // Asked again about what these words ask: no answer kept, and the vision model gives none.
        m.db.getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
        m.untraced.setUntracedCheckDepsForTests(NO_MODEL);
        await words('A nude woman, explicit.');
        assert.equal(await ways(), 0);
      });
    }
  });
}

describe('a plate the page sends to have its face found', () => {
  for (const [mode, { userId }] of MODES) {
    it(`${mode}: its copy, and a take of the same content`, async () => {
      const who = signedIn(mode, userId);
      await withoutPack();
      saves = 'png';
      // Saved lying on its side: the copy has other bytes than the page sent.
      const sent = await sharp({
        create: { width: 60, height: 40, channels: 3, background: '#aa5533' },
      })
        .withMetadata({ orientation: 6 })
        .png()
        .toBuffer();
      const had = new Set(comfyFiles.keys());
      const form = new FormData();
      form.append('image', new Blob([new Uint8Array(sent)], { type: 'image/png' }), 'plate.png');
      form.append('width', '40');
      form.append('height', '60');
      const { POST } = await import('../../app/api/face-locate/route');
      const response = await asOwner(who, () =>
        POST(
          new Request('http://castcut.test/api/face-locate', {
            method: 'POST',
            headers: who.cookie ? { cookie: who.cookie } : {},
            body: form,
          })
        )
      );
      assert.equal(response.status, 200);
      await m.untraced.untracedChecksIdle();
      const [copy, ...more] = Object.keys(await left(who, had)).filter(name =>
        name.startsWith('face-locate-')
      );
      assert.ok(copy && more.length === 0);
      assert.ok((await left(who, had))[copy]!.length >= 5);
      const sha256 = (await import('node:crypto')).createHash('sha256').update(sent).digest('hex');
      const take = { file: { filename: 'the-take.png', subfolder: '', type: 'output' }, sha256 };
      m.held.recordAdultHeldFile(userId, 'the-take', take, 'withheld');
      m.held.resetAdultHeldRegisterCache();
      assert.deepEqual((await left(who, had))[copy], []);
    });
  }
});

describe('a carried-on clip and its source', NEEDS_FFMPEG, () => {
  for (const [mode, { userId }] of MODES) {
    it(mode, async () => {
      const who = signedIn(mode, userId);
      saves = 'mp4';
      const url = await asOwner(who, () =>
        TOOLS.find(tool => tool.name === 'Extend')!.run(who)
      );
      const held = () => m.heldServer.adultHeldIndexFor(userId).held({ url });
      assert.equal(held(), false);
      for (const state of ['pending', 'withheld'] as const) {
        hold(who, CLIP, state);
        assert.equal(held(), true, state);
      }
      hold(who, CLIP, null);
      assert.equal(held(), false);
    });
  }
});

describe('a result is recorded with everything its job was given', NEEDS_FFMPEG, () => {
  /** What each is given besides the still, as the bytes of a take; and the tool run with it. */
  const GIVEN: Record<string, { bytes: () => Buffer; run: (who: Who) => Promise<string> }> = {
    'Copy moves, its driving video': {
      bytes: () => media.long,
      run: async ({ userId }) =>
        (
          await (
            await import('../video/motion-transfer-server')
          ).transferMotion({
            video: new Uint8Array(media.long),
            stillUrl: view(STILL),
            look: 'a woman in a coat',
            userId,
          })
        ).url,
    },
    'Lip-sync, a clip’s sound': {
      bytes: () => media.long,
      run: async ({ userId }) =>
        (await import('../audio/lip-sync-server')).lipSyncStill({
          stillUrl: view(STILL),
          audio: new Uint8Array(media.long),
          prompt: 'a woman talking',
          userId,
        }),
    },
    'Lip-sync for two, the second clip’s sound': {
      bytes: () => media.mp4,
      run: async ({ userId }) =>
        (await import('../audio/lip-sync-server')).lipSyncStill({
          stillUrl: view(STILL),
          audio: new Uint8Array(media.wav),
          secondAudio: new Uint8Array(media.mp4),
          prompt: 'two people talking',
          userId,
        }),
    },
    'Dance to music, a clip’s sound': {
      bytes: () => media.long,
      run: async ({ userId }) =>
        (await import('../audio/music-dance-server')).danceToMusic({
          stillUrl: view(STILL),
          music: new Uint8Array(media.long),
          style: 'pop',
          userId,
        } as never),
    },
    'a still cut to its picked shot, the still’s content': {
      bytes: () => media.png,
      run: who => TOOLS.find(tool => tool.name === 'a still cut to its picked shot')!.run(who),
    },
  };
  for (const [mode, { userId }] of MODES) {
    for (const [name, given] of Object.entries(GIVEN)) {
      it(`${mode}: ${name}`, async () => {
        const who = signedIn(mode, userId);
        saves = name.startsWith('a still') ? 'png' : 'mp4';
        const url = await asOwner(who, () => given.run(who));
        const sha256 = (await import('node:crypto'))
          .createHash('sha256')
          .update(given.bytes())
          .digest('hex');
        // The same content, in a take of another name.
        const set = (state: 'withheld' | null) => {
          m.held.recordAdultHeldFile(
            userId,
            'another-take',
            { file: { filename: 'another-take', subfolder: '', type: 'output' }, sha256 },
            state
          );
          m.held.resetAdultHeldRegisterCache();
        };
        const held = () => m.heldServer.adultHeldIndexFor(userId).held({ url });
        assert.equal(held(), false);
        set('withheld');
        assert.equal(held(), true);
        set(null);
        assert.equal(held(), false);
        const from = m.held.adultFileMadeFrom(userId, url);
        assert.ok(from.includes(view(STILL)), 'the still is asked about again');
      });
    }
  }
});

describe('the copies of a face picture follow that one, not the still', NEEDS_FFMPEG, () => {
  for (const [mode, { userId }] of MODES) {
    for (const [name, face] of [
      ['Face finish', 'face.png'],
      ['the partner’s face finish', 'partner.png'],
    ] as const) {
      it(`${mode}: ${name}`, async () => {
        const who = signedIn(mode, userId);
        saves = 'png';
        const had = new Set(comfyFiles.keys());
        await asOwner(who, () => TOOLS.find(tool => tool.name === name)!.run(who));
        await m.untraced.untracedChecksIdle();
        const copies = Object.keys(await left(who, had)).filter(file =>
          file.startsWith(face === 'face.png' ? 'face-finish-ref-' : 'partner-finish-ref-')
        );
        assert.ok(copies.length > 0, 'it staged the face');
        hold(who, face, 'withheld');
        const ways = await left(who, had);
        assert.deepEqual(copies.filter(file => ways[file]!.length > 0), []);
      });
    }
  }
});

describe('a check whose copy can’t be recorded', () => {
  const CHECKS: Record<string, () => Promise<unknown>> = {
    pose: async () =>
      (await import('../pose/detect-server')).detectPoseInComfyStill({
        imageUrl: view(STILL),
        comfyUrl: COMFY,
      }),
    'face match': async () =>
      (await import('../face/match-server')).measureFaceMatchInComfy({
        referenceUrl: view('face.png'),
        imageUrl: view(STILL),
        comfyUrl: COMFY,
      }),
    'people count': async () =>
      (await import('../checks/duo-still-check-server')).countDuoStillInComfy({
        imageUrl: view(STILL),
        comfyUrl: COMFY,
      }),
  };
  /** The adult check's list of what files are made from can't be read. */
  const unreadable = (who: Who) => {
    m.db
      .getStudioDb()
      .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
      .run(who.userId ? `user:${who.userId}` : 'global', 'adult-derived-links', '{not json', 1);
    m.held.resetAdultHeldRegisterCache();
  };
  for (const [mode, { userId }] of MODES) {
    for (const [name, check] of Object.entries(CHECKS)) {
      it(`${mode}: ${name}: it fails, as one that couldn’t run`, async () => {
        const who = signedIn(mode, userId);
        await withoutPack();
        unreadable(who);
        const files = comfyFiles.size;
        const { FaceMatchNoFaceError } = await import('../face/match-server');
        await asOwner(who, () =>
          assert.rejects(check, error => !(error instanceof FaceMatchNoFaceError))
        );
        assert.equal(comfyFiles.size, files, 'no copy');
        assert.equal(graphs.size, 0, 'no graph');
      });
    }

    it(`${mode}: a run’s take: its pose is said unchecked, and it isn’t made again`, async () => {
      const who = signedIn(mode, userId);
      await withoutPack();
      unreadable(who);
      const { checkPoseOnServer, serverPoseCheckTools } =
        await import('../day/run-pose-check-server');
      const point = { x: 0.5, y: 0.5 };
      const checked = await asOwner(who, () =>
        checkPoseOnServer({
          imageUrl: view(STILL),
          sceneId: 'one',
          take: 'take',
          report: {
            prompt: 'a woman standing',
            slot: { id: 'one', label: 'One', location: 'kitchen', sceneHints: 'standing' },
            toolSettings: { redoPoseMisses: true, poseMissRedo: true },
            leadNoun: 'woman',
            poseExpectation: {
              keypoints: [Array.from({ length: 18 }, () => point)],
              aspect: 2 / 3,
              style: 'openpose',
              poseKey: 'stand:1',
            },
          } as never,
          shared: {},
          ledger: {},
          tools: serverPoseCheckTools({ io: {} as never, comfyUrl: COMFY }),
        })
      );
      assert.equal(checked.redo, null);
      assert.deepEqual(Object.keys(checked.checks), ['unchecked']);
      assert.equal(checked.checks.unchecked?.[0]?.check, 'pose');
    });
  }
});

describe('a picture staged for a check', () => {
  const stage = async (filename: string, type = 'output') =>
    (await import('../comfyui/comfy-utility-graph-server')).stageComfyImageAsInput(
      COMFY,
      { filename, subfolder: '', type },
      'pose-check'
    );

  it('one saved turned: its copy is the picture as it is shown, so a box read on it fits', async () => {
    // Red, its top left corner blue, saved lying on its side with a note to turn it.
    const turned = await sharp({
      create: { width: 60, height: 40, channels: 3, background: '#ff0000' },
    })
      .composite([
        {
          input: { create: { width: 20, height: 20, channels: 3, background: '#0000ff' } },
          left: 0,
          top: 20,
        },
      ])
      .withMetadata({ orientation: 6 })
      .png()
      .toBuffer();
    comfyFiles.set('turned.png', turned);
    const copy = comfyFiles.get(await stage('turned.png'))!;
    const meta = await sharp(copy).metadata();
    assert.deepEqual([meta.width, meta.height, meta.orientation ?? 1], [40, 60, 1]);
    const pixels = (bytes: Buffer, turn: boolean) =>
      (turn ? sharp(bytes).rotate() : sharp(bytes)).removeAlpha().raw().toBuffer();
    assert.ok((await pixels(copy, false)).equals(await pixels(turned, true)));
    const corner = await pixels(copy, false);
    assert.deepEqual([...corner.subarray(0, 3)], [0, 0, 255]);
  });

  it('one already in the input folder is used as it is', async () => {
    const sent = comfyFiles.size;
    assert.equal(await stage('kept.png', 'input'), 'kept.png');
    assert.equal(comfyFiles.size, sent);
  });
});

describe('a shot cut from its master whose link can’t be written', NEEDS_FFMPEG, () => {
  for (const [mode, { userId }] of MODES) {
    it(`${mode}: said, and the picture stays with its master`, async () => {
      const who = signedIn(mode, userId);
      saves = 'png';
      const had = new Set(comfyFiles.keys());
      const db = m.db.getStudioDb() as unknown as { exec: (sql: string) => unknown };
      const real = db.exec.bind(db);
      let failed = 0;
      db.exec = sql => {
        if (sql.startsWith('BEGIN') && /recordAdultHeldDerivedSafe/.test(new Error().stack ?? '')) {
          failed += 1;
          throw new Error('database is locked');
        }
        return real(sql);
      };
      const { POST } = await import('../../app/api/scene-master/route');
      const response = await asOwner(who, () =>
        POST(
          new Request('http://castcut.test/api/scene-master', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
            body: JSON.stringify({ masterUrl: view(STILL), who: 'lead', shot: 'waist', plain: true }),
          })
        )
      );
      db.exec = real;
      const answer = (await response.json()) as { available: boolean; adultHeld?: string };
      assert.equal(answer.available, true, JSON.stringify(answer));
      assert.ok(failed > 0, 'its link failed');
      assert.equal(answer.adultHeld, 'pending');
      await m.untraced.untracedChecksIdle();
      hold(who, STILL, 'withheld');
      const ways = await left(who, had);
      assert.ok(Object.keys(ways).length > 0);
      assert.deepEqual(Object.values(ways).flat(), []);
    });
  }
});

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

describe('a take’s Gallery row and the face finish', () => {
  for (const [mode, { userId }] of MODES) {
    it(`${mode}: the finish makes a new file, and the row keeps its own`, async () => {
      const who = signedIn(mode, userId);
      saves = 'png';
      const gallery = await import('../sqlite/gallery');
      const images = [{ filename: STILL, subfolder: '', type: 'output' }];
      const row = {
        id: 'the-take',
        promptId: 'job-of-the-take',
        prompt: 'a portrait',
        status: 'completed',
        queuedAt: 1,
        completedAt: 2,
        comfyUrl: COMFY,
        images,
      };
      gallery.upsertGalleryEntries(userId ?? '', [row] as never);
      const finish = TOOLS.find(tool => tool.name === 'Face finish')!;
      const made = String(await asOwner(who, () => finish.run(who)));
      await m.untraced.untracedChecksIdle();
      assert.equal(made.includes(STILL), false, 'a new file');
      const now = gallery.readGalleryEntries(userId ?? '');
      assert.equal(now.length, 1);
      assert.deepEqual(
        now[0]!.images!.map(({ filename, subfolder, type }) => ({ filename, subfolder, type })),
        images
      );
    });
  }
});

describe('what is made from a picture stored on its side, after that picture is gone', NEEDS_FFMPEG, () => {
  const settle = () => m.untraced.untracedChecksIdle();
  afterEach(async () => {
    (await import('../server/url-safety-server')).setPinnedTransportForTests(null);
  });
  /** The page's Cast and plates copies, made by the server (picture-io-server.ts). */
  const copied: Tool = {
    name: 'a copy in the input folder',
    from: STILL,
    saves: 'png',
    run: async ({ userId, cookie }) => {
      const { serverPictureIo } = await import('../media/picture-io-server');
      const { copyToInputs } = await import('../media/picture-io');
      const { GET } = await import('../../app/api/gallery/media/identity/route');
      // The app's own address for the face picture, asked as its account.
      const fetchImpl: typeof fetch = async (url, init) =>
        new URL(String(url)).pathname === LOCK
          ? GET(new Request(String(url), { headers: cookie ? { cookie } : {} }))
          : fetch(url, init);
      const io = serverPictureIo({
        ...{ comfyUrl: COMFY, userId, fetchImpl },
        appOrigin: 'http://castcut.test',
      });
      const copy = await copyToInputs(io, at(), 'a.png');
      return view(copy!.filename, 'input');
    },
  };
  const post = async (
    { cookie }: Who,
    POST: (request: Request) => Promise<Response>,
    body: FormData | object
  ) => {
    const form = body instanceof FormData;
    const answer = await POST(
      new Request('http://castcut.test/api/a-tool', {
        method: 'POST',
        body: form ? body : JSON.stringify(body),
        headers: {
          ...(form ? {} : { 'content-type': 'application/json' }),
          ...(cookie ? { cookie } : {}),
        },
      })
    );
    const said = (await answer.json()) as Record<string, unknown>;
    assert.equal(answer.status, 200, JSON.stringify(said));
    return said;
  };
  const drawing = () => new File([new Uint8Array(media.png)], 'day-crop-a.png', { type: 'image/png' });
  /** A small painted area, as the page sends it. */
  const painted = async () => {
    const flat = (size: number, background: string) =>
      sharp({ create: { width: size, height: size, channels: 3, background } }).png();
    const input = await flat(40, '#ffffff').toBuffer();
    const mask = await flat(256, '#000000').composite([{ input, left: 100, top: 100 }]).toBuffer();
    return `data:image/png;base64,${mask.toString('base64')}`;
  };
  const fixArea = async (who: Who, input: { imageUrl: string; mode?: 'face'; faceUrl?: string }) => {
    const fix = await import('../edit/fix-area-server');
    const queued = await fix.queueFixAreaInComfy({
      ...{ ...input, mask: await painted(), candidates: 1, seeds: [7], comfyUrl: COMFY },
      fileReader: who.userId ? { userId: who.userId } : 'local',
    } as never);
    assert.ok(queued.available, JSON.stringify(queued));
    const { promptId } = queued.jobs[0]!;
    const status = await fix.readFixAreaJob({ promptId, comfyUrl: COMFY });
    assert.equal(status.status, 'done', JSON.stringify(status));
    return viewOf((status as { image: { filename: string; type: string } }).image);
  };
  /** A take's graph that can be rendered again (Fix an area reads it from the picture). */
  const words = (prompt: string) => ({
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: { prompt, clip: ['1', 1], image1: ['900', 0] },
  });
  const SAMPLED = JSON.stringify({
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: 'Qwen-Rapid-AIO-SFW-v23.safetensors' },
    },
    '4': words('Edit Image 1: a woman at a table.'),
    '5': words('moire'),
    '7': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.1 } },
    '8': {
      class_type: 'KSampler',
      inputs: {
        ...{ seed: 1, steps: 8, cfg: 1, sampler_name: 'euler_ancestral', scheduler: 'simple' },
        ...{ denoise: 1, model: ['7', 0], positive: ['4', 0], negative: ['5', 0] },
        latent_image: ['905', 0],
      },
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['1', 2] } },
    '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'Castcut' } },
    '900': { class_type: 'LoadImage', inputs: { image: 'day-face.png' } },
    '905': {
      class_type: 'EmptySD3LatentImage',
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
  });
  /** What a tool needs to find in the picture it is given. */
  const graphIn = (name: string) =>
    name.startsWith('Fix ') ? SAMPLED : /^a (still|shot)/.test(name) ? graphText : undefined;
  let plainPng: Buffer;
  before(async () => {
    plainPng = await storedPicture('upright', graphText);
  });
  beforeEach(() => {
    comfyFiles.set('day-face.png', plainPng);
  });
  const MORE: Tool[] = [
    {
      name: 'Fix an area',
      from: STILL,
      saves: 'png',
      run: who => fixArea(who, { imageUrl: at() }),
    },
    {
      name: 'Fix the face, its face picture',
      from: STILL,
      saves: 'png',
      run: who => fixArea(who, { imageUrl: view('partner.png'), mode: 'face', faceUrl: at() }),
    },
    {
      name: 'Sketch',
      from: STILL,
      saves: 'png',
      run: async who => {
        const { POST } = await import('../../app/api/still/sketch/route');
        const form = new FormData();
        form.append('image', drawing());
        form.append('words', 'a hat');
        form.append('overStill', 'true');
        form.append('stillUrl', at());
        return (await post(who, POST, form)).url as string;
      },
    },
    {
      name: 'Phantom',
      from: STILL,
      saves: 'mp4',
      run: async ({ userId }) => {
        const phantom = await import('../video/phantom-server');
        forPhantom = true;
        const id = await phantom
          .queuePhantomShot({
            ...{ words: 'she walks in', references: [at()], shape: 'wide', comfyUrl: COMFY },
            ...{ requestOrigin: 'http://castcut.test', userId },
          })
          .finally(() => (forPhantom = false));
        const status = await phantom.phantomShotStatus(id, COMFY);
        assert.equal(status.status, 'ready', JSON.stringify(status));
        return (status as { url: string }).url;
      },
    },
    {
      name: 'a copy the page made, naming it',
      from: STILL,
      saves: 'png',
      run: async who => {
        const { POST } = await import('../../app/api/comfyui/upload/route');
        const form = new FormData();
        form.append('image', drawing());
        form.append('comfyUrl', COMFY);
        form.append('sourceUrl', at());
        return view((await post(who, POST, form)).name as string, 'input');
      },
    },
    {
      name: 'a shot the page asks cut from its master',
      from: STILL,
      saves: 'png',
      run: async who => {
        const { POST } = await import('../../app/api/scene-master/route');
        const body = { masterUrl: at(), who: 'lead', shot: 'waist', comfyUrl: COMFY, plain: true };
        const said = await post(who, POST, body);
        assert.ok(said.image, JSON.stringify(said));
        return viewOf(said.image as { filename: string });
      },
    },
  ];
  const tool = (name: string) => [...TOOLS, copied, ...MORE].find(each => each.name === name)!;
  const FACE_PICTURE: Source[] = ['the face picture, removed', 'the face picture, replaced'];
  const KEPT: Source[] = ['a still, deleted', 'a still read from its kept copy, deleted'];
  const ROWS: [string, Source[], Stored[]][] = [
    ['Relight', [...KEPT, ...FACE_PICTURE], ['on its side', 'on its side, a PNG', 'upside down']],
    ['Upscale', [...KEPT, ...FACE_PICTURE], ['on its side']],
    ['Lip-sync', [...KEPT, ...FACE_PICTURE], ['on its side']],
    ['a copy in the input folder', [...KEPT, ...FACE_PICTURE], ['on its side']],
    // These read ComfyUI's own files only.
    ['Face finish', ['a still, deleted'], ['on its side']],
    ['a still cut to its picked shot', ['a still, deleted'], ['on its side']],
    ['Fix an area', ['a still, deleted'], ['on its side']],
    ['Fix the face, its face picture', ['a still, deleted'], ['on its side']],
    ['Sketch', [...KEPT, ...FACE_PICTURE], ['on its side']],
    ['Phantom', [...KEPT, ...FACE_PICTURE], ['on its side']],
    ['a copy the page made, naming it', [...KEPT, ...FACE_PICTURE], ['on its side']],
    ['a shot the page asks cut from its master', KEPT, ['on its side']],
  ];
  for (const [mode, { userId }] of MODES)
    for (const [name, sources, turned] of ROWS)
      for (const source of sources)
        for (const how of ['upright', ...turned] as Stored[])
          it(`${mode}: ${name}, from ${source}, ${how}`, async () => {
            const who = signedIn(mode, userId);
            saves = tool(name).saves;
            const graph = graphIn(name);
            if (graph === SAMPLED) comfyFiles.set('partner.png', await storedPicture('upright', graph));
            const stored = await storedPicture(how, graph);
            assert.equal((await shownContent(stored)) === shaOf(stored), how === 'upright');
            const from = { who, name: STILL, stored, files: comfyFiles, source };
            const { url, goes } = await placed(from);
            at = () => url;
            const made = await asOwner(who, () => tool(name).run(who));
            await goes();
            assert.deepEqual(await afterEachAnswer(from, made, settle), FOLLOWS);
          });

  /** The contents on record of all a file was made from, step by step. */
  const contentsAbove = (owner: string | null, url: string, seen = new Set<string>()): Set<string> => {
    const found = new Set<string>();
    if (seen.has(url)) return found;
    seen.add(url);
    for (const link of m.held.adultFileSources(owner, url)) {
      for (const hash of link.hashes) found.add(hash);
      const next = [...link.addresses, ...link.files.flatMap(({ address }) => address ?? [])];
      for (const each of next) for (const hash of contentsAbove(owner, each, seen)) found.add(hash);
    }
    return found;
  };

  // Every other tool: what is recorded for each file it puts in ComfyUI or answers with.
  /** These send the picture as it is stored. */
  const AS_STORED = /^Fix |finish|cut to its picked shot|looked at by a check/;
  for (const [mode, { userId }] of MODES)
    for (const each of [...TOOLS, ...STAGES, copied, ...MORE].filter(({ from }) => from === STILL))
      it(`${mode}: ${each.name}: recorded with the content as stored, and as read`, async () => {
        const who = signedIn(mode, userId);
        saves = each.saves;
        const sampled = graphIn(each.name) === SAMPLED;
        const stored = await storedPicture('on its side', sampled ? SAMPLED : graphText);
        comfyFiles.set(STILL, stored);
        if (sampled) comfyFiles.set('partner.png', await storedPicture('upright', SAMPLED));
        const had = new Set(comfyFiles.keys());
        await asOwner(who, () => each.run(who));
        await settle();
        const files = [...comfyFiles.keys()].filter(file => !had.has(file) && !NOT_OF_IT.test(file));
        assert.ok(files.length > 0, 'it left a file');
        const read = await shownContent(stored);
        const lacks = files.flatMap(file => {
          const type = file.startsWith('Castcut-job-') ? 'output' : 'input';
          const known = contentsAbove(userId, view(file, type));
          const has = (sha256: string) => known.has(sha256);
          return [
            ...(has(shaOf(stored)) ? [] : [`${file}: as stored`]),
            ...(has(read) || AS_STORED.test(each.name) ? [] : [`${file}: as read`]),
          ];
        });
        assert.deepEqual(lacks, []);
      });
});
