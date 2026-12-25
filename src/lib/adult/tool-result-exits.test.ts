/**
 * What a tool made from another picture (Fix an area, Sketch, a Phantom shot, a face-plate crop)
 * stays in the app while that picture is held or waits for its check: each tool is run on a
 * stand-in ComfyUI, its source is then held (withheld, then waiting), and the result is put to
 * every way out — the page's ask (/api/adult-check/held, which page-built ZIPs, Story and Cut
 * packages use), a film or Cut render, the server ZIP, the media backup and a cloud send. With
 * sign-in off and on.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/',
    useSearchParams: () => new URLSearchParams(),
  },
});

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
  'DIFFUSERS_API_URL',
  'PROMPT_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
const STILL = 'tool_still.png';
const FACE = 'tool_face.png';
export const view = (filename: string, type = 'output') =>
  `/api/comfyui/view?${new URLSearchParams({ filename, subfolder: '', type })}`;
const fileOf = (url: string) => {
  const params = new URL(url, COMFY).searchParams;
  return {
    filename: params.get('filename') ?? '',
    subfolder: params.get('subfolder') ?? '',
    type: params.get('type') || 'output',
  };
};

/** A Rapid AIO Day still graph, as ComfyUI embeds it (fix-area.test.ts). */
const STILL_GRAPH = {
  '1': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'Qwen-Rapid-AIO-SFW-v23.safetensors' },
  },
  '4': {
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: { prompt: 'Edit Image 1: a woman at a table.', clip: ['1', 1], image1: ['900', 0] },
  },
  '5': {
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: { prompt: 'moire', clip: ['1', 1], image1: ['900', 0] },
  },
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
    inputs: { width: 256, height: 256, batch_size: 1 },
  },
};

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  access: typeof import('../comfyui/file-access-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  held: typeof import('../sqlite/adult-held');
  heldServer: typeof import('../gallery/adult-held-server');
  seal: typeof import('../gallery/adult-seal-server');
  egress: typeof import('./untraced-egress-server');
  untraced: typeof import('./untraced-file-check-server');
  backup: typeof import('../storage/media-backup-server');
  shots: typeof import('../video/shot-fetch');
  ownerCtx: typeof import('../comfyui/file-owner-server');
  heldRoute: typeof import('../../app/api/adult-check/held/route');
  media: typeof import('../gallery/media-store');
  persist: typeof import('../../app/api/gallery/media/persist/route');
};
let m: Mods;
let inputs: typeof import('../comfyui/comfy-input-upload-server');
let png: Buffer;
let tempDir = '';
/** The stand-in ComfyUI's files, by name. */
let comfyFiles: Map<string, Buffer>;
/** How the picture check answers (null: not yet), and the reads waiting for it. */
let checkAnswer: ((bytes: Uint8Array) => boolean) | null = null;
let waitingReads: Array<() => void> = [];
const graphs = new Map<
  string,
  { prefix: string; nodes: string[]; temp?: boolean; n: number; key?: string }
>();
let jobs = 0;
/** The id the stand-in ComfyUI gives the next job (null: the `prompt_id` sent, else `job-<n>`). */
let nextPromptId: string | null = null;
/** Each job's id: were its sources already recorded when its graph reached ComfyUI? */
const sourcesAtSend = new Map<string, boolean>();
/** The adult check answers (a flagged file is withheld rather than left pending). */
let gateAnswers = false;
/** Each upload's name: was a content hash still noted for it when its bytes reached ComfyUI? */
const notedAtUpload = new Map<string, boolean>();
/** GET /view requests, by file name. */
const viewReads = new Map<string, number>();
/** The stand-in Diffusers engine (on the same address): its jobs, by id. */
const diffusersJobs = new Set<string>();

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    access: await import('../comfyui/file-access-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    held: await import('../sqlite/adult-held'),
    heldServer: await import('../gallery/adult-held-server'),
    seal: await import('../gallery/adult-seal-server'),
    egress: await import('./untraced-egress-server'),
    untraced: await import('./untraced-file-check-server'),
    backup: await import('../storage/media-backup-server'),
    shots: await import('../video/shot-fetch'),
    ownerCtx: await import('../comfyui/file-owner-server'),
    heldRoute: await import('../../app/api/adult-check/held/route'),
    media: await import('../gallery/media-store'),
    persist: await import('../../app/api/gallery/media/persist/route'),
  };
  inputs = await import('../comfyui/comfy-input-upload-server');
  const plain = await sharp({
    create: { width: 256, height: 256, channels: 3, background: '#887766' },
  })
    .png()
    .toBuffer();
  png = withText(plain, 'prompt', JSON.stringify(STILL_GRAPH));
});

/** A PNG with one text chunk after its header, as ComfyUI saves its graph. */
function withText(bytes: Buffer, key: string, text: string): Buffer {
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
  return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)]);
}

after(() => m.db.closeStudioDb());

/** Each result's bytes differ (a new content hash, as a real render's). */
let made = 0;
async function comfy(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input.toString());
  const none = new Response('nope', { status: 404 });
  if (url.host !== '127.0.0.1:8188') return none;
  const method = init?.method ?? 'GET';
  if (url.pathname === '/view') {
    const asked = url.searchParams.get('filename') ?? '';
    if (method === 'GET') viewReads.set(asked, (viewReads.get(asked) ?? 0) + 1);
    const bytes = comfyFiles.get(asked);
    if (!bytes) return none;
    const type = url.searchParams.get('filename')?.endsWith('.mp4') ? 'video/mp4' : 'image/png';
    return method === 'HEAD'
      ? new Response(null, { headers: { 'content-length': String(bytes.length) } })
      : new Response(new Uint8Array(bytes), { headers: { 'content-type': type } });
  }
  if (url.pathname === '/upload/mask') {
    // ComfyUI saves the original's pixels with the mask as alpha, under the name sent.
    const form = init?.body as FormData;
    const file = form.get('image') as File;
    const original = JSON.parse(String(form.get('original_ref') ?? '{}')) as { filename?: string };
    const from = comfyFiles.get(original.filename ?? '');
    if (!from) return none;
    comfyFiles.set(file.name, withText(from, 'masked', file.name));
    return Response.json({ name: file.name, subfolder: '', type: 'input' });
  }
  if (url.pathname === '/upload/image') {
    const file = (init?.body as FormData).get('image') as File;
    {
      const { kvKeyExists } = await import('../sqlite/kv');
      const { adultFileKey } = await import('../gallery/adult-check');
      const key = adultFileKey({ filename: file.name, subfolder: '', type: 'input' });
      notedAtUpload.set(file.name, kvKeyExists('global', `comfy-input-sha:${key}`));
    }
    comfyFiles.set(file.name, Buffer.from(await file.arrayBuffer()));
    return Response.json({ name: file.name, subfolder: '', type: 'input' });
  }
  if (url.pathname === '/models/checkpoints')
    return Response.json(['Qwen-Rapid-AIO-NSFW-v23.safetensors']);
  if (url.pathname.startsWith('/models/')) return Response.json(PHANTOM_MODELS);
  if (url.pathname.startsWith('/object_info')) {
    const name = url.pathname.split('/').pop()!;
    return Response.json({ [name]: { input: { required: {} } } });
  }
  if (url.pathname === '/prompt') {
    jobs += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as { prompt_id?: unknown };
    // ComfyUI runs the job under the `prompt_id` sent, when one is.
    const sent = typeof body.prompt_id === 'string' ? body.prompt_id : null;
    const id = nextPromptId ?? sent ?? `job-${jobs}`;
    nextPromptId = null;
    if (sent) {
      const { kvKeyExists } = await import('../sqlite/kv');
      sourcesAtSend.set(id, kvKeyExists('global', `adult-job-sources:${sent}`));
    }
    const prompt = JSON.parse(String(init?.body ?? '{}')).prompt as Record<
      string,
      { class_type?: string; inputs?: { filename_prefix?: string } }
    >;
    const saver = Object.values(prompt).find(node =>
      /^(Save(Image|Video)|VHS_VideoCombine)$/.test(node.class_type ?? '')
    );
    // A graph that only previews: ComfyUI writes its picture to temp.
    const preview = !saver && Object.values(prompt).some(node => node.class_type === 'PreviewImage');
    const prefix = saver?.inputs?.filename_prefix ?? (preview ? 'castcut-gen-preview' : 'Castcut');
    // VideoHelperSuite reports its file under `gifs`, not `images`.
    const key = saver?.class_type === 'VHS_VideoCombine' ? 'gifs' : 'images';
    graphs.set(id, { prefix, nodes: Object.keys(prompt), temp: preview, n: jobs, key });
    return Response.json({ prompt_id: id, number: jobs });
  }
  // The stand-in Diffusers engine: it takes any graph, and its picture is `<job>.png`.
  if (url.pathname === '/v1/workflow/classify') return Response.json({ supported: true, family: 'qwen' });
  if (url.pathname === '/v1/workflow' && method === 'POST') {
    jobs += 1;
    const id = `${String(jobs).padStart(8, '0')}-1111-4222-8333-444444444444`;
    diffusersJobs.add(id);
    comfyFiles.set(`${id}.png`, withText(png, 'made', `diffusers-${jobs}`));
    return Response.json({ prompt_id: id });
  }
  if (url.pathname === '/v1/view') {
    const bytes = comfyFiles.get(url.searchParams.get('filename') ?? '');
    return bytes
      ? new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } })
      : none;
  }
  if (url.pathname === '/free') return Response.json({});
  if (url.pathname.startsWith('/history/')) {
    const id = decodeURIComponent(url.pathname.split('/').pop()!);
    const job = graphs.get(id);
    if (!job) return Response.json({});
    const video = /phantom/.test(job.prefix);
    const filename = `${job.prefix}_${String(job.n).padStart(5, '0')}_.${video ? 'mp4' : 'png'}`;
    made += 1;
    if (!comfyFiles.has(filename)) comfyFiles.set(filename, withText(png, 'made', String(made)));
    const saved = {
      [job.key ?? 'images']: [{ filename, subfolder: '', type: job.temp ? 'temp' : 'output' }],
    };
    return Response.json({
      [id]: {
        status: { completed: true, status_str: 'success', messages: [] },
        outputs: Object.fromEntries(job.nodes.map(node => [node, saved])),
      },
    });
  }
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  return none;
}
/** What Phantom needs installed (phantom.ts phantomReadiness). */
const PHANTOM_MODELS: string[] = ['Wan2_1-T2V-14B-Phantom_fp8_e4m3fn_scaled_KJ.safetensors'];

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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-tool-exits-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  comfyFiles = new Map([
    [STILL, png],
    [FACE, withText(png, 'face', '1')],
    ['day-face.png', png],
  ]);
  graphs.clear();
  diffusersJobs.clear();
  nextPromptId = null;
  sourcesAtSend.clear();
  viewReads.clear();
  notedAtUpload.clear();
  gateAnswers = false;
  globalThis.fetch = comfy as typeof fetch;
  reset();
  // ComfyUI's files are new each test: names it had before are asked again.
  inputs.forgetKnownComfyInputs();
  // The picture check doesn't answer until a test says how (pictureCheckReads): a file it is
  // asked about stays waiting.
  checkAnswer = null;
  waitingReads = [];
  m.untraced.setUntracedCheckDepsForTests({
    classify: bytes =>
      new Promise(resolve => {
        const answer = () =>
          resolve(
            (checkAnswer!(bytes)
              ? { flag: 'adult', score: 0.99 }
              : { flag: 'clean', score: 0.01 }) as never
          );
        if (checkAnswer) answer();
        else waitingReads.push(answer);
      }),
    // Unanswered (a flagged file stays pending), unless a test lets the adult check answer: then it
    // gives a reply that doesn't pass (withheld).
    ask: async () =>
      (gateAnswers
        ? // A plain "no" (an empty reply is "couldn't check": pending, adult-appearance-gate.ts).
          { available: true, reply: { answer: 'no', confidence: 90, people: 1, youngestAge: 15 } }
        : { reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => undefined,
  });
});

afterEach(async () => {
  // Reads still waiting are answered, so none is left running into the next test.
  checkAnswer ??= () => false;
  for (const answer of waitingReads.splice(0)) answer();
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

export type Who = { userId: string | null; cookie?: string };

function signIn(id: string): string {
  m.auth.upsertUser({
    id,
    username: id,
    password: `${id}-password-long-enough`,
    role: 'user',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  return `prompt-studio-session=${m.session.createSessionToken({ userId: id, username: id, role: 'user' })}`;
}

/** Sign-in mode for one test: its user (and session), with the sources theirs. */
function as(mode: 'sign-in off' | 'sign-in on'): Who {
  process.env.PROMPT_AUTH_ENABLED = mode === 'sign-in on' ? 'true' : 'false';
  m.auth.invalidateAuthStoreCache();
  const who: Who = mode === 'sign-in on' ? { userId: 'alice', cookie: signIn('alice') } : { userId: null };
  for (const filename of [STILL, FACE, 'day-face.png'])
    m.owners.recordComfyFileOwner(
      { filename, subfolder: '', type: filename === 'day-face.png' ? 'input' : 'output' },
      who.userId ?? '',
      'output'
    );
  return who;
}

const reader = (who: Who) =>
  who.userId ? ({ kind: 'user', id: who.userId } as const) : ({ kind: 'local' } as const);

/** Run a tool as its user's work (what it queues and uploads is recorded as theirs). */
function runAs<T>(who: Who, fn: () => Promise<T>): Promise<T> {
  return m.ownerCtx.runAsComfyOwner(who.userId ?? '', fn);
}

/** The source held ('withheld' / 'pending') or let go (null), in its owner's list. */
function holdSource(who: Who, file: string, state: 'pending' | 'withheld' | null) {
  m.held.recordAdultHeldFile(
    who.userId,
    'entry-source',
    { file: { filename: file, subfolder: '', type: 'output' } },
    state
  );
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

/** Which ways out refuse this result now (true: it stays). */
export async function exits(
  url: string,
  who: Who,
  /** A ComfyUI file (its backup is of the file); a kept copy is backed up by its folder. */
  comfyFile = true
): Promise<Record<string, boolean>> {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who.cookie) headers.cookie = who.cookie;
  // The page's ask, before a page-built ZIP, Story or Cut package, LoRA dataset.
  const asked = await m.heldRoute.POST(
    new Request('http://castcut.test/api/adult-check/held', {
      method: 'POST',
      headers,
      body: JSON.stringify({ urls: [url] }),
    })
  );
  const answer = (await asked.json()) as { held?: { url: string }[] };
  const page = asked.status !== 200 || (answer.held ?? []).some(item => item.url === url);
  // A film or Cut render (api/film/*, api/cut/renders): the untraced ask, then the held list.
  const shots = [{ url }];
  const film =
    (await m.egress.refuseUntracedWaitingShots(shots, { userId: who.userId }, 'film')) ??
    m.heldServer.refuseAdultHeldShots(m.heldServer.adultHeldIndexFor(who.userId), shots, 'film');
  // The server ZIP: read to leave as it is built, checked again when it is downloaded.
  // Read from the store or ComfyUI only: any other failure (an HTTP fallback the network guard
  // stops) fails the test rather than counting as a refusal.
  let zipRead = false;
  try {
    await m.shots.fetchFilmShotBytes({ url, userId: who.userId, leaving: true });
  } catch (error) {
    if ((error as Error)?.name !== 'ComfyFileRefused') throw error;
    zipRead = true;
  }
  const zip =
    zipRead ||
    (await m.heldServer.refuseHeldZipDownload(who.userId, {
      entries: [{ entryId: 'zip-take', urls: [url] }],
    })) !== null;
  // The media backup's ComfyUI files.
  const left = await m.backup.mediaBackupLeavesOut({
    owner: m.backup.mediaBackupOwner(who.userId),
    comfyUrl: COMFY,
    comfyFiles: comfyFile ? [fileOf(url) as never] : [],
    heldIndex: m.heldServer.adultHeldIndexFor(who.userId),
    reader: reader(who),
    fetchImpl: comfy as never,
  });
  // A cloud engine upload naming it.
  const cloud = await m.heldServer.refuseAdultHeldCloudUpload(
    new Request('http://castcut.test/api/fal/upload', { method: 'POST', headers }),
    { sourceUrl: url },
    { userId: who.userId }
  );
  return {
    page,
    film: film !== null,
    zip,
    backup: left.held + left.waiting > 0,
    cloud: cloud !== null,
  };
}

const ALL_STAY = { page: true, film: true, zip: true, backup: true, cloud: true };
const ALL_GO = { page: false, film: false, zip: false, backup: false, cloud: false };

/** The result stays while its source is withheld or waits, and may go once it is let go. */
async function followsSource(
  made: string,
  who: Who,
  source: string,
  options: { selfChecked?: boolean } = {}
) {
  holdSource(who, source, 'withheld');
  assert.deepEqual(await exits(made, who), ALL_STAY, 'source withheld');
  holdSource(who, source, 'pending');
  assert.deepEqual(await exits(made, who), ALL_STAY, 'source waiting');
  holdSource(who, source, null);
  // Its bytes came from the page (selfChecked), or it is an app-queued job's output (P3 item 5):
  // it waits once for its own picture check, the source let go or not.
  void options.selfChecked;
  if (!checkAnswer) {
    assert.deepEqual(await exits(made, who), ALL_STAY, 'source let go, own check not yet');
  } else {
    await exits(made, who);
  }
  await pictureCheckReads(() => false);
  assert.deepEqual(await exits(made, who), ALL_GO, 'source let go');
}

/**
 * The picture check answers from now on, the reads waiting so far too: `flagged` bytes are
 * withheld, the rest pass.
 */
async function pictureCheckReads(flagged: (bytes: Uint8Array) => boolean) {
  checkAnswer = flagged;
  const reads = waitingReads;
  waitingReads = [];
  for (const answer of reads) answer();
  await m.untraced.untracedChecksIdle();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

/** Bytes carrying this text (withText): the picture check flags them. */
const carries = (text: string) => (bytes: Uint8Array) => Buffer.from(bytes).includes(text);

/** The ways out the page's word could otherwise open: server ZIP, backup, cloud send. */
async function staysAtZipBackupCloud(made: string, who: Who, why: string) {
  const first = await exits(made, who);
  if (checkAnswer) await m.untraced.untracedChecksIdle();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  const after = await exits(made, who);
  for (const result of [first, after]) {
    assert.equal(result.zip, true, `${why}: zip`);
    assert.equal(result.backup, true, `${why}: backup`);
    assert.equal(result.cloud, true, `${why}: cloud`);
  }
}

/** A small painted area, as the page sends it. */
async function maskDataUrl(): Promise<string> {
  const bytes = await sharp({
    create: { width: 256, height: 256, channels: 3, background: '#000000' },
  })
    .composite([
      {
        input: await sharp({
          create: { width: 40, height: 40, channels: 3, background: '#ffffff' },
        })
          .png()
          .toBuffer(),
        left: 100,
        top: 100,
      },
    ])
    .png()
    .toBuffer();
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Fix an area: the candidate follows its still (${mode})`, () => {
    it(`${mode}: a held still holds the candidate at every way out; a waiting one makes it wait`, async () => {
      const who = as(mode);
      const { queueFixAreaInComfy, readFixAreaJob } = await import('../edit/fix-area-server');
      const mask = await maskDataUrl();
      const queued = await runAs(who, () =>
        queueFixAreaInComfy({
          imageUrl: view(STILL),
          mask,
          fileReader: reader(who),
          candidates: 1,
          seeds: [7],
          comfyUrl: COMFY,
        })
      );
      assert.ok(queued.available, JSON.stringify(queued));
      const status = await readFixAreaJob({ promptId: queued.jobs[0]!.promptId, comfyUrl: COMFY });
      assert.equal(status.status, 'done', JSON.stringify(status));
      const image = (status as { image: { filename: string; type: string } }).image;
      await followsSource(view(image.filename, image.type), who, STILL);
    });

    it(`${mode}: the still's staged copies (the still, the greyed-out still) follow it too`, async () => {
      const who = as(mode);
      const { queueFixAreaInComfy } = await import('../edit/fix-area-server');
      const before = new Set(comfyFiles.keys());
      const mask = await maskDataUrl();
      await runAs(who, () =>
        queueFixAreaInComfy({
          imageUrl: view(STILL),
          mask,
          fileReader: reader(who),
          candidates: 1,
          seeds: [7],
          comfyUrl: COMFY,
        })
      );
      const staged = [...comfyFiles.keys()].filter(
        name => !before.has(name) && /^fix-area-(still|fill)-/.test(name)
      );
      assert.equal(staged.length, 2, staged.join(', '));
      // Staged through the upload path, so they are own uploads: checked themselves too.
      for (const name of staged) {
        await followsSource(view(name, 'input'), who, STILL, { selfChecked: true });
      }
    });

    it(`${mode}: Fix the face: the candidate follows the face picture it was fixed with too`, async () => {
      const who = as(mode);
      const { queueFixAreaInComfy, readFixAreaJob } = await import('../edit/fix-area-server');
      const queued = await runAs(who, async () =>
        queueFixAreaInComfy({
          imageUrl: view(STILL),
          mask: await maskDataUrl(),
          mode: 'face',
          faceUrl: view(FACE),
          fileReader: reader(who),
          candidates: 1,
          seeds: [7],
          comfyUrl: COMFY,
        })
      );
      assert.ok(queued.available, JSON.stringify(queued));
      const status = await readFixAreaJob({ promptId: queued.jobs[0]!.promptId, comfyUrl: COMFY });
      const image = (status as { image: { filename: string; type: string } }).image;
      await followsSource(view(image.filename, image.type), who, FACE);
      await followsSource(view(image.filename, image.type), who, STILL);
    });

    it(`${mode}: a withheld still is not read: nothing is queued`, async () => {
      const who = as(mode);
      holdSource(who, STILL, 'withheld');
      const { queueFixAreaInComfy } = await import('../edit/fix-area-server');
      const mask = await maskDataUrl();
      await assert.rejects(
        runAs(who, () =>
          queueFixAreaInComfy({
            imageUrl: view(STILL),
            mask,
            fileReader: reader(who),
            candidates: 1,
            seeds: [7],
            comfyUrl: COMFY,
          })
        ),
        (error: Error) => error.name === 'ComfyFileRefused'
      );
      assert.equal(graphs.size, 0);
    });
  });
}


for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Plates kept from pixels (${mode})`, () => {
    it(`${mode}: a plate with no Gallery row gets the picture check before it leaves, never let go unread`, async () => {
      const who = as(mode);
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: 'cast-plate-c1',
        buffer: withText(png, 'plate', 'c1'),
        contentType: 'image/png',
        filename: 'plate.png',
      });
      assert.deepEqual(await exits('/api/gallery/media/cast-plate-c1?variant=original', who, false), ALL_STAY);
    });

    it(`${mode}: a plate saved with its source follows that source's hold`, async () => {
      const who = as(mode);
      const form = new FormData();
      form.append('kind', 'original');
      form.append('galleryEntryId', 'session-plate-day');
      form.append('madeFromUrl', view(STILL));
      form.append(
        'file',
        new File([new Uint8Array(withText(png, 'plate', 'day'))], 'plate.png', {
          type: 'image/png',
        })
      );
      const saved = await m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          body: form,
          ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
        })
      );
      assert.equal(saved.status, 200, await saved.clone().text());
      holdSource(who, STILL, 'withheld');
      const held = m.heldServer.adultHeldIndexFor(who.userId);
      assert.equal(held.held({ entryId: 'session-plate-day' }), true);
      assert.deepEqual(await exits('/api/gallery/media/session-plate-day?variant=original', who, false), ALL_STAY);
      holdSource(who, STILL, 'pending');
      assert.equal(
        m.heldServer.adultHeldIndexFor(who.userId).held({ entryId: 'session-plate-day' }),
        true
      );
      assert.deepEqual(await exits('/api/gallery/media/session-plate-day?variant=original', who, false), ALL_STAY);
    });
  });
}

describe('a plate saved from the page names its source', () => {
  it('persistOwnedPlateImage sends the picture it was made from (not a page-only blob)', async () => {
    const sent: FormData[] = [];
    const g = globalThis as unknown as { window?: unknown; fetch: typeof fetch };
    const hadWindow = 'window' in g;
    g.window = {};
    const before = g.fetch;
    g.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent.push(init?.body as FormData);
      return Response.json({ url: '/api/gallery/media/x/thumb', originalUrl: '/api/gallery/media/x' });
    }) as typeof fetch;
    try {
      const { persistOwnedPlateImage } = await import('../gallery/media-client');
      const file = new Blob([new Uint8Array(png)], { type: 'image/png' });
      await persistOwnedPlateImage({ mediaId: 'cast-plate-a', file, madeFrom: view(STILL) });
      await persistOwnedPlateImage({ mediaId: 'cast-plate-b', file, madeFrom: 'blob:x' });
    } finally {
      g.fetch = before;
      if (!hadWindow) delete g.window;
    }
    assert.equal(sent[0]?.get('madeFromUrl'), view(STILL));
    assert.equal(sent[1]?.get('madeFromUrl'), null);
  });
});

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Sketch: the result follows the still drawn over (${mode})`, () => {
    it(`${mode}: linked with no Gallery copy made, so a Day slot's result is held while its still is`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/still/sketch/route');
      const form = new FormData();
      form.append('image', new File([new Uint8Array(png)], 'sketch.png', { type: 'image/png' }));
      form.append('words', 'a hat');
      form.append('overStill', 'true');
      form.append('stillUrl', view(STILL));
      const before = new Set(comfyFiles.keys());
      const answer = await runAs(who, () =>
        POST(
          new Request('http://castcut.test/api/still/sketch', {
            method: 'POST',
            body: form,
            ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
          })
        )
      );
      const body = (await answer.json()) as { url?: string };
      assert.ok(body.url, JSON.stringify(body));
      await followsSource(body.url, who, STILL, { selfChecked: true });
      // The drawing it was sent as follows the still too.
      const drawing = [...comfyFiles.keys()].find(
        name => !before.has(name) && name.startsWith('castcut-sketch-')
      );
      assert.ok(drawing);
      await followsSource(view(drawing, 'input'), who, STILL, { selfChecked: true });
    });

    it(`${mode}: a still the server can't read is drawn over unlinked, and the result waits for its own check`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/still/sketch/route');
      const form = new FormData();
      form.append('image', new File([new Uint8Array(png)], 'sketch.png', { type: 'image/png' }));
      form.append('overStill', 'true');
      // A private address the server refuses to fetch (url-safety), never connected to.
      form.append('stillUrl', 'http://10.0.0.1/still.png');
      const answer = await runAs(who, () =>
        POST(
          new Request('http://castcut.test/api/still/sketch', {
            method: 'POST',
            body: form,
            ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
          })
        )
      );
      const body = (await answer.json()) as { url?: string };
      assert.equal(answer.status, 200, JSON.stringify(body));
      assert.ok(body.url);
      assert.deepEqual(await exits(body.url, who), ALL_STAY);
    });

    it(`${mode}: a still this user may not have is not drawn over`, async () => {
      const who = as(mode);
      holdSource(who, STILL, 'withheld');
      const { POST } = await import('../../app/api/still/sketch/route');
      const form = new FormData();
      form.append('image', new File([new Uint8Array(png)], 'sketch.png', { type: 'image/png' }));
      form.append('stillUrl', view(STILL));
      const answer = await runAs(who, () =>
        POST(
          new Request('http://castcut.test/api/still/sketch', {
            method: 'POST',
            body: form,
            ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
          })
        )
      );
      assert.equal(answer.status, 404);
      assert.equal(graphs.size, 0);
    });
  });
}

/** Queue a Phantom shot from these Cast pictures and read it back as Cut does. */
async function phantomShot(who: Who, references: string[]): Promise<string> {
  const { queuePhantomShot, phantomShotStatus } = await import('../video/phantom-server');
  const promptId = await runAs(who, () =>
    queuePhantomShot({
      words: 'she walks in',
      references,
      shape: 'wide',
      comfyUrl: COMFY,
      requestOrigin: 'http://castcut.test',
      userId: who.userId,
    })
  );
  const status = await phantomShotStatus(promptId, COMFY);
  assert.equal(status.status, 'ready', JSON.stringify(status));
  return (status as { url: string }).url;
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Phantom: a shot with the Cast (${mode})`, () => {
    it(`${mode}: the shot follows the Cast pictures it was made from at every way out`, async () => {
      const who = as(mode);
      const shot = await phantomShot(who, [view(STILL), view(FACE)]);
      for (const source of [STILL, FACE]) {
        holdSource(who, source, 'withheld');
        assert.deepEqual(await exits(shot, who), ALL_STAY, `${source} withheld`);
        assert.equal(m.heldServer.adultHeldIndexFor(who.userId).held({ url: shot }), true);
        holdSource(who, source, 'pending');
        assert.deepEqual(await exits(shot, who), ALL_STAY, `${source} waiting`);
        assert.equal(m.heldServer.adultHeldIndexFor(who.userId).held({ url: shot }), true);
        holdSource(who, source, null);
      }
    });

    it(`${mode}: a shot from clean pictures still gets the picture check before it leaves; its owner can watch it meanwhile`, async () => {
      const who = as(mode);
      const shot = await phantomShot(who, [view(STILL)]);
      assert.deepEqual(await exits(shot, who), ALL_STAY);
      const { GET } = await import('../../app/api/comfyui/view/route');
      const watched = await GET(
        new Request(`http://castcut.test${shot}`, who.cookie ? { headers: { cookie: who.cookie } } : {})
      );
      assert.equal(watched.status, 200);
    });

    it(`${mode}: an identity lock waiting for its check is refused; nothing is queued`, async () => {
      const who = as(mode);
      m.media.persistIdentityFile({
        userId: who.userId,
        buffer: withText(png, 'lock', '1'),
        contentType: 'image/png',
      } as never);
      const { queuePhantomShot } = await import('../video/phantom-server');
      await assert.rejects(
        runAs(who, () =>
          queuePhantomShot({
            words: 'she walks in',
            references: ['/api/gallery/media/identity', view(STILL)],
            shape: 'wide',
            comfyUrl: COMFY,
            requestOrigin: 'http://castcut.test',
            userId: who.userId,
          })
        ),
        (error: Error) => error.name === 'PhantomReferenceRefused'
      );
      assert.equal(graphs.size, 0);
    });

    it(`${mode}: queued and asked after through the route, its owner is answered${mode === 'sign-in on' ? ' and another account is told it isn\'t there' : ''}`, async () => {
      const who = as(mode);
      const route = await import('../../app/api/cut/phantom/route');
      const headers = (cookie?: string): Record<string, string> => ({
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      });
      // runAs stands in for next/headers, which the route reads the asker from in the app.
      const queued = await runAs(who, () =>
        route.POST(
          new Request('http://castcut.test/api/cut/phantom', {
            method: 'POST',
            headers: headers(who.cookie),
            body: JSON.stringify({ words: 'she walks in', references: [view(STILL)], comfyUrl: COMFY }),
          })
        )
      );
      const { promptId } = (await queued.json()) as { promptId?: string };
      assert.equal(queued.status, 200);
      assert.ok(promptId);
      const ask = (cookie?: string) =>
        route.GET(
          new Request(
            `http://castcut.test/api/cut/phantom?promptId=${promptId}&comfyUrl=${encodeURIComponent(COMFY)}`,
            { headers: headers(cookie) }
          )
        );
      const own = await ask(who.cookie);
      assert.equal(own.status, 200);
      assert.equal(((await own.json()) as { status?: string }).status, 'ready');
      if (mode === 'sign-in on') assert.equal((await ask(signIn('bob'))).status, 404);
    });

    it(`${mode}: the Cut render queue and Cut project export wait for the shot's picture check`, async () => {
      const who = as(mode);
      const shot = await phantomShot(who, [view(STILL)]);
      const post = (path: string, body: unknown) =>
        new Request(`http://castcut.test${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
          body: JSON.stringify(body),
        });
      const renders = await import('../../app/api/cut/renders/route');
      const queued = await renders.POST(
        post('/api/cut/renders', { request: { shots: [{ url: shot, kind: 'clip', durationSec: 2 }] } })
      );
      assert.equal(queued.status, 409, await queued.clone().text());
      assert.equal(((await queued.json()) as { untracedWaiting?: number }).untracedWaiting, 1);
      const exportProject = await import('../../app/api/cut/export-project/route');
      const exported = await exportProject.POST(
        post('/api/cut/export-project', { shots: [{ url: shot, kind: 'clip', durSec: 2 }] })
      );
      assert.equal(exported.status, 409, await exported.clone().text());
    });
  });
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Face-plate crops on the server (${mode})`, () => {
    it(`${mode}: each crop follows the picture it was cut from`, async () => {
      const who = as(mode);
      const { serverFacePlateOps } = await import('../day/face-plate-ops-server');
      const ops = serverFacePlateOps({ comfyUrl: COMFY, userId: who.userId });
      const name = await runAs(who, async () => {
        const blob = await ops.loadBlob([view(STILL)]);
        assert.ok(blob.size > 0);
        const crop = new File([new Uint8Array(withText(png, 'crop', '1'))], 'day-vacation-face-1790.png', {
          type: 'image/png',
        });
        return ops.upload(crop, undefined, COMFY);
      });
      assert.ok(name);
      await followsSource(view(name, 'input'), who, STILL, { selfChecked: true });
    });
  });
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Results made before the links (${mode})`, () => {
    for (const [name, type] of [
      ['Castcut-fix_00009_.png', 'output'],
      ['Castcut-sketch_00004_.png', 'output'],
      ['fix-area-fill-0123456789abcdef.png', 'input'],
      ['day-vacation-face-0123456789abcdef.png', 'input'],
    ] as const) {
      it(`${mode}: an old unlinked ${name.split(/[_-]\d|-[0-9a-f]{16}/)[0]} waits for its picture check before it leaves`, async () => {
        const who = as(mode);
        comfyFiles.set(name, withText(png, 'old', name));
        // Owned, as its job's output or its upload was recorded; no link to any source.
        m.owners.recordComfyFileOwner({ filename: name, subfolder: '', type }, who.userId ?? '', type === 'input' ? 'upload' : 'output', { promptId: 'old-job' });
        assert.deepEqual(await exits(view(name, type), who), ALL_STAY);
      });
    }

    it(`${mode}: an owned file no tool made goes after the server's own picture check`, async () => {
      const who = as(mode);
      // P3 item 5: a job's output waits once for the server's check, then goes.
      await exits(view(STILL), who);
      await pictureCheckReads(() => false);
      assert.deepEqual(await exits(view(STILL), who), ALL_GO);
    });
  });
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  it(`${mode}: a cloud send of an old unlinked result not yet opened anywhere waits for its check`, async () => {
    const who = as(mode);
    const name = 'Castcut-fix_00031_.png';
    comfyFiles.set(name, withText(png, 'old', name));
    m.owners.recordComfyFileOwner({ filename: name, subfolder: '', type: 'output' }, who.userId ?? '', 'output', { promptId: 'old-job' });
    const headers: Record<string, string> = who.cookie ? { cookie: who.cookie } : {};
    const refused = await m.heldServer.refuseAdultHeldCloudUpload(
      new Request('http://castcut.test/api/fal/upload', { method: 'POST', headers }),
      { originalRef: { filename: name, subfolder: '', type: 'output' } },
      { userId: who.userId }
    );
    assert.equal(refused?.status, 409);
  });
}

/** Save a plate from the page, naming the picture it was made from. */
async function savePlate(who: Who, entryId: string, bytes: Buffer, madeFromUrl: string) {
  const form = new FormData();
  form.append('kind', 'original');
  form.append('galleryEntryId', entryId);
  form.append('madeFromUrl', madeFromUrl);
  form.append('file', new File([new Uint8Array(bytes)], 'plate.png', { type: 'image/png' }));
  const saved = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      method: 'POST',
      body: form,
      ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
    })
  );
  assert.equal(saved.status, 200, await saved.clone().text());
}

/** Upload a picture the page made, as the page does (comfyui/image-upload.ts), naming a source. */
async function uploadPageMade(who: Who, name: string, bytes: Buffer, sourceUrl?: string) {
  const { POST } = await import('../../app/api/comfyui/upload/route');
  const form = new FormData();
  form.append('image', new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
  form.append('comfyUrl', COMFY);
  if (sourceUrl) form.append('sourceUrl', sourceUrl);
  const answer = await runAs(who, () =>
    POST(
      new Request('http://castcut.test/api/comfyui/upload', {
        method: 'POST',
        body: form,
        ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
      })
    )
  );
  const body = (await answer.json()) as { name?: string; type?: string };
  assert.equal(answer.status, 200, JSON.stringify(body));
  assert.ok(body.name);
  return body.name;
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`A source the page names only adds holds (${mode})`, () => {
    it(`${mode}: a sketch drawn over a passed still, its own bytes flagged, stays at the ZIP, backup and cloud send`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/still/sketch/route');
      const form = new FormData();
      const drawing = withText(png, 'drawn', 'flagged');
      form.append('image', new File([new Uint8Array(drawing)], 'sketch.png', { type: 'image/png' }));
      form.append('overStill', 'true');
      form.append('stillUrl', view(STILL));
      const answer = await runAs(who, () =>
        POST(
          new Request('http://castcut.test/api/still/sketch', {
            method: 'POST',
            body: form,
            ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
          })
        )
      );
      const body = (await answer.json()) as { url?: string };
      assert.ok(body.url, JSON.stringify(body));
      // The still passed (nothing holds it); what ComfyUI made, and the drawing, are flagged.
      await pictureCheckReads(bytes => carries('made')(bytes) || carries('drawn')(bytes));
      await staysAtZipBackupCloud(body.url, who, 'sketch result');
      const staged = [...comfyFiles.keys()].find(name => name.startsWith('castcut-sketch-'));
      assert.ok(staged);
      await staysAtZipBackupCloud(view(staged, 'input'), who, 'sketch drawing');
    });

    it(`${mode}: a plate saved from a passed still, its own bytes flagged, stays at the ZIP, backup and cloud send`, async () => {
      const who = as(mode);
      await savePlate(who, 'session-plate-flagged', withText(png, 'plate', 'flagged'), view(STILL));
      await pictureCheckReads(carries('plate'));
      await staysAtZipBackupCloud(
        '/api/gallery/media/session-plate-flagged?variant=original',
        who,
        'plate'
      );
    });

    it(`${mode}: a plate is checked itself even when the page sends what it was made from`, async () => {
      const who = as(mode);
      await savePlate(who, 'session-plate-sent', withText(png, 'plate', 'sent'), view(STILL));
      await pictureCheckReads(carries('plate'));
      const { keptCopyLeaving } = await import('./kept-copy-server');
      const ask = () =>
        keptCopyLeaving({
          owner: who.userId,
          entryId: 'session-plate-sent',
          index: m.heldServer.adultHeldIndexFor(who.userId),
          comfyUrl: COMFY,
          // As a page-sent entry carries it: a clean picture it names.
          sent: { images: [{ filename: STILL, subfolder: '', type: 'output' }] } as never,
        });
      await ask();
      await m.untraced.untracedChecksIdle();
      m.held.resetAdultHeldRegisterCache();
      assert.notEqual(await ask(), 'go');
    });

    it(`${mode}: a crop the page uploads, naming a passed still, its own bytes flagged, stays at the ZIP, backup and cloud send`, async () => {
      const who = as(mode);
      const name = await uploadPageMade(
        who,
        'day-nude-face-1700000000000.png',
        withText(png, 'crop', 'flagged'),
        view(STILL)
      );
      assert.match(name, /^day-nude-face-[0-9a-f]{16}\.png$/);
      await pictureCheckReads(carries('crop'));
      await staysAtZipBackupCloud(view(name, 'input'), who, 'page crop');
    });

    for (const pageName of [
      'day-dress-plate-1700000000000.png',
      'day-partner-vl-1700000000000.png',
      'day-vacation-keep-day-1x2y3z.png',
    ]) {
      it(`${mode}: ${pageName.replace(/-[^-]*\.png$/, '')} uploaded by the page follows the still it names, and is checked itself`, async () => {
        const who = as(mode);
        const name = await uploadPageMade(
          who,
          pageName,
          withText(png, 'page', pageName),
          view(STILL)
        );
        await followsSource(view(name, 'input'), who, STILL, { selfChecked: true });
      });
    }
  });
}

/** Upload a picture as the page does, named as the user's file was (no source named). */
async function uploadOwn(who: Who, name: string, bytes: Buffer) {
  return uploadPageMade(who, name, bytes);
}

/** Paint a mask over an input picture, as the page's mask editor does (kind=mask, originalRef). */
async function uploadMask(who: Who, original: string) {
  const { POST } = await import('../../app/api/comfyui/upload/route');
  const mask = Buffer.from((await maskDataUrl()).split(',')[1]!, 'base64');
  const form = new FormData();
  form.append('image', new File([new Uint8Array(mask)], 'clipspace-mask.png', { type: 'image/png' }));
  form.append('comfyUrl', COMFY);
  form.append('kind', 'mask');
  form.append('originalRef', JSON.stringify({ filename: original, subfolder: '', type: 'input' }));
  const answer = await runAs(who, () =>
    POST(
      new Request('http://castcut.test/api/comfyui/upload', {
        method: 'POST',
        body: form,
        ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
      })
    )
  );
  return { status: answer.status, body: (await answer.json()) as { name?: string; error?: string } };
}

/**
 * Every way out, review links too: a kept film whose cut holds this shot, asked as
 * api/review/[token] asks (the picture-check wait, then the held list).
 */
async function allExits(url: string, who: Who): Promise<Record<string, boolean>> {
  const out = await exits(url, who);
  const film = { id: 'film-with-upload', cutRecipe: { shots: [{ url }] } };
  const review =
    (await m.egress.untracedFilmShareRefusal(
      who.userId,
      film.id,
      'review link',
      () => film as never
    )) ??
    await m.heldServer.adultHeldFilmRefusal(who.userId, film.id, 'review link', {
      readEntries: () => [film as never],
    });
  return { ...out, review: review !== null };
}
const EVERY_STAY = { ...ALL_STAY, review: true };
const EVERY_GO = { ...ALL_GO, review: false };

/** The owner still has it in the app: the view route, a server read, a job's graph. */
async function usableInApp(url: string, who: Who) {
  const { GET } = await import('../../app/api/comfyui/view/route');
  const viewed = await GET(
    new Request(`http://castcut.test${url}`, {
      ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
    })
  );
  assert.equal(viewed.status, 200, `owner's view: ${await viewed.clone().text()}`);
  const read = await m.shots.fetchFilmShotBytes({ url, userId: who.userId });
  assert.ok(read.buffer.byteLength > 0, 'server read in the app');
  assert.equal(
    await m.access.comfyFileReadableBy(reader(who), fileOf(url), { comfyUrl: COMFY }),
    true,
    'a job may load it by name'
  );
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`Own uploads get the picture check before they leave (${mode})`, () => {
    it(`${mode}: an uploaded copy of a waiting picture waits at every way out, review links too`, async () => {
      const who = as(mode);
      holdSource(who, STILL, 'pending');
      // An upload with new bytes and no source named.
      const name = await uploadOwn(who, 'my-holiday.png', withText(png, 'copy', 'again'));
      const url = view(name, 'input');
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'waiting for its check');
      const film = await m.egress.refuseUntracedWaitingShots([{ url }], { userId: who.userId });
      const said = ((await film!.json()) as { error?: string }).error ?? '';
      assert.match(said, /1 uploaded picture is waiting for the picture check/);
      const backup = await m.backup.mediaBackupLeavesOut({
        owner: m.backup.mediaBackupOwner(who.userId),
        comfyUrl: COMFY,
        comfyFiles: [fileOf(url) as never],
        heldIndex: m.heldServer.adultHeldIndexFor(who.userId),
        reader: reader(who),
        fetchImpl: comfy as never,
      });
      assert.equal(backup.uploaded, 1, 'the backup says it is an uploaded picture');
    });

    it(`${mode}: a flagged upload is held at every way out`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'flagged.png', withText(png, 'flagged', 'upload'));
      const url = view(name, 'input');
      await exits(url, who);
      await pictureCheckReads(carries('flagged'));
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'withheld');
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'withheld, asked again');
    });

    it(`${mode}: a clean upload goes once its check has passed it`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'clean.png', withText(png, 'clean', 'upload'));
      const url = view(name, 'input');
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'not checked yet');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(url, who), EVERY_GO, 'passed');
    });

    it(`${mode}: when the check can't run, the upload is held (waiting, with why)`, async () => {
      const who = as(mode);
      // No classifier and no vision model: the read is 'unknown', the gate unavailable.
      m.untraced.setUntracedCheckDepsForTests({
        classify: async () => ({ flag: 'unknown', why: 'no model' }) as never,
        ask: async () => ({ available: false, why: 'no vision model' }) as never,
        askClip: async () => null,
        passes: () => false,
        log: () => undefined,
      });
      const before = m.held.adultPendingCountForUser(who.userId);
      const name = await uploadOwn(who, 'unchecked.png', withText(png, 'unchecked', 'upload'));
      const url = view(name, 'input');
      await exits(url, who);
      await m.untraced.untracedChecksIdle();
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'held while the check cannot run');
      // Held in the shared list as an untraced file is: pending, for the picture check only.
      const index = m.heldServer.adultHeldIndexFor(who.userId);
      assert.equal(index.held({ url }), true);
      const { heldForPictureCheckOnly } = await import('./untraced-waiting');
      assert.equal(heldForPictureCheckOnly(index, { url }), true);
      // Counted where Heal & ready says what waits (the shared list: the administrator's too —
      // with sign-in on, the one account is the install's administrator).
      m.held.resetAdultHeldRegisterCache();
      assert.equal(m.held.adultPendingCountForUser(who.userId), before + 1);
      assert.equal(m.held.adultPendingCountForUser(m.access.installAdministratorId()), before + 1);
    });

    it(`${mode}: an upload recorded before this release, never checked, waits when it next leaves`, async () => {
      const who = as(mode);
      // As an older release left it: the file, and its owner row (origin 'upload'), nothing else.
      const name = 'old-upload-0123456789abcdef.png';
      comfyFiles.set(name, withText(png, 'old', 'upload'));
      m.owners.recordComfyFileOwner(
        { filename: name, subfolder: '', type: 'input' },
        who.userId ?? '',
        'upload'
      );
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'waits');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_GO, 'passed');
    });

    it(`${mode}: an input named by saved data when the owner tables began ('before') waits too`, async () => {
      const who = as(mode);
      const name = 'outfit-back-view-0123456789abcdef.png';
      comfyFiles.set(name, withText(png, 'before', 'upload'));
      m.owners.recordComfyFileOwner(
        { filename: name, subfolder: '', type: 'input' },
        who.userId ?? '',
        'before'
      );
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'waits');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_GO, 'passed');
    });

    it(`${mode}: a mask copy made before this release (kind=mask, originalRef), never checked, waits at every way out`, async () => {
      const who = as(mode);
      // The original: an own upload its check passed.
      const original = await uploadOwn(who, 'portrait.png', withText(png, 'portrait', '1'));
      await exits(view(original, 'input'), who);
      await pictureCheckReads(() => false);
      // What the mask path left before this release: ComfyUI's copy and an 'upload' owner row,
      // no link and no check.
      const name = 'clipspace-mask-fedcba9876543210.png';
      comfyFiles.set(name, withText(png, 'masked', 'before'));
      m.owners.recordComfyFileOwner(
        { filename: name, subfolder: '', type: 'input' },
        who.userId ?? '',
        'upload'
      );
      checkAnswer = null;
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'waits');
    });

    it(`${mode}: a mask copy made now through the upload route waits for its own check`, async () => {
      const who = as(mode);
      const original = await uploadOwn(who, 'portrait2.png', withText(png, 'portrait', '2'));
      await exits(view(original, 'input'), who);
      await pictureCheckReads(() => false);
      checkAnswer = null;
      const masked = await uploadMask(who, original);
      assert.equal(masked.status, 200, JSON.stringify(masked.body));
      const url = view(masked.body.name!, 'input');
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'mask copy waits');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(url, who), EVERY_GO, 'mask copy passed');
    });

    it(`${mode}: an upload waiting for its check stays usable by its owner in the app`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'in-use.png', withText(png, 'in-use', 'upload'));
      const url = view(name, 'input');
      assert.deepEqual(await allExits(url, who), EVERY_STAY, 'waits at every way out');
      await usableInApp(url, who);
      // Painted over in the mask editor while it waits: allowed, and the copy follows it.
      const masked = await uploadMask(who, name);
      assert.equal(masked.status, 200, JSON.stringify(masked.body));
      const copy = view(masked.body.name!, 'input');
      assert.deepEqual(await allExits(copy, who), EVERY_STAY, 'the mask copy waits too');
      await usableInApp(copy, who);
    });

    it(`${mode}: a mask copy follows its original: the original flagged, the copy passed, the copy stays`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'to-mask.png', withText(png, 'to-mask', 'original'));
      const masked = await uploadMask(who, name);
      assert.equal(masked.status, 200, JSON.stringify(masked.body));
      const copy = view(masked.body.name!, 'input');
      await exits(view(name, 'input'), who);
      await exits(copy, who);
      // The copy carries the original's marker too: only bytes without the mask's are flagged.
      await pictureCheckReads(bytes => carries('to-mask')(bytes) && !carries('masked')(bytes));
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'original withheld');
      assert.deepEqual(await allExits(copy, who), EVERY_STAY, 'the copy follows it');
    });

    it(`${mode}: no mask over an upload whose named source waits: only its own check is let through`, async () => {
      const who = as(mode);
      const name = await uploadPageMade(who, 'follows.png', withText(png, 'follows', '1'), view(STILL));
      holdSource(who, STILL, 'pending');
      const masked = await uploadMask(who, name);
      assert.equal(masked.status, 409, JSON.stringify(masked.body));
    });

    it(`${mode}: an upload naming a withheld source stays held after its own check passes`, async () => {
      const who = as(mode);
      const name = await uploadPageMade(who, 'named.png', withText(png, 'named', '1'), view(STILL));
      holdSource(who, STILL, 'withheld');
      await exits(view(name, 'input'), who);
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'source withheld');
      holdSource(who, STILL, null);
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_GO, 'source let go');
    });
  });
}

/**
 * A plain generation graph: these loader nodes, a chain and a SaveImage fed by node `feed` (a node
 * nothing reads is pruned before the graph is sent).
 */
function generationGraph(
  loaders: Record<string, { class_type: string; inputs: Record<string, unknown> }>,
  feed = '5'
) {
  return JSON.stringify({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['1', 1] } },
    ...loaders,
    '9': { class_type: 'SaveImage', inputs: { images: [feed, 0], filename_prefix: 'castcut-gen' } },
  });
}

/**
 * Queue a graph as its user's work (the ComfyUI client every queue route uses), then ask its
 * status as the page does, so its output is recorded: the output's address.
 */
async function generate(who: Who, workflowJson: string, inputImage?: string): Promise<string> {
  const { queuePromptToComfyUi } = await import('../comfyui/client');
  // No node preflight (the stand-in ComfyUI lists no nodes): the graph as the queue sends it.
  const queued = await runAs(who, () =>
    queuePromptToComfyUi(
      {
        prompt: 'A woman at a table.',
        model: 'qwen-image-edit-2511',
        ...(inputImage ? { params: { inputImageFilename: inputImage } } : {}),
      },
      { apiUrl: COMFY, workflowJson },
      { preflight: false }
    )
  );
  assert.equal(queued.ok, true, queued.error);
  if (queued.engineId === 'comfyui' && !/LoadAudio/.test(workflowJson)) {
    assert.equal(
      sourcesAtSend.get(queued.promptId!),
      true,
      'what the job is made from was recorded before its graph was sent'
    );
  }
  const { getComfyUiPromptStatus } = await import('../comfyui/status');
  const status = await runAs(who, () => getComfyUiPromptStatus(queued.promptId!, { apiUrl: COMFY }));
  assert.equal(status.status, 'completed');
  const image = status.images?.[0];
  assert.ok(image?.filename, 'the job made a picture');
  assert.match(image.filename, /^castcut-gen(-preview)?_\d+_\.png$/);
  return view(image.filename, image.type || 'output');
}

/** Queue a plain LoadImage generation of `inputImage` (the caller's user is current). */
async function queueGeneration(inputImage: string) {
  const { queuePromptToComfyUi } = await import('../comfyui/client');
  return queuePromptToComfyUi(
    {
      prompt: 'A woman at a table.',
      model: 'qwen-image-edit-2511',
      params: { inputImageFilename: inputImage },
    },
    {
      apiUrl: COMFY,
      workflowJson: generationGraph({
        '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
      }),
    },
    { preflight: false }
  );
}

/** The ComfyUI file name of an output address, as a LoadImage names it ("x.png [output]"). */
const loadName = (url: string) => `${fileOf(url).filename} [${fileOf(url).type}]`;

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`A generation job's output follows the files its graph loads (${mode})`, () => {
    it(`${mode}: an own upload never checked, loaded by a plain LoadImage graph: the output waits at every way out, and stays while the upload is withheld`, async () => {
      const who = as(mode);
      // Uploaded and used at once: never asked about before the job runs.
      const name = await uploadOwn(who, 'gen-source.png', withText(png, 'gen-source', '1'));
      // The picture as the page names it for the job (the graph's {{INPUT_IMAGE}}).
      const made = await generate(
        who,
        generationGraph({ '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } } }),
        name
      );
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the upload waits for its check');
      // The upload is flagged; the output's own bytes would pass.
      await pictureCheckReads(carries('gen-source'));
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'upload withheld');
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the output follows it');
    });

    it(`${mode}: an own upload that passes its check lets the output go`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-clean.png', withText(png, 'gen-clean', '1'));
      const made = await generate(
        who,
        generationGraph({ '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } } }),
        name
      );
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the upload waits for its check');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(made, who), EVERY_GO, 'upload passed');
    });

    it(`${mode}: a LoadImageFromUrl graph's output gets its own picture check`, async () => {
      const who = as(mode);
      const graph = generationGraph({
        '5': { class_type: 'LoadImageFromUrl', inputs: { url: 'https://example.invalid/a.png' } },
      });
      const passed = await generate(who, graph);
      assert.deepEqual(await allExits(passed, who), EVERY_STAY, 'waits for its own check');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(passed, who), EVERY_GO, 'its own check passed');
      // Another job: its own bytes flagged.
      checkAnswer = null;
      const flagged = await generate(who, graph);
      await allExits(flagged, who);
      await pictureCheckReads(carries('made'));
      assert.deepEqual(await allExits(flagged, who), EVERY_STAY, 'its own check flagged it');
    });

    it(`${mode}: an unknown loader given a file name: the output gets its own picture check`, async () => {
      const who = as(mode);
      const made = await generate(
        who,
        generationGraph({
          '5': { class_type: 'SomePackLoadPicture', inputs: { path: 'elsewhere/picture.png' } },
        })
      );
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'waits for its own check');
    });

    it(`${mode}: a LoadAudio-only input adds no link: the output goes as before`, async () => {
      const who = as(mode);
      comfyFiles.set('voice.wav', Buffer.from('RIFF....WAVE'));
      m.owners.recordComfyFileOwner(
        { filename: 'voice.wav', subfolder: '', type: 'input' },
        who.userId ?? '',
        'upload'
      );
      const made = await generate(
        who,
        generationGraph(
          {
            '5': { class_type: 'LoadAudio', inputs: { audio: 'voice.wav' } },
            '6': { class_type: 'SomeSoundToPicture', inputs: { audio: ['5', 0] } },
          },
          '6'
        )
      );
      assert.equal(m.held.adultFileLinkedInAny([who.userId], fileOf(made)), false, 'no link');
      // P3 item 5: its own picture check first (it is an app-queued job's output).
      await allExits(made, who);
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(made, who), EVERY_GO, 'goes');
    });

    it(`${mode}: a LoadImageFromUrl graph that only previews: its temp picture gets its own check too`, async () => {
      const who = as(mode);
      const made = await generate(
        who,
        JSON.stringify({
          '5': { class_type: 'LoadImageFromUrl', inputs: { url: 'https://example.invalid/b.png' } },
          '9': { class_type: 'PreviewImage', inputs: { images: ['5', 0] } },
        })
      );
      assert.equal(fileOf(made).type, 'temp');
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'waits for its own check');
    });

    it(`${mode}: two jobs on: an output loaded by a second job passes the upload's hold on`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-hop.png', withText(png, 'gen-hop', '1'));
      const graph = generationGraph({
        '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
      });
      const first = await generate(who, graph, name);
      const second = await generate(who, graph, loadName(first));
      assert.deepEqual(await allExits(second, who), EVERY_STAY, 'the upload waits');
      await pictureCheckReads(carries('gen-hop'));
      assert.deepEqual(await allExits(first, who), EVERY_STAY, 'first output: upload withheld');
      assert.deepEqual(await allExits(second, who), EVERY_STAY, 'second output: upload withheld');
    });

    it(`${mode}: the output kept in the Gallery stays with the upload's hold`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-kept.png', withText(png, 'gen-kept', '1'));
      const made = await generate(
        who,
        generationGraph({ '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } } }),
        name
      );
      const file = fileOf(made);
      m.owners.ensureComfyOwnerBackfill();
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      upsertGalleryEntries(who.userId ?? '', [
        {
          id: 'gen-take',
          promptId: 'gen-take-job',
          prompt: 'a woman at a table',
          status: 'completed',
          queuedAt: 1,
          comfyUrl: COMFY,
          images: [file],
        } as never,
      ]);
      const kept = await m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          },
          body: JSON.stringify({ galleryEntryId: 'gen-take', ...file, comfyUrl: COMFY }),
        })
      );
      assert.equal(kept.status, 200, await kept.clone().text());
      const copy = '/api/gallery/media/gen-take?variant=original';
      assert.deepEqual(await exits(copy, who, false), ALL_STAY, 'the upload waits');
      await pictureCheckReads(carries('gen-kept'));
      assert.deepEqual(await exits(copy, who, false), ALL_STAY, 'upload withheld');
    });

    it(`${mode}: what the job is made from can't be recorded: nothing is sent`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-unkept.png', withText(png, 'gen-unkept', '1'));
      const { setJobSourcesRecorderForTests } = await import('../comfyui/graph-job-sources-server');
      setJobSourcesRecorderForTests(() => {
        throw new Error('the record store is unavailable');
      });
      const before = jobs;
      try {
        const queued = await runAs(who, () => queueGeneration(name));
        assert.equal(queued.ok, false);
        assert.match(queued.error ?? '', /not sent: .*could not be recorded/);
      } finally {
        setJobSourcesRecorderForTests(null);
      }
      assert.equal(jobs, before, 'no graph reached ComfyUI');
      assert.equal(graphs.size, 0);
    });

    it(`${mode}: ComfyUI runs the job under another id than the one sent (before v0.3.45): its sources are kept again under that id and it goes on`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-other-id.png', withText(png, 'gen-other-id', '1'));
      // A ComfyUI that ignores the `prompt_id` sent.
      nextPromptId = 'job-77';
      const queued = await runAs(who, () => queueGeneration(name));
      assert.equal(queued.ok, true, queued.error);
      assert.equal(queued.promptId, 'job-77');
      assert.deepEqual(m.owners.comfyJobOwners('job-77'), [who.userId ?? ''], 'the owner’s job');
      const { getComfyUiPromptStatus } = await import('../comfyui/status');
      const status = await runAs(who, () => getComfyUiPromptStatus('job-77', { apiUrl: COMFY }));
      const image = status.images?.[0];
      assert.ok(image?.filename);
      const made = view(image.filename, image.type || 'output');
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the upload waits for its check');
      // The upload is flagged; the output's own bytes would pass: it follows the upload.
      await pictureCheckReads(carries('gen-other-id'));
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'linked: the output follows the upload');
    });

    it(`${mode}: ComfyUI runs the job under another id, and its sources can't be kept under it: the output is no one's and waits`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-other-unkept.png', withText(png, 'gen-other-unkept', '1'));
      nextPromptId = 'job-78';
      const { recordAdultJobSources } = await import('../sqlite/adult-held');
      const { setJobSourcesRecorderForTests } = await import('../comfyui/graph-job-sources-server');
      // Kept under the app's own id before the send; not under the id ComfyUI answers with.
      setJobSourcesRecorderForTests((id, ...rest) => {
        if (id === 'job-78') throw new Error('the record store is unavailable');
        return recordAdultJobSources(id, ...rest);
      });
      let queued;
      try {
        queued = await runAs(who, () => queueGeneration(name));
      } finally {
        setJobSourcesRecorderForTests(null);
      }
      assert.equal(queued.ok, false);
      assert.match(queued.error ?? '', /not the id it was sent with/);
      assert.deepEqual(m.owners.comfyJobOwners('job-78'), [], 'not recorded as the owner’s');
      const { getComfyUiPromptStatus } = await import('../comfyui/status');
      const status = await runAs(who, () => getComfyUiPromptStatus('job-78', { apiUrl: COMFY }));
      const image = status.images?.[0];
      assert.ok(image?.filename);
      const made = view(image.filename, image.type || 'output');
      await pictureCheckReads(() => false);
      checkAnswer = null;
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'untraced: waits for its own check');
    });

    for (const verdict of ['passed', 'withheld'] as const) {
      it(`${mode}: an upload whose check already ${verdict}: a second job doesn't download it again`, async () => {
        const who = as(mode);
        const name = await uploadOwn(who, `gen-again-${verdict}.png`, withText(png, `gen-again-${verdict}`, '1'));
        const graph = generationGraph({
          '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
        });
        gateAnswers = verdict === 'withheld';
        const first = await generate(who, graph, name);
        await allExits(first, who);
        await pictureCheckReads(verdict === 'withheld' ? carries(`gen-again-${verdict}`) : () => false);
        const { readComfyInputVerdict } = await import('../sqlite/comfy-file-owners');
        const { adultFileKey } = await import('../gallery/adult-check');
        const key = adultFileKey({ filename: name, subfolder: '', type: 'input' })!;
        assert.equal(
          readComfyInputVerdict(key, key)?.state,
          verdict === 'passed' ? 'clear' : 'withheld',
          'its check gave its verdict'
        );
        const readsBefore = viewReads.get(name) ?? 0;
        assert.ok(readsBefore > 0, 'the first job read it, so its check started');
        const second = await generate(who, graph, name);
        assert.equal(viewReads.get(name) ?? 0, readsBefore, 'not downloaded again at queue time');
        // P3 item 5: the output's own picture check first (it is an app-queued job's output).
        await allExits(second, who);
        await pictureCheckReads(verdict === 'withheld' ? carries(`gen-again-${verdict}`) : () => false);
        assert.deepEqual(
          await allExits(second, who),
          verdict === 'passed' ? EVERY_GO : EVERY_STAY,
          verdict === 'passed' ? 'it passed: the output goes' : 'it is withheld: the output follows it'
        );
      });
    }

    it(`${mode}: an upload that passed, then written over by the app with other bytes: the next job reads it again`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'gen-swap.png', withText(png, 'gen-swap', 'clean'));
      const graph = generationGraph({
        '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
      });
      const first = await generate(who, graph, name);
      await allExits(first, who);
      await pictureCheckReads(() => false);
      // The same name sent again as it is (keepName), with other bytes.
      const { POST } = await import('../../app/api/comfyui/upload/route');
      const form = new FormData();
      const other = withText(png, 'gen-swap', 'flagged');
      form.append('image', new File([new Uint8Array(other)], name, { type: 'image/png' }));
      form.append('comfyUrl', COMFY);
      form.append('keepName', 'true');
      const answer = await runAs(who, () =>
        POST(
          new Request('http://castcut.test/api/comfyui/upload', {
            method: 'POST',
            body: form,
            ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
          })
        )
      );
      assert.equal(answer.status, 200, await answer.clone().text());
      assert.equal(((await answer.json()) as { name?: string }).name, name);
      assert.equal(notedAtUpload.get(name), false, 'its old hash was dropped before the new bytes went');
      checkAnswer = null;
      const readsBefore = viewReads.get(name) ?? 0;
      const second = await generate(who, graph, name);
      assert.ok((viewReads.get(name) ?? 0) > readsBefore, 'its new bytes are read, so their check starts');
      assert.deepEqual(await allExits(second, who), EVERY_STAY, 'the new bytes wait for their check');
    });

    it(`${mode}: a Diffusers job: its picture follows the upload from the first ask`, async () => {
      const who = as(mode);
      process.env.DIFFUSERS_API_URL = COMFY;
      const name = await uploadOwn(who, 'gen-diff.png', withText(png, 'gen-diff', '1'));
      const { queuePromptToComfyUi } = await import('../comfyui/client');
      const queued = await runAs(who, () =>
        queuePromptToComfyUi(
          {
            prompt: 'A woman at a table.',
            model: 'qwen-image-edit-2511',
            params: { inputImageFilename: name },
          },
          {
            apiUrl: COMFY,
            workflowJson: generationGraph({
              '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
            }),
          },
          { preflight: false, preferDiffusers: true, diffusersUrl: COMFY }
        )
      );
      assert.equal(queued.ok, true, queued.error);
      assert.equal(queued.engineId, 'diffusers');
      const made = `/api/diffusers/view?${new URLSearchParams({
        filename: `${queued.promptId}.png`,
        subfolder: '',
        type: 'output',
      })}`;
      // The held list alone (a route that reads nothing first), before anything else asked.
      const shots = [{ url: made }];
      assert.notEqual(
        m.heldServer.refuseAdultHeldShots(m.heldServer.adultHeldIndexFor(who.userId), shots, 'film'),
        null,
        'held from the first ask'
      );
      await pictureCheckReads(carries('gen-diff'));
      // The media backup's list is ComfyUI's files: a Diffusers picture isn't in it.
      const out = await exits(made, who, false);
      assert.deepEqual({ ...out, backup: true }, ALL_STAY, 'upload withheld');
    });

    it(`${mode}: a Diffusers job whose sources can't be recorded is not its owner's, and isn't sent again to ComfyUI`, async () => {
      const who = as(mode);
      process.env.DIFFUSERS_API_URL = COMFY;
      const name = await uploadOwn(who, 'gen-diff-unkept.png', withText(png, 'gen-diff-unkept', '1'));
      const { setJobSourcesRecorderForTests } = await import('../comfyui/graph-job-sources-server');
      setJobSourcesRecorderForTests(() => {
        throw new Error('the record store is unavailable');
      });
      const before = jobs;
      let queued;
      try {
        const { queuePromptToComfyUi } = await import('../comfyui/client');
        queued = await runAs(who, () =>
          queuePromptToComfyUi(
            {
              prompt: 'A woman at a table.',
              model: 'qwen-image-edit-2511',
              params: { inputImageFilename: name },
            },
            {
              apiUrl: COMFY,
              workflowJson: generationGraph({
                '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
              }),
            },
            { preflight: false, preferDiffusers: true, diffusersUrl: COMFY }
          )
        );
      } finally {
        setJobSourcesRecorderForTests(null);
      }
      assert.equal(queued.ok, false);
      assert.equal(queued.engineId, 'diffusers');
      assert.match(queued.error ?? '', /could not be recorded/);
      assert.equal(jobs, before + 1, 'Diffusers had it; ComfyUI was not sent it as well');
      assert.equal(graphs.size, 0);
      // The job Diffusers took (by the stand-in's own list, not by what the queue answered).
      const taken = [...diffusersJobs].at(-1)!;
      assert.ok(taken);
      const { engineFileOwners } = await import('../engine/engine-file-owner-server');
      assert.deepEqual(
        engineFileOwners('diffusers', { filename: `${taken}.png`, type: 'output' }),
        [],
        'not recorded as the owner’s'
      );
    });
  });
}

/** A small graph run on the utility runner (relight, upscale, a check…): LoadImage → `saver`. */
function utilityGraph(image: string, saver: 'SaveImage' | 'VHS_VideoCombine' = 'SaveImage') {
  return {
    '1': { class_type: 'LoadImage', inputs: { image } },
    '2': {
      class_type: saver,
      inputs: { images: ['1', 0], filename_prefix: 'castcut-utility' },
    },
  };
}

/** Run a utility graph as its user's work, through the shared runner: the output's address. */
async function runUtility(
  who: Who,
  prompt: Record<string, unknown>,
  options: { heavy?: boolean } = {}
): Promise<string> {
  const { runComfyUtilityGraph } = await import('../comfyui/comfy-utility-graph-server');
  const { runHeavyComfyGraph } = await import('../server/heavy-graph-server');
  const run = options.heavy ? runHeavyComfyGraph : runComfyUtilityGraph;
  const done = await runAs(who, () =>
    run<{ filename: string; type: string }>({
      baseUrl: COMFY,
      label: 'utility-test',
      prompt,
      timeoutMs: 5000,
      read: entry => {
        const saved = Object.values(entry.outputs ?? {})[0] as
          | Record<string, Array<{ filename: string; type: string }>>
          | undefined;
        return saved ? Object.values(saved)[0]?.[0] : undefined;
      },
    })
  );
  assert.ok(done.result?.filename, 'the graph made a file');
  return view(done.result.filename, done.result.type || 'output');
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`A utility graph's output follows the files it loads (${mode})`, () => {
    it(`${mode}: an own upload waiting for its check, loaded by a utility graph: the output waits at every way out, and stays while the upload is withheld`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-source.png', withText(png, 'util-source', '1'));
      const made = await runUtility(who, utilityGraph(name));
      const sent = [...graphs.keys()].at(-1)!;
      assert.equal(sourcesAtSend.get(sent), true, 'its sources were kept before the send');
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the upload waits for its check');
      await pictureCheckReads(carries('util-source'));
      assert.deepEqual(await allExits(view(name, 'input'), who), EVERY_STAY, 'upload withheld');
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the output follows it');
    });

    it(`${mode}: the heavy runner (lip-sync, upscale, motion transfer…): a clip it saves under VideoHelperSuite's key follows the upload`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-clip.png', withText(png, 'util-clip', '1'));
      const made = await runUtility(who, utilityGraph(name, 'VHS_VideoCombine'), { heavy: true });
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the upload waits for its check');
      await pictureCheckReads(carries('util-clip'));
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the clip follows the upload');
    });

    it(`${mode}: an own upload that passes its check lets the utility output go`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-clean.png', withText(png, 'util-clean', '1'));
      const made = await runUtility(who, utilityGraph(name));
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the upload waits for its check');
      await pictureCheckReads(() => false);
      assert.deepEqual(await allExits(made, who), EVERY_GO, 'upload passed');
    });

    it(`${mode}: pose detection on an own upload waiting for its check: its preview waits too`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-pose.png', withText(png, 'util-pose', '1'));
      const { detectPoseInComfyStill } = await import('../pose/detect-server');
      await runAs(who, () =>
        detectPoseInComfyStill({
          imageUrl: view(name, 'input'),
          comfyUrl: COMFY,
          reader: reader(who),
          timeoutMs: 5000,
        })
      );
      const previews = [...comfyFiles.keys()].filter(file => file.startsWith('castcut-gen-preview'));
      assert.ok(previews.length > 0, 'the DWPose graph ran');
      for (const file of previews) {
        assert.deepEqual(await allExits(view(file, 'temp'), who), EVERY_STAY, `${file} waits`);
      }
      await pictureCheckReads(carries('util-pose'));
      for (const file of previews) {
        assert.deepEqual(await allExits(view(file, 'temp'), who), EVERY_STAY, `${file} stays`);
      }
    });

    it(`${mode}: a result kept after its request went away follows the upload too`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-abort.png', withText(png, 'util-abort', '1'));
      const { runComfyUtilityGraph } = await import('../comfyui/comfy-utility-graph-server');
      const gone = new AbortController();
      const done = await runAs(who, () =>
        runComfyUtilityGraph<{ filename: string; type: string }>({
          baseUrl: COMFY,
          label: 'utility-test',
          prompt: utilityGraph(name),
          timeoutMs: 5000,
          signal: gone.signal,
          keepResultOnAbort: true,
          // The page goes away as soon as ComfyUI has the job.
          onQueued: () => gone.abort(),
          read: entry => {
            const saved = Object.values(entry.outputs ?? {})[0] as
              | Record<string, Array<{ filename: string; type: string }>>
              | undefined;
            return saved ? Object.values(saved)[0]?.[0] : undefined;
          },
        })
      );
      assert.ok(done.result?.filename, 'the result ComfyUI wrote is kept');
      const made = view(done.result.filename, done.result.type || 'output');
      // The upload is flagged; the result's own bytes would pass.
      await pictureCheckReads(carries('util-abort'));
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'the result follows the upload');
    });

    it(`${mode}: what a utility graph is made from can't be recorded: nothing is sent`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-unkept.png', withText(png, 'util-unkept', '1'));
      const { setJobSourcesRecorderForTests } = await import('../comfyui/graph-job-sources-server');
      setJobSourcesRecorderForTests(() => {
        throw new Error('the record store is unavailable');
      });
      const before = jobs;
      try {
        await assert.rejects(runUtility(who, utilityGraph(name)), /could not be recorded/);
      } finally {
        setJobSourcesRecorderForTests(null);
      }
      assert.equal(jobs, before, 'no graph reached ComfyUI');
    });

    it(`${mode}: ComfyUI runs a utility graph under another id (before v0.3.45): its sources are kept again under it`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-other-id.png', withText(png, 'util-other-id', '1'));
      nextPromptId = 'job-util-77';
      const made = await runUtility(who, utilityGraph(name));
      assert.deepEqual(m.owners.comfyJobOwners('job-util-77'), [who.userId ?? '']);
      await pictureCheckReads(carries('util-other-id'));
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'linked: the output follows the upload');
    });

    it(`${mode}: under another id whose sources can't be kept: the output is no one's and gets its own check`, async () => {
      const who = as(mode);
      const name = await uploadOwn(who, 'util-other-unkept.png', withText(png, 'util-ou', '1'));
      nextPromptId = 'job-util-78';
      const { recordAdultJobSources } = await import('../sqlite/adult-held');
      const { setJobSourcesRecorderForTests } = await import('../comfyui/graph-job-sources-server');
      setJobSourcesRecorderForTests((id, ...rest) => {
        if (id === 'job-util-78') throw new Error('the record store is unavailable');
        return recordAdultJobSources(id, ...rest);
      });
      let made;
      try {
        made = await runUtility(who, utilityGraph(name));
      } finally {
        setJobSourcesRecorderForTests(null);
      }
      assert.deepEqual(m.owners.comfyJobOwners('job-util-78'), [], 'not recorded as the owner’s');
      await pictureCheckReads(() => false);
      checkAnswer = null;
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'untraced: waits for its own check');
    });
  });

  describe(`An app-queued job's unmarked output gets the server's picture check (${mode})`, () => {
    it('waits once at every way out (held route, film, ZIP, backup, cloud, review link), then goes after a clean server check', async () => {
      const who = as(mode);
      const file = { filename: 'Castcut_00042_.png', subfolder: '', type: 'output' };
      comfyFiles.set(file.filename, withText(png, 'made', 'unmarked-42'));
      // Queued by the app for its user; its output recorded when it landed. The page never
      // marked it (no adult check record at all).
      m.owners.recordComfyJobOwner('job-unmarked-42', who.userId ?? '', { comfyUrl: COMFY });
      m.owners.recordComfyJobOutputs('job-unmarked-42', [file]);
      const url = view(file.filename);
      // Every way out: the held route (the page's ask before its own ZIP, package or film), the
      // film, the server ZIP, the media backup, a cloud send and a review link.
      const first = await allExits(url, who);
      assert.equal(first.page, true, 'the held route says it waits');
      assert.equal(first.film, true, 'film waits');
      assert.equal(first.zip, true, 'ZIP waits');
      assert.equal(first.backup, true, 'backup leaves it out');
      assert.equal(first.cloud, true, 'cloud send waits');
      assert.equal(first.review, true, 'review link waits');
      await pictureCheckReads(() => false);
      const after = await allExits(url, who);
      assert.deepEqual(after, EVERY_GO, 'all go after a clean server check');
    });

    it('its wait is said as the server’s picture check, never as a file the app couldn’t trace', async () => {
      const who = as(mode);
      const file = { filename: 'Castcut_00044_.png', subfolder: '', type: 'output' };
      comfyFiles.set(file.filename, withText(png, 'made', 'unmarked-44'));
      m.owners.recordComfyJobOwner('job-unmarked-44', who.userId ?? '', { comfyUrl: COMFY });
      m.owners.recordComfyJobOutputs('job-unmarked-44', [file]);
      const url = view(file.filename);
      const said = async () => {
        m.held.resetAdultHeldRegisterCache();
        const refused = await m.egress.refuseUntracedWaitingShots([{ url }], { userId: who.userId }, 'film');
        assert.equal(refused?.status, 409, 'the film waits');
        return String(((await refused!.json()) as { error?: string }).error);
      };
      for (const message of [await said(), await said()]) {
        assert.match(message, /1 picture is waiting for the server’s picture check/);
        assert.doesNotMatch(message, /couldn’t tell where/);
      }
      // A file built in the page: the held answer says why as the server's check, too.
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (who.cookie) headers.cookie = who.cookie;
      const asked = await m.heldRoute.POST(
        new Request('http://castcut.test/api/adult-check/held', {
          method: 'POST',
          headers,
          body: JSON.stringify({ urls: [url] }),
        })
      );
      const answer = (await asked.json()) as { held?: { url: string; why?: string }[] };
      assert.equal(answer.held?.[0]?.why, 'waiting for the server’s picture check');
    });

    it('a file no one could be traced to keeps the untraced wording', async () => {
      const who = as(mode);
      const file = { filename: 'found_00045_.png', subfolder: '', type: 'output' };
      comfyFiles.set(file.filename, withText(png, 'found', 'untraced-45'));
      const url = view(file.filename);
      m.held.resetAdultHeldRegisterCache();
      const refused = await m.egress.refuseUntracedWaitingShots([{ url }], { userId: who.userId }, 'film');
      assert.equal(refused?.status, 409, 'the film waits');
      const message = String(((await refused!.json()) as { error?: string }).error);
      assert.match(message, /couldn’t tell where it came from/);
      assert.doesNotMatch(message, /server’s picture check/);
    });

    /** A job's output the app queued, in the Gallery unmarked (the page never checked it). */
    const madeUnmarked = async (who: Who, n: number, text: string, at: number) => {
      const file = { filename: `Castcut_${n}_.png`, subfolder: '', type: 'output' };
      comfyFiles.set(file.filename, withText(png, text, `bg-${n}`));
      m.owners.recordComfyJobOwner(`job-bg-${n}`, who.userId ?? '', { comfyUrl: COMFY });
      m.owners.recordComfyJobOutputs(`job-bg-${n}`, [file]);
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      upsertGalleryEntries(who.userId ?? '', [
        {
          id: `bg-${n}`,
          promptId: `job-bg-${n}`,
          prompt: 'a lighthouse',
          status: 'completed',
          queuedAt: at,
          completedAt: at,
          comfyUrl: COMFY,
          images: [file],
        } as never,
      ]);
      return view(file.filename);
    };

    it('the background picture check clears what waits, newest first; the next ZIP carries the clean one', async () => {
      const who = as(mode);
      const pass = await import('./background-picture-check-server');
      pass.resetPictureCheckPassForTests();
      const clean = await madeUnmarked(who, 51, 'made', 2000);
      const flagged = await madeUnmarked(who, 52, 'flag-me', 3000);
      const listed = await pass.listPictureCheckWaiting();
      assert.deepEqual(
        listed.map(item => item.entryId),
        ['bg-52', 'bg-51'],
        'newest first'
      );
      checkAnswer = carries('flag-me');
      assert.equal(await pass.startBackgroundPictureCheckPass(), true);
      await pass.pictureCheckPassGoing();
      assert.deepEqual(pass.backgroundPictureCheckStatus(), { state: 'done', checked: 2, total: 2 });
      assert.equal(
        pass.backgroundPictureCheckSummary(),
        'Pictures checked since the update: 2 of 2.'
      );
      m.held.resetAdultHeldRegisterCache();
      m.seal.resetAdultSealCaches();
      // No wait at its first way out: the background pass checked it already.
      const goes = await exits(clean, who);
      assert.equal(goes.zip, false, 'the ZIP carries the clean one');
      assert.equal(goes.film, false, 'the film too');
      // The flagged one: no verdict written, so it waits at its way out as before.
      const stays = await exits(flagged, who);
      assert.equal(stays.zip, true, 'the flagged one is still left out');
    });

    it('the background picture check waits while a run renders, then goes on', async () => {
      const who = as(mode);
      const pass = await import('./background-picture-check-server');
      pass.resetPictureCheckPassForTests();
      const url = await madeUnmarked(who, 53, 'made', 2000);
      checkAnswer = () => false;
      let rendering = true;
      const deps = {
        ...(await pass.serverPictureCheckPassDeps(await pass.listPictureCheckWaiting())),
        isRendering: () => rendering,
      };
      const done = new Set<string>();
      assert.equal(await pass.runPictureCheckPass(deps, done), 'waiting');
      assert.equal(pass.backgroundPictureCheckStatus().checked, 0, 'nothing read while a run renders');
      assert.equal(viewReads.get('Castcut_53_.png') ?? 0, 0, 'its file not even read');
      rendering = false;
      assert.equal(await pass.runPictureCheckPass(deps, done), 'done');
      assert.equal(pass.backgroundPictureCheckStatus().checked, 1);
      m.held.resetAdultHeldRegisterCache();
      m.seal.resetAdultSealCaches();
      assert.equal((await exits(url, who)).zip, false, 'then it goes');
    });

    it('the background picture check that can’t run leaves what waits held', async () => {
      const who = as(mode);
      const pass = await import('./background-picture-check-server');
      pass.resetPictureCheckPassForTests();
      const url = await madeUnmarked(who, 54, 'made', 2000);
      const deps = {
        ...(await pass.serverPictureCheckPassDeps(await pass.listPictureCheckWaiting())),
        classify: async () => ({ flag: 'unknown' as const, why: 'no model' }),
      };
      assert.equal(await pass.runPictureCheckPass(deps), 'done');
      m.held.resetAdultHeldRegisterCache();
      m.seal.resetAdultSealCaches();
      const first = await exits(url, who);
      assert.equal(first.zip, true, 'still waits at the ZIP');
      assert.equal(first.film, true, 'and the film');
    });

    it('its kept Gallery copy waits once too, then goes after a clean server check', async () => {
      const who = as(mode);
      const file = { filename: 'Castcut_00043_.png', subfolder: '', type: 'output' };
      comfyFiles.set(file.filename, withText(png, 'made', 'unmarked-43'));
      m.owners.recordComfyJobOwner('job-unmarked-43', who.userId ?? '', { comfyUrl: COMFY });
      m.owners.recordComfyJobOutputs('job-unmarked-43', [file]);
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      upsertGalleryEntries(who.userId ?? '', [
        {
          id: 'unmarked-43',
          promptId: 'job-unmarked-43',
          prompt: 'a lighthouse',
          status: 'completed',
          queuedAt: 1,
          comfyUrl: COMFY,
          images: [file],
        } as never,
      ]);
      const kept = await m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          },
          body: JSON.stringify({ galleryEntryId: 'unmarked-43', ...file, comfyUrl: COMFY }),
        })
      );
      assert.equal(kept.status, 200, await kept.clone().text());
      const copy = '/api/gallery/media/unmarked-43?variant=original';
      const first = await exits(copy, who, false);
      assert.equal(first.zip, true, 'ZIP waits');
      assert.equal(first.cloud, true, 'cloud send waits');
      await pictureCheckReads(() => false);
      const after = await exits(copy, who, false);
      assert.equal(after.zip, false, 'ZIP goes');
      assert.equal(after.cloud, false, 'cloud send goes');
    });
  });
}

/** What a page kept of a picture sent to it from the Gallery. */
type HandedOver = {
  /** The addresses its uploads and its kept copy named as their source. */
  uploadsFrom: (string | null)[];
  keptFrom: (string | null)[];
  /** The page's reference and original after it, and the picture it shows. */
  reference: { url: string; filename: string; isolated: boolean };
  original: { url: string; filename: string };
  shows: string;
};

/**
 * Send the Gallery's still to Story or Outfit: the page's own hook takes the hand-over, cuts it out
 * and saves it through the app's own routes.
 */
async function handOver(
  page: 'story' | 'outfit' | 'short',
  who: Who,
  cutOut = true,
  /** The server refuses this upload of the page's (0: the first) because of its source. */
  refused = -1
): Promise<HandedOver & { failed?: string }> {
  const [{ act, createElement, useState, useEffect }, handoff, { DEFAULT_ROLEPLAY_TOOL_CACHE }] =
    await Promise.all([
      import('react'),
      import('../gallery/handoff'),
      import('../play/settings'),
    ]);
  const uploadRoute = await import('../../app/api/comfyui/upload/route');
  const uploadsFrom: (string | null)[] = [];
  const keptFrom: (string | null)[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = ['window', 'document', 'fetch', 'IS_REACT_ACT_ENVIRONMENT', 'BroadcastChannel'].map(
    key => [key, Object.getOwnPropertyDescriptor(g, key)] as const
  );
  const store = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, String(value)),
      removeItem: (key: string) => void kept.delete(key),
      clear: () => kept.clear(),
      key: (index: number) => [...kept.keys()][index] ?? null,
      get length() {
        return kept.size;
      },
    };
  };
  const page_ = Object.assign(new EventTarget(), {
    localStorage: store(),
    sessionStorage: store(),
    location: { pathname: '/', search: '?from=gallery', href: 'http://localhost/?from=gallery' },
    history: { state: null, replaceState() {} },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: page_,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(page_, { window: page_, document: doc });
  const define = (key: string, value: unknown) =>
    Object.defineProperty(g, key, { configurable: true, writable: true, value });
  define('window', page_);
  define('document', doc);
  define('IS_REACT_ACT_ENVIRONMENT', true);
  define('BroadcastChannel', undefined);
  define('fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    const address = String(input);
    if (!address.startsWith('/')) return comfy(input, init);
    const url = new URL(address, 'http://castcut.test');
    const send = (run: (request: Request) => Promise<Response>) =>
      run(
        new Request(url, {
          method: init?.method,
          body: init?.body,
          headers: who.cookie ? { cookie: who.cookie } : {},
        })
      );
    if (url.pathname === '/api/comfyui/view') {
      return new Response(new Uint8Array(comfyFiles.get(url.searchParams.get('filename') ?? '')!), {
        headers: { 'content-type': 'image/png' },
      });
    }
    if (url.pathname === '/api/isolate-subject') {
      return new Response(new Uint8Array(withText(png, 'cut', page)), {
        headers: { 'content-type': 'image/png' },
      });
    }
    if (url.pathname === '/api/comfyui/upload') {
      uploadsFrom.push((init?.body as FormData).get('sourceUrl') as string | null);
      if (uploadsFrom.length - 1 === refused) {
        const { namedSourceRefusal } = await import('./named-source-server');
        return namedSourceRefusal('held');
      }
      return send(uploadRoute.POST);
    }
    if (url.pathname === '/api/gallery/media/persist') {
      keptFrom.push((init?.body as FormData).get('madeFromUrl') as string | null);
      return send(m.persist.POST);
    }
    return Response.json({ ok: true });
  }) as typeof fetch);
  const { createRoot } = await import('react-dom/client');
  let result: Omit<HandedOver, 'uploadsFrom' | 'keptFrom'> | null = null;
  let failed: string | null = null;
  type Plate = {
    referenceImageUrl?: string;
    referenceImageFilename?: string;
    referenceOriginalUrl?: string;
    referenceOriginalFilename?: string;
    referenceIsolated?: boolean;
  };
  const report = (tool: Plate, shows: string | null, busy: boolean) => {
    if (busy || !tool.referenceImageFilename) return;
    result = {
      reference: {
        url: tool.referenceImageUrl ?? '',
        filename: tool.referenceImageFilename,
        isolated: tool.referenceIsolated === true,
      },
      original: {
        url: tool.referenceOriginalUrl ?? '',
        filename: tool.referenceOriginalFilename ?? '',
      },
      shows: shows ?? '',
    };
  };
  const { useRoleplayReferenceImage } = await import('../../hooks/useRoleplayReferenceImage');
  const { useFittingRoomToolOrchestration } =
    await import('../../hooks/useFittingRoomToolOrchestration');
  function StoryPage() {
    const [toolSettings, setToolSettings] = useState({
      ...DEFAULT_ROLEPLAY_TOOL_CACHE,
      isolateSubject: cutOut,
    });
    const [story] = useState([]);
    const vm = useRoleplayReferenceImage({
      mounted: true,
      story,
      shared: { model: 'qwen-image-2.1-turbo' } as never,
      toolSettings,
      updateToolSettings: patch => setToolSettings(current => ({ ...current, ...patch })),
      setError: message => void (failed = message ?? failed),
    });
    useEffect(() => report(toolSettings, vm.displayReferenceUrl, vm.referenceUploading));
    return null;
  }
  function OutfitPage() {
    const vm = useFittingRoomToolOrchestration();
    useEffect(() => {
      failed = vm.error ?? failed;
      report(vm.toolSettings, vm.referencePreviewUrl, vm.referenceUploading);
    });
    return null;
  }
  const { useDayPlateIsolate } = await import('../../hooks/day-planner/useDayPlateIsolate');
  /** The Short's plate is the still itself (no hand-over): cut out as the page opens. */
  function ShortPage() {
    const [toolSettings, setToolSettings] = useState<Record<string, unknown>>({
      isolateSubject: cutOut,
    });
    const [basePlate] = useState({ imageUrl: view(STILL), filename: STILL });
    const update = (patch: object) => setToolSettings(current => ({ ...current, ...patch }));
    const vm = useDayPlateIsolate({
      mounted: true,
      model: 'qwen-image-2.1-turbo',
      basePlate: basePlate as never,
      toolSettings: toolSettings as never,
      updateToolSettings: update,
      updateSwitchesByHand: update,
      setError: message => void (failed = message ?? failed),
    });
    useEffect(() =>
      report(
        {
          referenceImageUrl: toolSettings.plateImageUrl as string | undefined,
          referenceImageFilename: toolSettings.plateImageFilename as string | undefined,
          referenceOriginalUrl: toolSettings.plateOriginalUrl as string | undefined,
          referenceOriginalFilename: toolSettings.plateOriginalFilename as string | undefined,
          referenceIsolated: toolSettings.referenceIsolated === true,
        },
        vm.platePreviewUrl,
        vm.isolateBusy
      )
    );
    return null;
  }
  const root = createRoot(
    Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: doc,
    }) as unknown as Element
  );
  try {
    const { resetBrowserStorageCache } = await import('../storage/browser-storage');
    const { invalidateSettingsCache } = await import('../settings/cache');
    resetBrowserStorageCache();
    invalidateSettingsCache();
    handoff.saveGalleryHandoff({
      source: 'gallery',
      galleryEntryId: 'entry-source',
      promptId: 'job-source',
      prompt: 'A picture from the Gallery',
      imageUrl: view(STILL),
      imageFilename: STILL,
      target: page === 'story' ? 'roleplay' : 'fitting',
      savedAt: Date.now(),
    });
    await act(async () => root.render(
        createElement({ story: StoryPage, outfit: OutfitPage, short: ShortPage }[page])
      ));
    const end = Date.now() + 20_000;
    while (!result && !failed) {
      if (Date.now() > end) assert.fail(`${page}: the picture never came`);
      await act(async () => {
        await new Promise(done => setTimeout(done, 5));
      });
    }
    if (refused < 0) assert.equal(failed, null);
    // Whatever would still follow the refusal.
    else for (let i = 0; i < 10; i += 1) await act(async () => new Promise(done => setTimeout(done, 5)));
  } finally {
    await act(async () => root.unmount());
    for (const [key, was] of saved) {
      if (was) Object.defineProperty(g, key, was);
      else delete g[key];
    }
  }
  return {
    ...(result as unknown as HandedOver),
    uploadsFrom,
    keptFrom,
    ...(failed ? { failed } : {}),
  };
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`A picture sent from the Gallery keeps its own address (${mode})`, () => {
    for (const page of ['story', 'outfit', 'short'] as const) {
      it(`${mode}: ${page}: the uploads and the kept copy name the still`, async () => {
        const who = as(mode);
        const made = await handOver(page, who);
        assert.equal(made.reference.isolated, true);
        // Story and Short show the cut-out itself, Outfit its kept copy.
        assert.match(
          made.shows,
          page !== 'outfit' ? /^blob:/ : /^\/api\/gallery\/media\/session-plate-fitting\?/
        );
        assert.deepEqual(made.keptFrom, [view(STILL)]);
        assert.deepEqual(made.uploadsFrom, [view(STILL), view(STILL)]);
        assert.equal(made.original.url, view(STILL));
      });

      for (const [at, which] of ['the picture', 'its cut-out'].entries()) {
        it(`${mode}: ${page}: ${which} refused because of its source: nothing is kept, and it says why`, async () => {
          const made = await handOver(page, as(mode), true, at);
          assert.match(made.failed!, /^This picture can't be used: [^.]*\.$/);
          assert.equal(made.reference, undefined, 'the page took no new plate');
          assert.deepEqual(made.keptFrom, []);
          assert.equal(made.uploadsFrom.length, at + 1);
        });
      }

      if (page === 'story') {
        it(`${mode}: ${page}: not cut out, the kept copy is shown and names the still`, async () => {
          const who = as(mode);
          const made = await handOver(page, who, false);
          assert.equal(made.reference.isolated, false);
          assert.match(made.shows, /^\/api\/gallery\/media\/session-plate-/);
          assert.deepEqual(made.keptFrom, [view(STILL)]);
        });
      }

      for (const [name, address] of [
        ['shared address', (made: HandedOver) => made.reference.url],
        ['file name', (made: HandedOver) => view(made.reference.filename, 'input')],
      ] as const) {
        it(`${mode}: ${page}: the cut-out follows the still, by its ${name}`, async () => {
          const who = as(mode);
          const made = await handOver(page, who);
          const url = address(made);
          const kept = name === 'file name';
          await exits(url, who, kept);
          await pictureCheckReads(() => false);
          assert.deepEqual(await exits(url, who, kept), ALL_GO, 'its own check is clean');
          holdSource(who, STILL, 'withheld');
          assert.deepEqual(await exits(url, who, kept), ALL_STAY, 'the still withheld');
        });
      }
    }
  });
}

describe('job sources as stored', () => {
  it('a job kept in the old shared list is still linked; a row that won’t read links nothing and throws', async () => {
    as('sign-in off');
    const { writeKv } = await import('../sqlite/kv');
    // As an earlier release wrote it: one shared list, sha256 required.
    writeKv('global', m.held.ADULT_JOB_SOURCES_KEY, {
      v: 1,
      jobs: { 'old-job': { o: '', s: [{ url: view(STILL), sha256: 'a'.repeat(64) }], t: 1 } },
    });
    m.held.resetAdultHeldRegisterCache();
    const out = { filename: 'old_00001_.png', subfolder: '', type: 'output' };
    assert.equal(m.held.linkAdultJobOutputs('old-job', [out]), true);
    assert.equal(m.held.adultFileLinkedInAny([null], out), true);
    // A job's own row that won't decode: not read as "no sources".
    writeKv('global', `${m.held.ADULT_JOB_SOURCES_KEY}:bad-job`, { o: '', s: 'nope' });
    assert.throws(() => m.held.linkAdultJobOutputs('bad-job', [out]), /adult|register|read/i);
    assert.equal(m.held.linkAdultJobOutputs('no-such-job', [out]), false);
    // A new job is kept in its own row: the old shared list is read only, never written again.
    const { readKv } = await import('../sqlite/kv');
    const before = JSON.stringify(readKv('global', m.held.ADULT_JOB_SOURCES_KEY));
    m.held.recordAdultJobSources('new-job', '', [{ url: view(STILL), sha256: 'b'.repeat(64) }]);
    m.held.linkAdultJobOutputs('new-job', [{ ...out, filename: 'new_00001_.png' }]);
    assert.equal(JSON.stringify(readKv('global', m.held.ADULT_JOB_SOURCES_KEY)), before);
    assert.ok(readKv('global', `${m.held.ADULT_JOB_SOURCES_KEY}:new-job`));
  });
});

/** The upload route's answer, whatever it is (uploadPageMade expects it to take the file). */
async function askUpload(who: Who, name: string, bytes: Buffer, sourceUrl: string) {
  const { POST } = await import('../../app/api/comfyui/upload/route');
  const form = new FormData();
  form.append('image', new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
  form.append('comfyUrl', COMFY);
  form.append('sourceUrl', sourceUrl);
  const files = comfyFiles.size;
  const answer = await runAs(who, () =>
    POST(
      new Request('http://castcut.test/api/comfyui/upload', {
        method: 'POST',
        body: form,
        ...(who.cookie ? { headers: { cookie: who.cookie } } : {}),
      })
    )
  );
  const body = (await answer.json()) as { name?: string; error?: string; sourceRefused?: string };
  return { status: answer.status, body, written: comfyFiles.size - files };
}

/** The made file's own picture check reads clean; which ways out refuse it then? */
async function exitsWhenItReadsClean(made: string, who: Who) {
  await allExits(made, who);
  await pictureCheckReads(() => false);
  await allExits(made, who);
  await m.untraced.untracedChecksIdle();
  return allExits(made, who);
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`A source that can't be read, linked or found (${mode})`, () => {
    const MINE = 'gallery-take.png';
    const LOAD = generationGraph({
      '5': { class_type: 'LoadImage', inputs: { image: '{{INPUT_IMAGE}}' } },
    });
    const user = () => {
      const who = as(mode);
      comfyFiles.set(MINE, withText(png, 'take', '1'));
      m.owners.recordComfyFileOwner(
        { filename: MINE, subfolder: '', type: 'output' },
        who.userId ?? '',
        'output'
      );
      return who;
    };

    it(`${mode}: the adult record can't be read: an upload naming the app's picture is refused, whoever's it is`, async () => {
      const who = user();
      m.db
        .getStudioDb()
        .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
        .run(
          who.userId ? `user:${who.userId}` : 'global',
          m.held.ADULT_LINKS_KEY,
          '{not json',
          Date.now()
        );
      m.held.resetAdultHeldRegisterCache();
      for (const source of [view(MINE), view('no-such-file.png')]) {
        const answer = await askUpload(who, 'x.png', withText(png, 'x', '1'), source);
        assert.equal(answer.status, 503, JSON.stringify(answer.body));
        assert.equal(answer.body.sourceRefused, 'unchecked');
        assert.match(answer.body.error ?? '', /Try again/);
        assert.equal(answer.written, 0);
      }
    });

    it(`${mode}: the link can't be written: refused, and the file gets the full check`, async () => {
      const who = user();
      m.db.getStudioDb().exec(
        `CREATE TRIGGER no_links BEFORE INSERT ON kv WHEN NEW.key = '${m.held.ADULT_LINKS_KEY}'
         BEGIN SELECT RAISE(ABORT, 'no room'); END`
      );
      const answer = await askUpload(who, 'x.png', withText(png, 'x', '2'), view(MINE));
      m.db.getStudioDb().exec('DROP TRIGGER no_links');
      assert.equal(answer.status, 503, JSON.stringify(answer.body));
      assert.equal(answer.body.sourceRefused, 'unchecked');
      assert.equal(answer.body.name, undefined);
      const left = [...comfyFiles.keys()].find(name => name.startsWith('x-'))!;
      assert.deepEqual(await exitsWhenItReadsClean(view(left, 'input'), who), EVERY_STAY);
    });

    it(`${mode}: this user's take whose file is gone: taken, linked by its address, and a clean picture read alone doesn't let the copy or its still go`, async () => {
      const who = user();
      comfyFiles.delete(MINE);
      const name = await uploadPageMade(who, 'plate.png', withText(png, 'plate', '4'), view(MINE));
      const made = await generate(who, LOAD, name);
      const url = view(name, 'input');
      assert.deepEqual(await exitsWhenItReadsClean(url, who), EVERY_STAY, 'the copy');
      assert.deepEqual(await allExits(made, who), EVERY_STAY, 'its still');
      m.held.recordAdultHeldFile(
        who.userId,
        'entry-source',
        { file: { filename: MINE, subfolder: '', type: 'output' } },
        'withheld'
      );
      assert.equal(m.heldServer.adultHeldIndexFor(who.userId).heldBy({ url })?.state, 'withheld');
    });

    it(`${mode}: a source that is not this user's answers as one that doesn't exist`, async () => {
      const who = user();
      if (mode === 'sign-in on') {
        signIn('bob');
        comfyFiles.set('bobs.png', withText(png, 'bobs', '1'));
        m.owners.recordComfyFileOwner(
          { filename: 'bobs.png', subfolder: '', type: 'output' },
          'bob',
          'output'
        );
        holdSource({ userId: 'bob' }, 'bobs.png', 'withheld');
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        upsertGalleryEntries('bob', [
          { id: 'bobs-take', promptId: 'p', prompt: '', status: 'completed', queuedAt: 1, comfyUrl: COMFY, images: [] } as never,
        ]);
      }
      const names =
        mode === 'sign-in on'
          ? [view('bobs.png'), '/api/gallery/media/bobs-take', view('none.png'), '/api/gallery/media/none']
          : ['/api/gallery/media/none', 'http://10.1.2.3/a.png'];
      const bytes = withText(png, 'unlinked', '1');
      // The app itself, for a kept picture it reads over HTTP: it has none of these.
      const { createServer } = await import('node:http');
      const app = createServer((_, res) => res.writeHead(404).end());
      await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
      process.env.PROMPT_API_URL = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
      const answers = [];
      for (const source of names) {
        const { status, body } = await askUpload(who, 'x.png', bytes, source);
        const { reused: _, ...rest } = body as Record<string, unknown>;
        answers.push(JSON.stringify([status, rest]));
      }
      await new Promise(done => app.close(done));
      assert.match(answers[0]!, /^\[200,/);
      assert.equal(new Set(answers).size, 1, answers.join('\n'));
      const name = (JSON.parse(answers[0]!) as [number, { name: string }])[1].name;
      assert.equal(m.held.adultFileLinkedInAny([who.userId], { filename: name, subfolder: '', type: 'input' }), false);
      assert.deepEqual(await exitsWhenItReadsClean(view(name, 'input'), who), EVERY_GO, 'its own check');
    });

    it(`${mode}: a source neither read nor held: the job is not sent; one with a hold on its name is, and stays`, async () => {
      const who = user();
      const lost = { filename: 'lost.png', subfolder: '', type: 'input' };
      m.owners.recordComfyFileOwner(lost, who.userId ?? '', 'upload');
      const before = jobs;
      const queued = await runAs(who, () => queueGeneration('lost.png'));
      assert.equal(queued.ok, false);
      assert.match(queued.error ?? '', /not sent: this ComfyUI doesn't have the picture/);
      await assert.rejects(
        runUtility(who, utilityGraph('lost.png')),
        /not sent: this ComfyUI doesn't have the picture/
      );
      assert.equal(jobs, before, 'nothing reached ComfyUI');
      m.held.recordAdultHeldFile(who.userId, 'entry-lost', { file: lost }, 'withheld');
      m.held.resetAdultHeldRegisterCache();
      const made = await generate(who, LOAD, 'lost.png');
      assert.deepEqual(await exitsWhenItReadsClean(made, who), EVERY_STAY);
    });

    it(`${mode}: an own address that is no picture's and can't be read: the copy gets the full check`, async () => {
      const who = user();
      const { createServer } = await import('node:http');
      const app = createServer((_, res) => res.writeHead(404).end());
      await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
      process.env.PROMPT_API_URL = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
      const sources = ['/api/no-such-route/one', 'http://castcut.test/api/no-such-route/two'];
      for (const [index, source] of sources.entries()) {
        const { status, body } = await askUpload(
          who,
          'x.png',
          withText(png, 'x', `own ${index}`),
          source
        );
        assert.equal(status, 200, JSON.stringify(body));
        const url = view(body.name!, 'input');
        assert.deepEqual(await exitsWhenItReadsClean(url, who), EVERY_STAY, source);
      }
      await new Promise(done => app.close(done));
    });

    it(`${mode}: a source on another ComfyUI than the job's: known by what the app wrote, or the job says why it isn't sent`, async () => {
      const who = user();
      const SECOND = 'http://127.0.0.1:8189';
      process.env.COMFYUI_POOL = `${COMFY},${SECOND}`;
      const asked: string[] = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== SECOND) return comfy(input, init);
        asked.push(url.pathname);
        // It has none of the first one's input files.
        if (url.pathname === '/view' && url.searchParams.get('type') === 'input') {
          return new Response(null, { status: 404 });
        }
        return comfy(`${COMFY}${url.pathname}${url.search}`, init);
      }) as typeof fetch;
      const { runComfyUtilityGraph } = await import('../comfyui/comfy-utility-graph-server');
      const onSecond = (image: string) =>
        runAs(who, () =>
          runComfyUtilityGraph<{ filename: string }>({
            baseUrl: SECOND,
            label: 'utility-test',
            prompt: utilityGraph(image),
            timeoutMs: 5000,
            read: entry =>
              Object.values(entry.outputs ?? {}).flatMap(
                out => (out as { images?: { filename: string }[] }).images ?? []
              )[0],
          })
        );
      const mine = withText(png, 'two hosts', '1');
      comfyFiles.set(MINE, mine);
      const { body } = await askUpload(who, 'copy.png', mine, view(MINE));
      const made = await onSecond(body.name!);
      holdSource(who, MINE, 'withheld');
      assert.deepEqual(
        await exitsWhenItReadsClean(view(made.result!.filename), who),
        EVERY_STAY,
        'its result follows the source'
      );
      const other = { filename: 'only-there.png', subfolder: '', type: 'input' };
      comfyFiles.set(other.filename, withText(png, 'two hosts', '2'));
      m.owners.recordComfyFileOwner(other, who.userId ?? '', 'upload');
      asked.length = 0;
      await assert.rejects(onSecond(other.filename), /this ComfyUI doesn't have the picture/);
      assert.equal(asked.includes('/prompt'), false, 'nothing reached ComfyUI');
      delete process.env.COMFYUI_POOL;
    });

  });
}
