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

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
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
const graphs = new Map<string, { prefix: string; nodes: string[] }>();
let jobs = 0;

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
    const bytes = comfyFiles.get(url.searchParams.get('filename') ?? '');
    if (!bytes) return none;
    const type = url.searchParams.get('filename')?.endsWith('.mp4') ? 'video/mp4' : 'image/png';
    return method === 'HEAD'
      ? new Response(null, { headers: { 'content-length': String(bytes.length) } })
      : new Response(new Uint8Array(bytes), { headers: { 'content-type': type } });
  }
  if (url.pathname === '/upload/image') {
    const file = (init?.body as FormData).get('image') as File;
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
    const id = `job-${jobs}`;
    const prompt = JSON.parse(String(init?.body ?? '{}')).prompt as Record<
      string,
      { class_type?: string; inputs?: { filename_prefix?: string } }
    >;
    const prefix =
      Object.values(prompt).find(node => /^Save(Image|Video)$/.test(node.class_type ?? ''))
        ?.inputs?.filename_prefix ?? 'Castcut';
    graphs.set(id, { prefix, nodes: Object.keys(prompt) });
    return Response.json({ prompt_id: id, number: jobs });
  }
  if (url.pathname.startsWith('/history/')) {
    const id = url.pathname.split('/').pop()!;
    const job = graphs.get(id);
    if (!job) return Response.json({});
    const video = /phantom/.test(job.prefix);
    const filename = `${job.prefix}_${String(Number(id.slice(4))).padStart(5, '0')}_.${video ? 'mp4' : 'png'}`;
    made += 1;
    if (!comfyFiles.has(filename)) comfyFiles.set(filename, withText(png, 'made', String(made)));
    const saved = { images: [{ filename, subfolder: '', type: 'output' }] };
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
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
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
    m.heldServer.refuseHeldZipDownload(who.userId, {
      entries: [{ entryId: 'zip-take', urls: [url] }],
    }) !== null;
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
  if (options.selfChecked) {
    // Its bytes came from the page: it waits for its own picture check, the source let go or not.
    if (!checkAnswer) {
      assert.deepEqual(await exits(made, who), ALL_STAY, 'source let go, own check not yet');
    } else {
      await exits(made, who);
    }
    await pictureCheckReads(() => false);
  }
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
      for (const name of staged) await followsSource(view(name, 'input'), who, STILL);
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

    it(`${mode}: an owned file no tool made goes as before`, async () => {
      const who = as(mode);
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
