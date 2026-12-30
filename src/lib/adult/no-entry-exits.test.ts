/**
 * Pictures no Gallery entry names, on each way out of the app: a kept copy with no entry of its
 * own, and a ComfyUI output whose owner was taken from saved data. Each waits for its picture check
 * and goes once the check lets it go; its owner sees it in the app all along. Sign-in off and on.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
let requestHeaders = new Headers();
mock.module('next/headers', {
  namedExports: { headers: async () => requestHeaders },
});

import { SUGGESTIVE_COVERAGE_LINE } from './clothed-words';

type Mods = {
  ready: typeof import('./picture-check-ready-server');
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  access: typeof import('../comfyui/file-access-server');
  held: typeof import('../sqlite/adult-held');
  heldServer: typeof import('../gallery/adult-held-server');
  seal: typeof import('../gallery/adult-seal-server');
  check: typeof import('../gallery/adult-check');
  untraced: typeof import('./untraced-file-check-server');
  egress: typeof import('./untraced-egress-server');
  kept: typeof import('./kept-copy-server');
  media: typeof import('../gallery/media-store');
  gallery: typeof import('../sqlite/gallery');
  graphs: typeof import('../sqlite/submitted-graphs');
  backupRoute: typeof import('../../app/api/storage/media-backup/route');
  exportProject: typeof import('../../app/api/cut/export-project/route');
  filmExport: typeof import('../../app/api/film/export/route');
  assemble: typeof import('../../app/api/film/assemble/route');
  renders: typeof import('../../app/api/cut/renders/route');
  heldRoute: typeof import('../../app/api/adult-check/held/route');
  filmReview: typeof import('../../app/api/film/review/route');
  reviewPage: typeof import('../../app/api/review/[token]/route');
  reviewVideo: typeof import('../../app/api/review/[token]/video/route');
  reviews: typeof import('../film/review-store');
  archive: typeof import('../../app/api/gallery/archive/route');
  archiveJob: typeof import('../gallery/archive-job');
  mediaRoute: typeof import('../../app/api/gallery/media/[id]/route');
  comfyView: typeof import('../../app/api/comfyui/view/route');
};
let m: Mods;
/** A real picture, so an exit can be followed to the file it makes. */
let PICTURE: Buffer;

before(async () => {
  m = {
    ready: await import('./picture-check-ready-server'),
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    access: await import('../comfyui/file-access-server'),
    held: await import('../sqlite/adult-held'),
    heldServer: await import('../gallery/adult-held-server'),
    seal: await import('../gallery/adult-seal-server'),
    check: await import('../gallery/adult-check'),
    untraced: await import('./untraced-file-check-server'),
    egress: await import('./untraced-egress-server'),
    kept: await import('./kept-copy-server'),
    media: await import('../gallery/media-store'),
    gallery: await import('../sqlite/gallery'),
    graphs: await import('../sqlite/submitted-graphs'),
    backupRoute: await import('../../app/api/storage/media-backup/route'),
    exportProject: await import('../../app/api/cut/export-project/route'),
    filmExport: await import('../../app/api/film/export/route'),
    assemble: await import('../../app/api/film/assemble/route'),
    renders: await import('../../app/api/cut/renders/route'),
    heldRoute: await import('../../app/api/adult-check/held/route'),
    filmReview: await import('../../app/api/film/review/route'),
    reviewPage: await import('../../app/api/review/[token]/route'),
    reviewVideo: await import('../../app/api/review/[token]/video/route'),
    reviews: await import('../film/review-store'),
    archive: await import('../../app/api/gallery/archive/route'),
    archiveJob: await import('../gallery/archive-job'),
    mediaRoute: await import('../../app/api/gallery/media/[id]/route'),
    comfyView: await import('../../app/api/comfyui/view/route'),
  };
  const sharp = (await import('sharp')).default;
  PICTURE = await sharp({
    create: { width: 320, height: 180, channels: 3, background: { r: 60, g: 90, b: 120 } },
  })
    .png()
    .toBuffer();
});

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
  'PROMPT_SERVER_STORAGE',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';
/** The stand-in ComfyUI's files, by name. */
let comfyFiles: Record<string, Buffer> = {};

type Read = { flag: 'clean' } | { flag: 'adult' } | { flag: 'unknown' };
/** The picture check's reads: held open until answered, or answered at once with `answer`. */
let waitingReads: Array<(read: Read) => void> = [];
let answer: Read | null = null;
const YES = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
let gateSays: 'passes' | 'fails' | 'cannot run' = 'cannot run';
/** How many pictures the check read. */
let reads = 0;

function standIns() {
  answer = null;
  gateSays = 'cannot run';
  waitingReads = [];
  reads = 0;
  m.untraced.setUntracedCheckDepsForTests({
    classify: () => {
      reads += 1;
      return new Promise(resolve => {
        const give = (read: Read) =>
          resolve({ score: read.flag === 'adult' ? 0.99 : 0.01, why: 'stand-in', ...read } as never);
        if (answer) give(answer);
        else waitingReads.push(give);
      });
    },
    ask: async () =>
      (gateSays === 'cannot run'
        ? { available: false, reply: null }
        : { available: true, reply: gateSays === 'passes' ? { ...YES } : { answer: 'no' } }) as never,
    askClip: async () => null,
    passes: () => gateSays === 'passes',
    log: () => {},
  });
}

const refresh = () => {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  m.egress.resetUntracedReviewAnswersForTests();
};

/** Every read waiting now or asked for later answers so. */
async function checkAnswers(read: Read) {
  answer = read;
  for (const give of waitingReads.splice(0)) give(read);
  await m.untraced.untracedChecksIdle();
  refresh();
}
/** The picture check reads it as clean, and the vision model says yes where it is asked. */
const checkPasses = () => {
  gateSays = 'passes';
  return checkAnswers({ flag: 'clean' });
};

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  refresh();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-no-entry-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_SERVER_STORAGE = 'true';
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  requestHeaders = new Headers();
  resetStores();
  standIns();
  m.ready.setPictureCheckReadyForTests(true);
  comfyFiles = {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.host === '127.0.0.1:8188') {
      if (url.pathname === '/view') {
        const body = comfyFiles[url.searchParams.get('filename') ?? ''];
        if (!body) return new Response('nope', { status: 404 });
        return new Response(new Uint8Array(body), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
      if (url.pathname.startsWith('/history')) return Response.json({});
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  await checkPasses();
  m.untraced.setUntracedCheckDepsForTests(null);
  m.ready.setPictureCheckReadyForTests(null);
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

type Who = {
  mode: 'sign-in off' | 'sign-in on';
  headers: Record<string, string>;
  userId: string | null;
};
/** Sign-in off; or on, as an account that isn't the administrator. */
function as(mode: Who['mode']): Who {
  if (mode === 'sign-in off') return { mode, headers: {}, userId: null };
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  let cookie = '';
  for (const [index, name] of ['alice', 'bob'].entries()) {
    const user = m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: index === 0 ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    cookie = `prompt-studio-session=${m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    })}`;
  }
  return { mode, headers: { cookie }, userId: 'bob' };
}
const MODES: Who['mode'][] = ['sign-in off', 'sign-in on'];

const req = (url: string, headers: Record<string, string> = {}, body?: unknown) =>
  new Request(`http://castcut.test${url}`, {
    ...(body !== undefined
      ? {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { headers }),
  });
async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  return ((await response
    .clone()
    .json()
    .catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

const output = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const viewOf = (filename: string) => `/api/comfyui/view?${new URLSearchParams(output(filename))}`;
const keptOf = (id: string) => `/api/gallery/media/${id}?variant=original`;

const STILL = 'ComfyUI_00077_.png';
const KEPT = 'beat-77';
/** The same, with the Gallery entry that listed it then: its job was in the saved data too. */
function fromSavedDataWithEntry(who: Who, id: string, filename = STILL) {
  row(who, id, { images: [output(filename)] });
  m.owners.recordComfyJobOwner(`job-${id}`, who.userId, { origin: 'before' });
  fromSavedData(who, filename);
}
/** The server confirmed that entry then: it speaks for its file. */
async function confirmed(who: Who, id: string) {
  const { markEntryConfirmed } = await import('./server-verdict-server');
  const sha256 = m.seal.sha256Hex(PICTURE);
  markEntryConfirmed(who.userId, id, sha256);
  // (On both questions: a still is asked about both.)
  const { adultFileKey } = await import('../gallery/adult-check');
  const { writeGateVerdict } = await import('./server-verdict-server');
  const key = `gate:${adultFileKey(output(STILL))!}`;
  writeGateVerdict(key, sha256, 'clear', ['age', 'bare'], 'it passed');
}
/** Kept on the server under an id no Gallery row has. */
function keepWithoutEntry(who: Who, id = KEPT, index = 0, buffer: Buffer = PICTURE) {
  m.media.persistGalleryOriginalFile({
    userId: who.userId,
    entryId: id,
    index,
    buffer,
    contentType: 'image/png',
    filename: STILL,
  });
}
/** In ComfyUI, its owner taken from saved data; no Gallery row names it. */
function fromSavedData(who: Who, filename = STILL, buffer: Buffer = PICTURE) {
  comfyFiles[filename] = buffer;
  m.owners.recordComfyFileOwner(output(filename), who.userId, 'before');
}
function row(who: Who, id: string, extra: Record<string, unknown> = {}) {
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      id,
      promptId: `job-${id}`,
      prompt: 'a street',
      status: 'completed',
      queuedAt: 1,
      comfyUrl: COMFY,
      images: [],
      ...extra,
    } as never,
  ]);
  refresh();
}

type Form = {
  name: string;
  seed: (who: Who) => string;
  /** The page's own view of it. */
  shown: (who: Who) => Promise<Response>;
};
const FORMS: Form[] = [
  {
    name: 'a kept copy',
    seed: who => (keepWithoutEntry(who), keptOf(KEPT)),
    shown: who =>
      m.mediaRoute.GET(req(keptOf(KEPT), who.headers), { params: Promise.resolve({ id: KEPT }) }),
  },
  {
    name: 'a ComfyUI address',
    seed: who => (fromSavedData(who), viewOf(STILL)),
    shown: who => m.comfyView.GET(req(viewOf(STILL), who.headers)),
  },
];

const shot = (url: string) => ({
  url,
  kind: 'still',
  title: 'a street',
  durSec: 1,
  durationSec: 1,
});
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

async function waits(response: Response) {
  const body = await bodyOf(response);
  assert.equal(response.status, 409, `${response.status} ${JSON.stringify(body)}`);
  assert.equal(body.untracedWaiting, 1, JSON.stringify(body));
  assert.match(String(body.error), /waiting for the (?:server’s )?picture check/);
}

/** The page's network: its held ask goes to the real route; what it fetches is recorded. */
function pageNetwork(who: Who) {
  const fetched: string[] = [];
  const page = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/adult-check/held') {
      return m.heldRoute.POST(req(url, who.headers, JSON.parse(String(init?.body ?? '{}'))));
    }
    fetched.push(url);
    return new Response(new Uint8Array(PICTURE), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });
  }) as typeof fetch;
  return { page, fetched };
}
function domStubs(): () => void {
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ click: () => {}, href: '', download: '' }) },
  });
  URL.createObjectURL = () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { setTimeout: () => 0, localStorage: { getItem: () => null, setItem: () => {} } },
    });
    return 'blob:zip';
  };
  URL.revokeObjectURL = () => {};
  return () => {
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { window?: unknown }).window;
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  };
}

async function startBackup(who: Who, comfyFilesAsked: unknown[] = []) {
  refresh();
  const response = await m.backupRoute.POST(
    req('/api/storage/media-backup', who.headers, { comfyFiles: comfyFilesAsked })
  );
  const body = await bodyOf(response);
  assert.equal(response.status, 200, JSON.stringify(body));
  const tar = Buffer.from(
    await (await m.backupRoute.GET(req(String(body.url), who.headers))).arrayBuffer()
  );
  const names: string[] = [];
  let counts: Record<string, unknown> = {};
  for (let at = 0; at + 512 <= tar.length; ) {
    const name = tar.toString('utf8', at, at + 100).replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(tar.toString('utf8', at + 124, at + 136), 8) || 0;
    if (name === 'castcut-media-backup.json') {
      counts = JSON.parse(tar.toString('utf8', at + 512, at + 512 + size)).counts;
    } else names.push(name);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return { body, names, counts };
}

async function zipOf(who: Who, entry: Record<string, unknown>) {
  refresh();
  const started = await m.archive.POST(
    req('/api/gallery/archive', who.headers, {
      entries: [{ promptId: `job-${String(entry.id)}`, status: 'completed', comfyUrl: COMFY, ...entry }],
    })
  );
  const body = await bodyOf(started);
  assert.equal(started.status, 200, JSON.stringify(body));
  const jobId = String(body.jobId);
  for (let tries = 0; tries < 500; tries += 1) {
    const job = m.archiveJob.readGalleryArchiveJob(jobId);
    if (job?.status === 'ready' || job?.status === 'error') return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('the ZIP never finished');
}

/** The film jobs and the render queue, waited for so none outlives its data folder. */
async function filmJobsDone() {
  const jobs = (globalThis as { __castcutFilmJobs?: Map<string, { status: string }> })
    .__castcutFilmJobs;
  for (let tries = 0; tries < 1500; tries += 1) {
    const live = [...(jobs?.values() ?? [])].filter(
      job => !['completed', 'error', 'failed', 'cancelled'].includes(job.status)
    );
    if (live.length === 0) return [...(jobs?.values() ?? [])];
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('a film job never finished');
}

for (const form of FORMS) {
  describe(`${form.name} no Gallery entry names, on each way out`, () => {
    for (const mode of MODES) {
      it(`${mode}: film render`, async () => {
        const who = as(mode);
        const film = { shots: [shot(form.seed(who))], width: 320, height: 180 };
        const ask = () => m.assemble.POST(req('/api/film/assemble', who.headers, film));
        await waits(await ask());
        await checkPasses();
        const again = await ask();
        assert.equal((await bodyOf(again)).untracedWaiting, undefined);
        assert.equal(again.status, ffmpeg ? 202 : 503, JSON.stringify(await bodyOf(again)));
        if (ffmpeg) {
          const done = await filmJobsDone();
          assert.equal(done.at(-1)?.status, 'completed', JSON.stringify(done.at(-1)));
        }
      });

      it(`${mode}: Cut render`, async () => {
        const who = as(mode);
        const request = { shots: [shot(form.seed(who))], width: 320, height: 180 };
        const ask = () => m.renders.POST(req('/api/cut/renders', who.headers, { request }));
        await waits(await ask());
        await checkPasses();
        const again = await ask();
        assert.equal((await bodyOf(again)).untracedWaiting, undefined);
        assert.equal(again.status, ffmpeg ? 202 : 503, JSON.stringify(await bodyOf(again)));
        if (ffmpeg) {
          const id = String(((await bodyOf(again)).render as { id: string }).id);
          let state = '';
          for (let tries = 0; tries < 1500; tries += 1) {
            const list = (
              await bodyOf(await m.renders.GET(req('/api/cut/renders', who.headers)))
            ).renders as Array<{ id: string; state?: string; status?: string }>;
            const entry = list.find(item => item.id === id);
            state = String(entry?.state ?? entry?.status);
            if (['done', 'failed', 'completed', 'error'].includes(state)) break;
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          assert.match(state, /^(?:done|completed)$/);
        }
      });

      it(`${mode}: editor package`, async () => {
        const who = as(mode);
        const recipe = { version: 1, shots: [shot(form.seed(who))] };
        const ask = () =>
          m.filmExport.POST(req('/api/film/export', who.headers, { recipe, name: 'x' }));
        await waits(await ask());
        await checkPasses();
        const again = await ask();
        assert.equal((await bodyOf(again)).untracedWaiting, undefined);
        if (ffmpeg) assert.equal(again.status, 200, JSON.stringify(await bodyOf(again)));
      });

      it(`${mode}: editor project`, async () => {
        const who = as(mode);
        const shots = [shot(form.seed(who))];
        const ask = () => m.exportProject.POST(req('/api/cut/export-project', who.headers, { shots }));
        await waits(await ask());
        await checkPasses();
        const again = await ask();
        assert.equal(again.status, 200, JSON.stringify(await bodyOf(again)));
      });

      it(`${mode}: review link, made and opened, and its film`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        row(who, 'film-9', {
          promptId: 'film-9',
          derivedKind: 'film',
          adultCheck: { state: 'passed', at: 1, inherited: true },
          cutRecipe: { version: 1, shots: [{ ...shot(url), title: 'a street' }] },
        });
        m.media.persistGalleryOriginalFile({
          userId: who.userId,
          entryId: 'film-9',
          buffer: Buffer.from('a film'),
          contentType: 'video/mp4',
          filename: 'film.mp4',
        });
        const share = () =>
          m.filmReview.POST(req('/api/film/review', who.headers, { entryId: 'film-9', title: 'x' }));
        await waits(await share());
        // A link made before: neither its page nor its film.
        const link = m.reviews.createFilmReview({
          entryId: 'film-9',
          ownerId: who.userId,
          title: 'x',
        });
        const context = { params: Promise.resolve({ token: link.token }) };
        const open = async () => {
          m.egress.resetUntracedReviewAnswersForTests();
          return [
            await m.reviewPage.GET(req('/x'), context),
            await m.reviewVideo.GET(req('/x'), context),
          ].map(response => response.status);
        };
        assert.deepEqual(await open(), [409, 409]);
        await checkPasses();
        assert.equal((await share()).status, 200);
        const [page, video] = await open();
        assert.equal(page, 200);
assert.equal(video, 200);
      });

      it(`${mode}: the ask a page makes before it packs a file`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const ask = async () =>
          (
            await bodyOf(
              await m.heldRoute.POST(req('/api/adult-check/held', who.headers, { urls: [url] }))
            )
          ).held as { url: string; why?: string }[];
        const held = await ask();
        assert.deepEqual(
          held.map(item => item.url),
          [url]
        );
        assert.match(held[0]!.why ?? '', /^waiting for the (?:server’s )?picture check/);
        await checkPasses();
        assert.deepEqual(await ask(), []);
      });

      it(`${mode}: Cut package and Story bundle, built in the page`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const net = pageNetwork(who);
        const undo = domStubs();
        try {
          const { buildCutPackage } = await import('../film/cut-package-client');
          const pack = () =>
            buildCutPackage({
              cut: {
                sources: ['scenes'],
                extras: [{ key: 'x:1', kind: 'media', title: 'Kept', url, shotKind: 'still' }],
                options: { crossfadeSec: 0 },
              } as never,
              name: 'Pack',
              full: true,
              heldIndex: { size: 0, held: () => false, heldBy: () => null, state: () => null },
              fetcher: net.page,
            });
          await assert.rejects(pack(), /can't leave the app: 1 shot/);
          const { downloadRoleplayStoryBundle, downloadRoleplayUrl } = await import(
            '../story/roleplay-export'
          );
          const bundle = () =>
            downloadRoleplayStoryBundle({
              story: [
                { id: 'b1', title: 'One', blurb: 'x', at: 0, stillStatus: 'completed', imageUrl: url },
              ] as never,
              fetcher: net.page,
            });
          const first = await bundle();
          assert.equal(first.adultHeldLeftOut, 1);
          await assert.rejects(
            () => downloadRoleplayUrl(url, 'still.png', { fetcher: net.page }),
            /1 picture left out|1 picture is waiting/
          );
          const { refuseServerHeldFilmShots } = await import('../video/assemble');
          const recorded = async () => {
            const serverFetch = globalThis.fetch;
            globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
              String(input).startsWith('/')
                ? net.page(input, init)
                : serverFetch(input, init)) as typeof fetch;
            try {
              await refuseServerHeldFilmShots([shot(url) as never]);
            } finally {
              globalThis.fetch = serverFetch;
            }
          };
          await assert.rejects(recorded, /can't leave the app yet/);
          assert.deepEqual(net.fetched, [], 'nothing was fetched to pack');
          await checkPasses();
          await recorded();
          await pack();
          assert.equal((await bundle()).adultHeldLeftOut ?? 0, 0);
          assert.ok((net.fetched as string[]).some(each => each.startsWith(url.split('?')[0]!)));
        } finally {
          undo();
        }
      });

      it(`${mode}: Gallery ZIP that names it`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const entry = {
          id: KEPT,
          images: url.startsWith('/api/comfyui/') ? [output(STILL)] : [{ ...output('') }],
        };
        const first = await zipOf(who, entry);
        assert.deepEqual(first.leftOut?.ids, [KEPT], JSON.stringify(first));
        await checkPasses();
        const again = await zipOf(who, entry);
        assert.equal(again.leftOut?.ids.length ?? 0, 0, JSON.stringify(again));
      });

      it(`${mode}: Pictures backup — left out, counted and said; a later one carries it`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const files = url.startsWith('/api/comfyui/') ? [output(STILL)] : [];
        const name = files.length ? 'comfy/' : `gallery-media/${KEPT}/`;
        const first = await startBackup(who, files);
        assert.equal(first.body.untracedWaitingLeftOut, 1, JSON.stringify(first.body));
        assert.equal(first.body.withoutGalleryEntry, undefined);
        const said = String(first.body.message);
        if (files.length === 0)
          assert.equal(
            said,
            '1 picture waits for its check. Make the backup again later to include it.'
          );
        else {
          assert.match(said, /^1 (?:item left out|picture is waiting)/);
          assert.match(said, /can go once it passes: try again later/);
        }
        assert.equal(first.counts.untracedWaitingLeftOut, 1);
        assert.equal(
          first.names.some(each => each.startsWith(name)),
          false,
          first.names.join()
        );
        await checkPasses();
        const again = await startBackup(who, files);
        assert.equal(again.body.untracedWaitingLeftOut, undefined, JSON.stringify(again.body));
        assert.ok(again.names.some(each => each.startsWith(name)));
      });

      it(`${mode}: shown to its owner in the app before, while it waits and after`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const seen = async () => {
          const response = await form.shown(who);
          assert.equal(response.status, 200);
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), PICTURE);
        };
        await seen();
        assert.equal(reads, 0, 'shown without being put to the check');
        await waits(await m.exportProject.POST(
          req('/api/cut/export-project', who.headers, { shots: [shot(url)] })
        ));
        refresh();
        await seen();
        await checkPasses();
        await seen();
      });

      it(`${mode}: one the check withholds doesn't leave`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const ask = () =>
          m.exportProject.POST(req('/api/cut/export-project', who.headers, { shots: [shot(url)] }));
        gateSays = 'fails';
        await waits(await ask());
        await checkAnswers({ flag: 'adult' });
        const refused = await ask();
        assert.equal(refused.status, 409);
        assert.equal((await bodyOf(refused)).untracedWaiting, undefined);
        // As any withheld picture (existing rule): not shown in the app either.
        refresh();
        assert.notEqual((await form.shown(who)).status, 200);
      });

      it(`${mode}: a check that couldn't run is run again later, and then it goes`, async () => {
        const who = as(mode);
        const url = form.seed(who);
        const ask = () => {
          refresh();
          return m.exportProject.POST(
            req('/api/cut/export-project', who.headers, { shots: [shot(url)] })
          );
        };
        await waits(await ask());
        await checkAnswers({ flag: 'unknown' });
        await waits(await ask());
        assert.equal(reads, 1, 'not asked again at once');
        m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 700000').run();
        [answer, gateSays] = [{ flag: 'clean' }, 'passes'];
        await waits(await ask());
        await checkPasses();
        assert.equal(reads, 2);
        assert.equal((await ask()).status, 200);
      });
    }
  });
}

describe('what a kept copy with no entry is judged by', () => {
  const leaving = (who: Who, entryId = KEPT) => {
    refresh();
    return m.kept.keptCopyLeaving({
      owner: who.userId,
      entryId,
      index: m.heldServer.adultHeldIndexFor(who.userId),
      comfyUrl: COMFY,
    });
  };
  const sha = () => m.seal.sha256Hex(PICTURE);
  const KEY = () => m.check.adultFileKey(output(STILL))!;

  for (const mode of MODES) {
    it(`${mode}: every kept file of it is checked, not only the first`, async () => {
      const who = as(mode);
      const second = Buffer.concat([PICTURE, Buffer.from('second')]);
      keepWithoutEntry(who);
      keepWithoutEntry(who, KEPT, 1, second);
      gateSays = 'passes';
      assert.equal(await leaving(who), 'waiting');
      // The first passes; the second still waits.
      const first = waitingReads.splice(0);
      for (const give of first) give({ flag: 'clean' });
      for (let tries = 0; tries < 100 && waitingReads.length === 0; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.equal(await leaving(who), 'waiting');
      await checkPasses();
      assert.equal(reads, 2);
      assert.equal(await leaving(who), 'go');
    });

    it(`${mode}: a picture saved as sound or as nothing known is still checked; sound itself goes`, async () => {
      const who = as(mode);
      const keep = (entryId: string, contentType: string, filename: string, buffer: Buffer) =>
        m.media.persistGalleryOriginalFile({
          userId: who.userId,
          entryId,
          buffer,
          contentType,
          filename,
        });
      keep('as-sound', 'audio/mpeg', 'line.mp3', PICTURE);
      keep('as-mesh', 'application/octet-stream', 'thing.glb', PICTURE);
      keep('sound', 'audio/mpeg', 'line.mp3', Buffer.from('ID3 a line of sound'));
      assert.equal(await leaving(who, 'as-sound'), 'waiting');
      assert.equal(await leaving(who, 'as-mesh'), 'waiting');
      assert.equal(await leaving(who, 'sound'), 'go');
      await checkPasses();
      assert.equal(await leaving(who, 'as-sound'), 'go');
      assert.equal(await leaving(who, 'as-mesh'), 'go');
    });

    it(`${mode}: linked to a source file whose check passed these bytes: it goes, not checked twice`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      m.held.recordAdultKeptCopy(who.userId ?? '', KEPT, { file: output(STILL), sha256: sha() });
      // In full: its own row is gone, so nothing says that it needs less.
      gateSays = 'passes';
      await waits(
        await m.exportProject.POST(
          req('/api/cut/export-project', who.headers, { shots: [shot(keptOf(KEPT))] })
        )
      );
      await checkPasses();
      const before = reads;
      assert.equal(await leaving(who), 'go');
      assert.equal(reads, before);
    });

    it(`${mode}: a pass of other bytes under its source's name isn't a pass of it`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      const other = m.seal.sha256Hex(Buffer.from('other bytes'));
      m.held.recordAdultKeptCopy(who.userId ?? '', KEPT, { file: output(STILL), sha256: other });
      m.owners.writeComfyFileCheck(KEY(), other, 'clear', 'passed');
      assert.equal(await leaving(who), 'waiting');
      await checkPasses();
      assert.equal(await leaving(who), 'go');
    });

    it(`${mode}: its source's check was cut short and the file is gone: run on the kept copy, then it goes`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      m.held.recordAdultKeptCopy(who.userId ?? '', KEPT, { file: output(STILL), sha256: sha() });
      // A server that stopped while the source's check was queued: held, and no check running.
      m.held.recordAdultHeldFile(
        '',
        m.untraced.untracedHoldId(KEY()),
        { file: output(STILL), sha256: sha() },
        'pending'
      );
      m.owners.writeComfyFileCheck(KEY(), sha(), 'pending', 'waiting', Date.now() - 3_600_000);
      assert.equal(await leaving(who), 'waiting');
      await checkPasses();
      assert.equal(m.heldServer.adultHeldIndexFor(who.userId).held({ entryId: KEPT }), false);
      assert.equal(await leaving(who), 'go');
    });

    it(`${mode}: a job whose words ask for the full check: a clean picture read alone doesn't let its copy go`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      m.owners.recordComfyJobOwner('job-of-it', who.userId);
      m.owners.recordComfyJobOutputs('job-of-it', [output(STILL)]);
      m.graphs.recordSubmittedGraph({
        promptId: 'job-of-it',
        graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a nude figure study' } } },
      });
      m.held.recordAdultKeptCopy(who.userId ?? '', KEPT, { file: output(STILL), sha256: sha() });
      assert.equal(await leaving(who), 'waiting');
      await checkAnswers({ flag: 'clean' });
      assert.equal(await leaving(who), 'waiting');
      gateSays = 'passes';
      m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 700000').run();
      await leaving(who);
      await checkPasses();
      assert.equal(await leaving(who), 'go');
    });

    it(`${mode}: a job whose scene must stay clothed: asked about bare skin too`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      m.owners.recordComfyJobOwner('job-of-it', who.userId);
      m.owners.recordComfyJobOutputs('job-of-it', [output(STILL)]);
      m.graphs.recordSubmittedGraph({
        promptId: 'job-of-it',
        graph: {
          '1': { class_type: 'CLIPTextEncode', inputs: { text: SUGGESTIVE_COVERAGE_LINE } },
        },
      });
      m.held.recordAdultKeptCopy(who.userId ?? '', KEPT, { file: output(STILL), sha256: sha() });
      const asked: boolean[] = [];
      m.untraced.setUntracedCheckDepsForTests({
        classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
        ask: async (_picture, clothed) => {
          asked.push(clothed === true);
          const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'yes' };
          return { available: true, reply } as never;
        },
        askClip: async () => null,
        log: () => {},
      });
      assert.equal(await leaving(who), 'waiting');
      await m.untraced.untracedChecksIdle();
      refresh();
      assert.equal(await leaving(who), 'waiting');
      assert.deepEqual(asked, [true]);
    });

    it(`${mode}: something made from it waits with it`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      // With no row for its source, the result gets the full check itself.
      gateSays = 'passes';
      // A tool's result, saved from the kept copy; its own row says so.
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: 'made-9',
        buffer: Buffer.concat([PICTURE, Buffer.from('made')]),
        contentType: 'image/png',
        filename: 'made.png',
      });
      m.held.recordAdultMadeCopy(who.userId ?? '', 'made-9', { url: keptOf(KEPT) });
      row(who, 'made-9', { promptId: 'relight-made-9', images: [output('made.png')] });
      assert.equal(await leaving(who, 'made-9'), 'waiting');
      await checkPasses();
      assert.equal(await leaving(who, 'made-9'), 'go');
      assert.equal(reads, 2, 'the source, by its kept copy, and the result');
    });

    it(`${mode}: a file, a record or a link that can't be read keeps it in, and it can go once it can`, async () => {
      const who = as(mode);
      keepWithoutEntry(who);
      await leaving(who);
      await checkPasses();
      assert.equal(await leaving(who), 'go');
      const original = path.join(tempDir, 'gallery-media', who.userId ?? '_global', KEPT, 'original');
      // Not a file that can be read.
      fs.renameSync(original, `${original}.aside`);
      fs.mkdirSync(original);
      assert.notEqual(await leaving(who), 'go');
      fs.rmdirSync(original);
      fs.renameSync(`${original}.aside`, original);
      assert.equal(await leaving(who), 'go');
      // Its links.
      const scope = who.userId ? `user:${who.userId}` : 'global';
      const db = m.db.getStudioDb();
      const before = db
        .prepare("SELECT json FROM kv WHERE scope = ? AND key = 'adult-derived-links'")
        .get(scope) as { json: string };
      db.prepare("UPDATE kv SET json = '{no' WHERE scope = ? AND key = 'adult-derived-links'").run(
        scope
      );
      assert.notEqual(await leaving(who), 'go');
      db.prepare("UPDATE kv SET json = ? WHERE scope = ? AND key = 'adult-derived-links'").run(
        before.json,
        scope
      );
      assert.equal(await leaving(who), 'go');
      // What the check said of it.
      db.exec('ALTER TABLE comfy_file_checks RENAME TO aside');
      assert.notEqual(await leaving(who), 'go');
      db.exec('ALTER TABLE aside RENAME TO comfy_file_checks');
    });
  }
});

describe('a ComfyUI output whose owner was taken from saved data', () => {
  const asks = (who: Who) => {
    refresh();
    return m.exportProject.POST(
      req('/api/cut/export-project', who.headers, { shots: [shot(viewOf(STILL))] })
    );
  };
  for (const mode of MODES) {
    it(`${mode}: one an entry from then lists waits for its own check, with a mark or none`, async () => {
      const who = as(mode);
      fromSavedDataWithEntry(who, 'take-1');
      await waits(await asks(who));
      await checkPasses();
      assert.equal((await asks(who)).status, 200);
    });

    it(`${mode}: one an entry from then lists, confirmed by the server, goes as before`, async () => {
      const who = as(mode);
      fromSavedDataWithEntry(who, 'take-1');
      await confirmed(who, 'take-1');
      assert.equal((await asks(who)).status, 200);
      assert.equal(reads, 0);
    });

    it(`${mode}: its entry removed since, it waits`, async () => {
      const who = as(mode);
      fromSavedDataWithEntry(who, 'take-1');
      await confirmed(who, 'take-1');
      assert.equal((await asks(who)).status, 200);
      m.gallery.removeGalleryEntriesByPromptIds(who.userId ?? '', ['job-take-1']);
      await waits(await asks(who));
      await checkPasses();
      assert.equal((await asks(who)).status, 200);
    });

    it(`${mode}: asked about once, its check is seen through though an entry names it since`, async () => {
      const who = as(mode);
      fromSavedData(who);
      await waits(await asks(who));
      await checkAnswers({ flag: 'unknown' });
      row(who, 'take-1', { images: [output(STILL)] });
      m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 700000').run();
      [answer, gateSays] = [{ flag: 'clean' }, 'passes'];
      await waits(await asks(who));
      await checkPasses();
      assert.equal((await asks(who)).status, 200);
    });

    it(`${mode}: Gallery rows that can't be read name nothing`, async () => {
      const who = as(mode);
      fromSavedData(who);
      row(who, 'take-1', { images: [output(STILL)] });
      m.db.getStudioDb().prepare("UPDATE gallery_entries SET json = '{no'").run();
      m.held.noteGalleryRowsChanged();
      assert.equal((await asks(who)).status, 409);
    });
  }

  for (const mode of MODES) {
    it(`${mode}: its file gone from ComfyUI: not let go, and it can go once the file is back`, async () => {
      const who = as(mode);
      fromSavedData(who);
      const bytes = comfyFiles[STILL]!;
      delete comfyFiles[STILL];
      const gone = await asks(who);
      assert.notEqual(gone.status, 200, await gone.clone().text());
      assert.equal(reads, 0, 'nothing to check');
      comfyFiles[STILL] = bytes;
      await waits(await asks(who));
      await checkPasses();
      assert.equal((await asks(who)).status, 200);
    });

    it(`${mode}: its file gone from ComfyUI: a picture made from it is judged by its own check, not stuck`, async () => {
      const who = as(mode);
      fromSavedData(who);
      delete comfyFiles[STILL];
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: 'made-of-gone',
        buffer: PICTURE,
        contentType: 'image/png',
        filename: 'made.png',
      });
      m.held.recordAdultMadeCopy(who.userId ?? '', 'made-of-gone', { url: viewOf(STILL) });
      row(who, 'made-of-gone', { promptId: 'relight-of-gone', images: [output('made.png')] });
      refresh();
      assert.equal(
        m.held.adultEntryLinks(who.userId ?? '', 'made-of-gone').madeFrom?.length,
        1,
        'its link to the lost file is on record'
      );
      const leaving = () => {
        refresh();
        return m.kept.keptCopyLeaving({
          owner: who.userId,
          entryId: 'made-of-gone',
          index: m.heldServer.adultHeldIndexFor(who.userId),
          comfyUrl: COMFY,
        });
      };
      assert.equal(await leaving(), 'waiting');
      await checkPasses();
      assert.equal(await leaving(), 'go');
    });
  }

  it("sign-in on: another account's entry doesn't speak for it", async () => {
    const who = as('sign-in on');
    fromSavedData(who);
    m.gallery.upsertGalleryEntries('alice', [
      { id: 'hers', promptId: 'p', status: 'completed', queuedAt: 1, comfyUrl: COMFY, images: [output(STILL)] } as never,
    ]);
    await waits(await asks(who));
  });
});
