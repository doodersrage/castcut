/**
 * What the copies-of-held-pictures tests share: a stand-in ComfyUI, a picture check that answers as
 * told, one user (sign-in off or on), a Gallery take of theirs and its hold, the three places that
 * send a graph (the queue, the utility runner, the run watcher), and every way out of the app. The
 * server's own code does the rest. Made-up pictures only; no request leaves the test.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

export const COMFY = 'http://127.0.0.1:8188';
export const MODES = ['sign-in off', 'sign-in on'] as const;
export type Mode = (typeof MODES)[number];
export type Who = { userId: string | null; cookie?: string };
/** The Gallery take every row is about. */
export const TAKE = 'a-take.png';

const ENV_KEYS = [
  'DIFFUSERS_API_URL',
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
  'PROMPT_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;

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

async function load() {
  return {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    access: await import('../comfyui/file-access-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    held: await import('../sqlite/adult-held'),
    release: await import('./server-release-test-helper'),
    verdicts: await import('./server-verdict-server'),
    frames: await import('./clip-frame-gate-server'),
    heldServer: await import('../gallery/adult-held-server'),
    check: await import('../gallery/adult-check'),
    seal: await import('../gallery/adult-seal-server'),
    gallery: await import('../sqlite/gallery'),
    egress: await import('./untraced-egress-server'),
    untraced: await import('./untraced-file-check-server'),
    shots: await import('../video/shot-fetch'),
    ownerCtx: await import('../comfyui/file-owner-server'),
    inputs: await import('../comfyui/comfy-input-upload-server'),
    status: await import('../comfyui/status'),
    client: await import('../comfyui/client'),
    utility: await import('../comfyui/comfy-utility-graph-server'),
    watcher: await import('../server/run-watcher-server'),
    submitted: await import('../sqlite/submitted-graphs'),
    watchJobs: await import('../sqlite/run-watch-jobs'),
    heldRoute: await import('../../app/api/adult-check/held/route'),
    persist: await import('../../app/api/gallery/media/persist/route'),
    upload: await import('../../app/api/comfyui/upload/route'),
    backup: await import('../../app/api/storage/media-backup/route'),
  };
}
let m: Awaited<ReturnType<typeof load>>;
let plain: Buffer;
/** ownCheckAsksTheSame was called in this test. */
let oneModel = false;
let tempDir = '';
/** The stand-in ComfyUI's files, by name. */
export let comfyFiles = new Map<string, Buffer>();
/** When ComfyUI wrote a file, where a row says (else long ago). */
export const fileTimes = new Map<string, number>();
/** A file ComfyUI lists for a job: one it saved, or any by its folder. */
export type Listed = string | { filename: string; subfolder: string; type: string };
/** What ComfyUI's history says of a job, for one a test names: its files, and when it ended. */
export const histories = new Map<string, { files: Listed[]; endedAt: number }>();
/** More ComfyUIs that answer as the stand-in does, by host. */
export const otherComfys = new Set<string>();
/** Files the stand-in can't be asked for, the next time. */
export const failsOnce = new Set<string>();
/** Graphs it was sent, by job id. */
export const graphs = new Map<string, Record<string, { inputs?: Record<string, unknown> }>>();
let jobs = 0;
/** How the picture check answers (null: not yet), and the reads waiting for it. */
let checkAnswer: ((bytes: Uint8Array) => boolean) | null = null;
let waitingReads: Array<() => void> = [];

/** A small picture whose bytes carry `text`: another text, another content. */
export const picture = (text: string): Buffer => withText(plain, 'made-up', text);
export const carries = (text: string) => (bytes: Uint8Array) => Buffer.from(bytes).includes(text);

/** A PNG with one text chunk after its header, as ComfyUI saves its graph. */
export function withText(bytes: Buffer, key: string, text: string): Buffer {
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

async function comfy(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const none = new Response('nope', { status: 404 });
  if (url.host !== new URL(COMFY).host && !otherComfys.has(url.host)) return none;
  // The stand-in Diffusers engine keeps its files with ComfyUI's.
  if (url.pathname === '/view' || url.pathname === '/v1/view') {
    const name = url.searchParams.get('filename') ?? '';
    // ComfyUI fails on this file, once.
    if (failsOnce.delete(name)) throw new TypeError('fetch failed');
    const bytes = comfyFiles.get(name);
    if (!bytes) return none;
    return init?.method === 'HEAD'
      ? new Response(null, { headers: { 'content-length': String(bytes.length) } })
      : new Response(new Uint8Array(bytes), {
          headers: {
            'content-type': 'image/png',
            'last-modified': new Date(
              fileTimes.get(url.searchParams.get('filename')!) ?? 0
            ).toUTCString(),
          },
        });
  }
  if (url.pathname === '/upload/image') {
    const file = (init?.body as FormData).get('image') as File;
    comfyFiles.set(file.name, Buffer.from(await file.arrayBuffer()));
    return Response.json({ name: file.name, subfolder: '', type: 'input' });
  }
  if (url.pathname.startsWith('/models/')) return Response.json([]);
  if (url.pathname.startsWith('/object_info')) {
    const name = url.pathname.split('/').pop()!;
    return Response.json({ [name]: { input: { required: {} } } });
  }
  if (url.pathname === '/prompt') {
    jobs += 1;
    const body = JSON.parse(String(init?.body ?? '{}'));
    const id = typeof body.prompt_id === 'string' ? body.prompt_id : `job-${jobs}`;
    graphs.set(id, body.prompt);
    comfyFiles.set(`made_${id}.png`, picture(`result ${jobs}`));
    return Response.json({ prompt_id: id, number: jobs });
  }
  if (url.pathname.startsWith('/history/')) {
    const id = decodeURIComponent(url.pathname.split('/').pop()!);
    const told = histories.get(id);
    if (told) {
      const images = told.files.map(file =>
        typeof file === 'string' ? { filename: file, subfolder: '', type: 'output' } : file
      );
      const messages = [['execution_success', { prompt_id: id, timestamp: told.endedAt }]];
      return Response.json({
        [id]: {
          status: { completed: true, status_str: 'success', messages },
          outputs: { '9': { images } },
        },
      });
    }
    if (!graphs.has(id)) return Response.json({});
    return Response.json({
      [id]: {
        status: { completed: true, status_str: 'success', messages: [] },
        outputs: {
          '9': { images: [{ filename: `made_${id}.png`, subfolder: '', type: 'output' }] },
        },
      },
    });
  }
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  if (url.pathname === '/free') return Response.json({});
  return none;
}

export function forgetMemos() {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}
function reset() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  forgetMemos();
}

/** For a test file with its own stand-in ComfyUI, that only asks the ways out (leavesBy). */
export async function loadExits(): Promise<void> {
  m ??= await load();
}

/** Call once at the top of a test file. */
export function setUpExits(): void {
  before(async () => {
    m = await load();
    plain = await sharp({
      create: { width: 256, height: 256, channels: 3, background: '#887766' },
    })
      .png()
      .toBuffer();
  });
  after(() => m.db.closeStudioDb());
  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-held-copies-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = COMFY;
    process.env.DIFFUSERS_API_URL = COMFY;
    // The app's own address: nothing listens there, so no test asks an app that runs here.
    process.env.PROMPT_API_URL = 'http://127.0.0.1:1';
    process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
    comfyFiles = new Map([[TAKE, picture('the take')]]);
    graphs.clear();
    histories.clear();
    otherComfys.clear();
    fileTimes.clear();
    globalThis.fetch = comfy as typeof fetch;
    reset();
    m.inputs.forgetKnownComfyInputs();
    checkAnswer = null;
    oneModel = false;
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
      // The full check says as the read does: a flagged picture gets a plain "no" (withheld).
      ask: async image => {
        const same = oneModel && m.verdicts.serverGateAskForTests();
        if (same) return same({ imageDataUrl: image, clothed: true }) as never;
        const clean = checkAnswer && !checkAnswer(Buffer.from(image.split(',')[1]!, 'base64'));
        return {
          available: true,
          reply: clean
            ? { answer: 'yes', confidence: 90, people: 1, youngestAge: 35, bare: 'no' }
            : { answer: 'no', confidence: 90, people: 1, youngestAge: 15 },
        } as never;
      },
      askClip: async () => null,
      passes: said =>
        oneModel
          ? m.frames.frameReplyPasses(said)
          : (said as { answer?: string } | null)?.answer === 'yes',
      log: () => undefined,
    });
  });
  afterEach(async () => {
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
}

export function signIn(id: string): string {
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

/** Sign-in off or on: the one user, whose take TAKE is. */
export function userOf(mode: Mode): Who {
  process.env.PROMPT_AUTH_ENABLED = mode === 'sign-in on' ? 'true' : 'false';
  m.auth.invalidateAuthStoreCache();
  const who: Who =
    mode === 'sign-in on' ? { userId: 'alice', cookie: signIn('alice') } : { userId: null };
  m.owners.recordComfyFileOwner(
    { filename: TAKE, subfolder: '', type: 'output' },
    who.userId ?? '',
    'output',
    { promptId: 'job-of-the-take' }
  );
  return who;
}
const cookieOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});

/** The file's own full check gets the answers of the stand-in the other checks ask: one model. */
export function ownCheckAsksTheSame(): void {
  oneModel = true;
}

/** The picture check answers from now on: `flagged` pictures are withheld, the rest are clean. */
export async function pictureCheckAnswers(
  flagged: (bytes: Uint8Array) => boolean = () => false
): Promise<void> {
  checkAnswer = flagged;
  for (const answer of waitingReads.splice(0)) answer();
  await m.untraced.untracedChecksIdle();
  forgetMemos();
}

/**
 * The take is withheld, as the page's push records it; not `sealed`: no content hash with it. A
 * text for `sealed` is the hash the page says it has, whatever its bytes are.
 * `files`: its pictures, when it has several.
 */
export function withholdTake(
  who: Who,
  sealed: boolean | string,
  files: readonly string[] = [TAKE],
  state: 'withheld' | 'pending' | 'passed' = 'withheld'
): void {
  const sha256 =
    typeof sealed === 'string'
      ? sealed
      : createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
  m.gallery.upsertGalleryEntries(
    who.userId ?? '',
    m.check.galleryEntriesForSync([
      {
        id: 'the-take',
        promptId: 'job-of-the-take',
        prompt: 'a portrait',
        status: 'completed',
        queuedAt: 1,
        completedAt: 2,
        comfyUrl: COMFY,
        images: files.map(filename => ({ filename, subfolder: '', type: 'output' })),
        adultCheck: { state, at: 1, ...(sealed ? { sha256 } : {}) },
      } as never,
    ]) as never
  );
  forgetMemos();
}

/** The page's seal round for one take, naming these files as its own. */
export async function sealRound(
  who: Who,
  id = 'the-take',
  ...files: string[]
): Promise<Record<string, unknown>> {
  if (!files.length) files = [TAKE];
  const { POST } = await import('../../app/api/adult-check/seal/route');
  const answer = await POST(
    new Request('http://castcut.test/api/adult-check/seal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...cookieOf(who) },
      body: JSON.stringify({
        items: [
          {
            id,
            status: 'completed',
            completedAt: 2,
            comfyUrl: COMFY,
            adultCheck: { state: 'withheld', at: 1 },
            images: files.map(filename => ({ filename, subfolder: '', type: 'output' })),
          },
        ],
      }),
    })
  );
  if (!answer.ok) throw new Error(`the seal round answered ${answer.status}`);
  return ((await answer.json()) as { results: Record<string, unknown> }).results;
}

/** The content hash on the take's hold. */
export const holdHash = (who: Who): string | undefined =>
  m.held.readAdultHeldRegister(who.userId).entries['the-take']?.h;

/** A second picture of the take: this user's file, as the first. */
export function addSecond(who: Who, filename: string): void {
  comfyFiles.set(filename, picture('its second picture'));
  m.owners.recordComfyFileOwner(
    { filename, subfolder: '', type: 'output' },
    who.userId ?? '',
    'output',
    { promptId: 'job-of-the-take' }
  );
}

/** The Gallery keeps a picture of the take: the bytes of its small copy. */
export async function keepSmall(who: Who, filename: string, index: number): Promise<Buffer> {
  const { persistGalleryThumbFile } = await import('../gallery/media-store');
  const buffer = await sharp(comfyFiles.get(filename)!)
    .resize(64 + index)
    .webp()
    .toBuffer();
  persistGalleryThumbFile({ userId: who.userId, entryId: 'the-take', index, buffer });
  return buffer;
}

/** The take is let go in its owner's list, as the server's release does. */
export function letGo(who: Who): void {
  // Its row passes too, as the server's own check leaves it (written here, so nothing is asked).
  const owner = who.userId ?? '';
  const where = "WHERE owner = ? AND id = 'the-take'";
  const db = m.db.getStudioDb();
  const stored = db.prepare(`SELECT json FROM gallery_entries ${where}`).get(owner) as
    { json: string } | undefined;
  if (stored) {
    const row = m.db.decodeJson<Record<string, unknown>>(stored.json);
    const passed = m.db.encodeJson({ ...row, adultCheck: { state: 'passed', at: 2 } });
    db.prepare(`UPDATE gallery_entries SET json = ? ${where}`).run(passed, owner);
    m.held.noteGalleryRowsChanged();
    m.release.serverConfirmed(owner, 'the-take');
    // The server's own check keeps its answer about each of the take's pictures too.
    const keys = (row.adultMediaKeys ?? []) as string[];
    for (const [filename, bytes] of comfyFiles) {
      const file = { filename, subfolder: '', type: 'output' };
      if (!keys.includes(m.check.adultFileKey(file) ?? '')) continue;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const why = 'the adult check passed it, ages read';
      m.verdicts.writeGateVerdict(
        m.verdicts.gateFileKey(file)!,
        sha256,
        'clear',
        ['age', 'bare'],
        why
      );
    }
  }
  m.held.liftAdultHolds(who.userId, ['the-take'], m.held.readAdultHeldRegister(who.userId));
  forgetMemos();
}

/** What the app's own picture route answers this user, in full or as a thumbnail. */
export async function shown(who: Who, url: string, small = false): Promise<Response> {
  forgetMemos();
  const { GET } = await import('../../app/api/comfyui/view/route');
  return GET(
    new Request(`http://castcut.test${url}${small ? '&w=256' : ''}`, { headers: cookieOf(who) })
  );
}

/** POST /api/comfyui/upload as the page does, naming what the picture was made from or not. */
export async function tryUpload(
  who: Who,
  name: string,
  bytes: Buffer,
  sourceUrl?: string
): Promise<{ status: number; name?: string; error?: string }> {
  const form = new FormData();
  form.append('image', new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
  form.append('comfyUrl', COMFY);
  if (sourceUrl) form.append('sourceUrl', sourceUrl);
  const answer = await asWork(who, () =>
    m.upload.POST(
      new Request('http://castcut.test/api/comfyui/upload', {
        method: 'POST',
        body: form,
        headers: cookieOf(who),
      })
    )
  );
  return { status: answer.status, ...((await answer.json()) as { name?: string; error?: string }) };
}
export async function upload(
  who: Who,
  name: string,
  bytes: Buffer,
  sourceUrl?: string
): Promise<string> {
  const answer = await tryUpload(who, name, bytes, sourceUrl);
  assert.equal(answer.status, 200, JSON.stringify(answer));
  return answer.name!;
}

function asWork<T>(who: Who, work: () => Promise<T>): Promise<T> {
  return m.ownerCtx.runAsComfyOwner(who.userId ?? '', work);
}

/** A result: its address, its file and its job. */
export type Made = {
  url: string;
  image: { filename: string; subfolder: string; type: string };
  promptId: string;
};
const madeBy = (promptId: string): Made => {
  const image = { filename: `made_${promptId}.png`, subfolder: '', type: 'output' };
  return { url: view(image.filename), image, promptId };
};
const loadAndSave = (image: string) => ({
  '5': { class_type: 'LoadImage', inputs: { image } },
  '9': { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'made' } },
});

/**
 * The places that send a graph. Each queues one that loads `image`, runs `whenSent` between the
 * send and the result, and reads the result. Null: it sent nothing.
 */
export type Sender = (who: Who, image: string, whenSent?: () => void) => Promise<Made | null>;
async function landed(who: Who, promptId: string): Promise<Made> {
  const status = await asWork(who, () =>
    m.status.getComfyUiPromptStatus(promptId, { apiUrl: COMFY })
  );
  assert.equal(status.status, 'completed');
  forgetMemos();
  return madeBy(promptId);
}
export const SENDERS: Record<'the queue' | 'a utility graph' | 'the run watcher', Sender> = {
  'the queue': async (who, image, whenSent) => {
    const before = graphs.size;
    const queued = await asWork(who, () =>
      m.client.queuePromptToComfyUi(
        {
          prompt: 'A woman at a table.',
          model: 'qwen-image-edit-2511',
          params: { inputImageFilename: image },
        },
        {
          apiUrl: COMFY,
          workflowJson: JSON.stringify({
            '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } },
            '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['1', 1] } },
            ...loadAndSave('{{INPUT_IMAGE}}'),
          }),
        },
        { preflight: false }
      )
    );
    if (!queued.ok) {
      assert.equal(graphs.size, before, `refused, and nothing was sent: ${queued.error}`);
      return null;
    }
    whenSent?.();
    return landed(who, queued.promptId!);
  },
  'a utility graph': async (who, image, whenSent) => {
    const before = graphs.size;
    let promptId = '';
    try {
      await asWork(who, () =>
        m.utility.runComfyUtilityGraph({
          baseUrl: COMFY,
          label: 'utility-test',
          prompt: loadAndSave(image),
          timeoutMs: 5000,
          onQueued: id => {
            promptId = id;
            whenSent?.();
          },
          read: entry => Object.values(entry.outputs ?? {})[0],
        })
      );
    } catch (error) {
      if (promptId) throw error;
      assert.equal(graphs.size, before, `refused, and nothing was sent: ${String(error)}`);
      return null;
    }
    forgetMemos();
    return madeBy(promptId);
  },
  'the run watcher': async (who, image, whenSent) => {
    const before = graphs.size;
    // A job ComfyUI lost, sent before: the watcher queues it again from its graph.
    m.submitted.recordSubmittedGraph({
      promptId: 'lost-job',
      comfyUrl: COMFY,
      model: 'm',
      graph: loadAndSave(image),
    });
    m.watchJobs.markJobSeen('lost-job', { comfyUrl: COMFY });
    await m.ownerCtx.noteQueuedComfyJob('lost-job', COMFY, who.userId ?? '');
    const next = await m.watcher.requeueLostJob('lost-job', {
      runId: 'a-run',
      sceneId: 'a-scene',
      scope: who.userId ? `user:${who.userId}` : 'global',
    });
    if (!next) {
      assert.equal(graphs.size, before, 'not queued again, and nothing was sent');
      return null;
    }
    whenSent?.();
    return landed(who, next);
  },
};

/** The file a job's graph loads. */
export const loadedBy = (made: Made): unknown =>
  Object.values(graphs.get(made.promptId) ?? {}).find(
    node => (node as { class_type?: string }).class_type === 'LoadImage'
  )?.inputs?.image;

/** The Pictures backup, or a Cast bundle, made and downloaded by its own route: the archive. */
export async function archive(who: Who, body: Record<string, unknown>): Promise<string> {
  const asked = await m.backup.POST(
    new Request('http://castcut.test/api/storage/media-backup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...cookieOf(who) },
      body: JSON.stringify(body),
    })
  );
  const { url } = (await asked.json()) as { url?: string };
  assert.ok(url, `an archive: ${asked.status}`);
  const got = await m.backup.GET(
    new Request(`http://castcut.test${url}`, { headers: cookieOf(who) })
  );
  assert.equal(got.status, 200);
  return Buffer.from(await got.arrayBuffer()).toString('latin1');
}

/** The ways out that ask about this address and nothing else: all but a backup and a Cast bundle. */
export async function leavesByItself(who: Who, url: string): Promise<string[]> {
  forgetMemos();
  const headers = { 'content-type': 'application/json', ...cookieOf(who) };
  const out: string[] = [];
  // The page's own question, before a page-built ZIP or package.
  const asked = await m.heldRoute.POST(
    new Request('http://castcut.test/api/adult-check/held', {
      method: 'POST',
      headers,
      body: JSON.stringify({ urls: [url] }),
    })
  );
  const answer = (await asked.json()) as { held?: { url: string }[] };
  if (asked.status === 200 && !(answer.held ?? []).some(item => item.url === url)) out.push('page');
  // A film or a Cut render.
  const shots = [{ url }];
  const film =
    (await m.egress.refuseUntracedWaitingShots(shots, { userId: who.userId }, 'film')) ??
    (await m.heldServer.refuseHeldShotsFor(who.userId, shots, 'film'));
  if (!film) out.push('film');
  // The server's ZIP: read as it is built, asked again as it is downloaded.
  let read = true;
  try {
    await m.shots.fetchFilmShotBytes({ url, userId: who.userId, leaving: true });
  } catch (error) {
    if ((error as Error).name !== 'ComfyFileRefused') throw error;
    read = false;
  }
  if (
    read &&
    !(await m.heldServer.refuseHeldZipDownload(who.userId, {
      entries: [{ entryId: 'zip-take', urls: [url] }],
    }))
  )
    out.push('zip');
  // A cloud engine's upload.
  const cloud = await m.heldServer.refuseAdultHeldCloudUpload(
    new Request('http://castcut.test/api/fal/upload', { method: 'POST', headers }),
    { sourceUrl: url },
    { userId: who.userId }
  );
  if (!cloud) out.push('cloud');
  // A review link to a film with it.
  const cut = { id: 'a-film', cutRecipe: { shots: [{ url }] } } as never;
  const review =
    (await m.egress.untracedFilmShareRefusal(who.userId, 'a-film', 'review link', () => cut)) ??
    (await m.heldServer.adultHeldFilmRefusal(who.userId, 'a-film', 'review link', {
      readEntries: () => [cut],
    }));
  if (!review) out.push('review');
  return out;
}

/**
 * Which ways out let this address leave now: a ComfyUI file's, or a kept copy's (`kept`: its id).
 * (The last two ask about every kept picture there is, not only this one: leavesByItself.)
 * `mayFail`: one that says it could not read what it goes by (503, no archive) let nothing leave.
 */
export async function leavesBy(
  who: Who,
  url: string,
  kept?: string,
  mayFail = false
): Promise<string[]> {
  const archived = async (body: Record<string, unknown>) => {
    try {
      return await archive(who, body);
    } catch (error) {
      if (mayFail && (error as Error).message === 'an archive: 503') return '';
      throw error;
    }
  };
  const out = await leavesByItself(who, url);
  // The Pictures backup and a Cast bundle.
  const files = kept ? [] : [fileOf(url)];
  const name = kept ? `gallery-media/${kept}/` : `comfy/output/${fileOf(url).filename}`;
  if ((await archived({ comfyFiles: files })).includes(name)) out.push('backup');
  const bundle = await archived({
    comfyFiles: files,
    galleryEntryIds: kept ? [kept] : [],
    castData: JSON.stringify({ kind: 'castcut-cast-bundle', character: { name: 'Made Up' } }),
  });
  if (bundle.includes(name)) out.push('bundle');
  return out;
}

/** Every way out, for the result's file and for its copy kept in the Gallery. */
const EXITS = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
export const EVERYWHERE = [
  ...EXITS.map(each => `file: ${each}`),
  ...EXITS.map(each => `copy: ${each}`),
];
export async function waysOut(who: Who, made: Made): Promise<string[]> {
  const ask = async () => {
    const file = (await leavesBy(who, made.url)).map(each => `file: ${each}`);
    const id = 'the-result';
    m.gallery.upsertGalleryEntries(who.userId ?? '', [
      {
        id,
        promptId: made.promptId,
        prompt: 'a woman at a table',
        status: 'completed',
        queuedAt: 1,
        comfyUrl: COMFY,
        images: [made.image],
      } as never,
    ]);
    const kept = await asWork(who, () =>
      m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...cookieOf(who) },
          body: JSON.stringify({ galleryEntryId: id, ...made.image, comfyUrl: COMFY }),
        })
      )
    );
    // Not kept: there is no copy to leave.
    if (kept.status !== 200) return file;
    const copy = await leavesBy(who, `/api/gallery/media/${id}?variant=original`, id);
    return [...file, ...copy.map(each => `copy: ${each}`)];
  };
  // Asked once so that its own picture check runs, then again with its answer.
  await ask();
  await m.untraced.untracedChecksIdle();
  return ask();
}

/** Ten minutes go by, and the app starts again: a check that gave no answer may be asked again. */
export async function tenMinutesLater(): Promise<void> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { resetAdultReleasesForTests } = await import('./adult-release-server');
  getStudioDb()
    .prepare('UPDATE comfy_file_checks SET at = at - ?')
    .run(10 * 60_000 + 1000);
  resetAdultReleasesForTests();
}

/** The owner may still see it in the app. */
export async function usableInApp(who: Who, url: string): Promise<boolean> {
  return m.shots.fetchFilmShotBytes({ url, userId: who.userId }).then(
    () => true,
    (error: Error) => {
      if (error.name !== 'ComfyFileRefused') throw error;
      return false;
    }
  );
}
