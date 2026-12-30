/**
 * Files no one could be traced to — a ComfyUI file, or another engine's output with no owner
 * record (made before Castcut kept who made engine files) — are an unknown source (2026-12-08):
 * held for their picture check on use, and sent out of the app only once it lets them go. The
 * reader the owner rule lets in (the administrator; with sign-in off, the local user) still sees
 * and uses them in the app. Each route out, with sign-in off and on.
 */

import { cleanStillsPass, stillPassed } from './clean-stills-harness';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
let requestHeaders = new Headers();
mock.module('next/headers', {
  namedExports: { headers: async () => requestHeaders },
});

type Mods = {
  ready: typeof import('./picture-check-ready-server');
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  ownerCtx: typeof import('../comfyui/file-owner-server');
  access: typeof import('../comfyui/file-access-server');
  engine: typeof import('../engine/engine-file-owner-server');
  held: typeof import('../sqlite/adult-held');
  heldServer: typeof import('../gallery/adult-held-server');
  seal: typeof import('../gallery/adult-seal-server');
  check: typeof import('../gallery/adult-check');
  untraced: typeof import('./untraced-file-check-server');
  parentClip: typeof import('../cloud/parent-clip-server');
  luma: typeof import('../cloud/luma-client');
  backup: typeof import('../storage/media-backup-server');
  gallery: typeof import('../sqlite/gallery');
  egress: typeof import('./untraced-egress-server');
  output: typeof import('../engine/output-fetch');
  archiveJob: typeof import('../gallery/archive-job');
  lumaView: typeof import('../../app/api/luma/view/route');
  falView: typeof import('../../app/api/fal/view/route');
  diffusersView: typeof import('../../app/api/diffusers/view/route');
  exportProject: typeof import('../../app/api/cut/export-project/route');
  filmExport: typeof import('../../app/api/film/export/route');
  assemble: typeof import('../../app/api/film/assemble/route');
  renders: typeof import('../../app/api/cut/renders/route');
  heldRoute: typeof import('../../app/api/adult-check/held/route');
  filmReview: typeof import('../../app/api/film/review/route');
  persist: typeof import('../../app/api/gallery/media/persist/route');
  archive: typeof import('../../app/api/gallery/archive/route');
  comfyView: typeof import('../../app/api/comfyui/view/route');
  pageHeld: typeof import('../gallery/page-export-held');
};
let m: Mods;

before(async () => {
  m = {
    ready: await import('./picture-check-ready-server'),
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    ownerCtx: await import('../comfyui/file-owner-server'),
    access: await import('../comfyui/file-access-server'),
    engine: await import('../engine/engine-file-owner-server'),
    held: await import('../sqlite/adult-held'),
    heldServer: await import('../gallery/adult-held-server'),
    seal: await import('../gallery/adult-seal-server'),
    check: await import('../gallery/adult-check'),
    untraced: await import('./untraced-file-check-server'),
    parentClip: await import('../cloud/parent-clip-server'),
    luma: await import('../cloud/luma-client'),
    backup: await import('../storage/media-backup-server'),
    gallery: await import('../sqlite/gallery'),
    egress: await import('./untraced-egress-server'),
    output: await import('../engine/output-fetch'),
    archiveJob: await import('../gallery/archive-job'),
    lumaView: await import('../../app/api/luma/view/route'),
    falView: await import('../../app/api/fal/view/route'),
    diffusersView: await import('../../app/api/diffusers/view/route'),
    exportProject: await import('../../app/api/cut/export-project/route'),
    filmExport: await import('../../app/api/film/export/route'),
    assemble: await import('../../app/api/film/assemble/route'),
    renders: await import('../../app/api/cut/renders/route'),
    heldRoute: await import('../../app/api/adult-check/held/route'),
    filmReview: await import('../../app/api/film/review/route'),
    persist: await import('../../app/api/gallery/media/persist/route'),
    archive: await import('../../app/api/gallery/archive/route'),
    comfyView: await import('../../app/api/comfyui/view/route'),
    pageHeld: await import('../gallery/page-export-held'),
  };
});

const DIFFUSERS = 'http://127.0.0.1:7861';
const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'DIFFUSERS_API_URL',
  'COMFYUI_API_URL',
  'LUMA_API_KEY',
  'PROMPT_SERVER_STORAGE',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';
/** Every address asked of the stand-in engines and Luma. */
let asked: string[] = [];
/** The stand-in Diffusers engine's and ComfyUI's files, by name. */
let engineFiles: Record<string, string> = {};
let comfyFiles: Record<string, string> = {};

/** The picture check's reads: each held open until `letGo` answers them all. */
let waitingReads: Array<(flag: 'clean' | 'flagged') => void> = [];
/** After the test: every read answers at once (clean). */
let released = false;
function letGo(flag: 'clean' | 'flagged') {
  const reads = waitingReads;
  waitingReads = [];
  for (const answer of reads) answer(flag);
}

function checkWaits() {
  released = false;
  waitingReads = [];
  m.untraced.setUntracedCheckDepsForTests(cleanStillsPass({
    classify: () =>
      new Promise(resolve => {
        const answer = (flag: 'clean' | 'flagged') =>
          resolve(flag === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 });
        if (released) answer('clean');
        else waitingReads.push(answer);
      }),
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => {},
  }));
}

async function checkPasses() {
  // Every read queued now or after reads clean (the reads run one at a time).
  released = true;
  letGo('clean');
  await m.untraced.untracedChecksIdle();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-untraced-egress-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.DIFFUSERS_API_URL = DIFFUSERS;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.LUMA_API_KEY = 'test-luma-key';
  process.env.PROMPT_SERVER_STORAGE = 'true';
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  requestHeaders = new Headers();
  resetStores();
  checkWaits();
  m.ready.setPictureCheckReadyForTests(true);
  asked = [];
  engineFiles = {};
  comfyFiles = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    asked.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
    const name = url.searchParams.get('filename') ?? '';
    if (url.host === '127.0.0.1:7861' && url.pathname === '/v1/view') {
      const body = engineFiles[name];
      if (body === undefined) return new Response('nope', { status: 404 });
      return new Response(body, { status: 200, headers: { 'content-type': 'video/mp4' } });
    }
    if (url.host === '127.0.0.1:8188') {
      if (url.pathname === '/view') {
        const body = comfyFiles[name];
        if (body === undefined) return new Response('nope', { status: 404 });
        return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
      if (url.pathname.startsWith('/history')) return Response.json({});
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  released = true;
  letGo('clean');
  await m.untraced.untracedChecksIdle();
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

/** Sign-in on: the administrator "alice" and an account "bob"; their session cookies. */
function signIn(): Record<string, string> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookies: Record<string, string> = {};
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
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    cookies[name] = `prompt-studio-session=${token}`;
  }
  return cookies;
}

/** Sign-in off, or on as the administrator: who asks, as a cookie header and a user id. */
type Who = { mode: 'sign-in off' | 'sign-in on'; headers: Record<string, string>; userId: string | null };
function as(mode: Who['mode']): Who {
  if (mode === 'sign-in off') return { mode, headers: {}, userId: null };
  const cookie = signIn();
  return { mode, headers: { cookie: cookie.alice! }, userId: 'alice' };
}

const MODES: Who['mode'][] = ['sign-in off', 'sign-in on'];

/** An old Diffusers clip: no owner record. */
const OLD = 'aaaaaaaa-1111-4222-8333-444444444444';
const OLD_CLIP = `${OLD}.mp4`;
const OLD_URL = `/api/diffusers/view?filename=${OLD_CLIP}&subfolder=&type=output`;
/** An untraced ComfyUI still. */
const COMFY_STILL = 'ComfyUI_00042_.png';
const COMFY_URL = `/api/comfyui/view?filename=${COMFY_STILL}&subfolder=&type=output`;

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
  return ((await response.clone().json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

const recipe = (url: string) => ({
  version: 1,
  shots: [{ url, kind: 'clip', title: 'old clip', durSec: 2 }],
});

describe('an engine output no one can be traced to', () => {
  for (const mode of MODES) {
    it(`${mode}: opened, it is still shown here, held for its check; it may leave once the check lets it go`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      assert.equal(m.engine.engineFileUntraced('diffusers', { filename: OLD_CLIP }), true);
      const shown = await m.diffusersView.GET(req(OLD_URL, who.headers));
      assert.equal(shown.status, 200);
      const index = () => m.heldServer.adultHeldIndexFor(who.userId);
      assert.equal(index().held({ url: OLD_URL }), true, 'held while its check runs');
      await checkPasses();
      assert.equal(index().held({ url: OLD_URL }), false, 'let go once the check passes');
    });
  }

  it('sign-in on: another account still gets 404, and nothing is held for them to read', async () => {
    const cookie = signIn();
    engineFiles[OLD_CLIP] = 'old clip bytes';
    const refused = await m.diffusersView.GET(req(OLD_URL, { cookie: cookie.bob! }));
    assert.equal(refused.status, 404);
  });

  it('each engine’s view address names the file its hold is kept under', () => {
    const file = { filename: OLD_CLIP, subfolder: 'some-model', type: 'output' };
    const key = m.check.adultFileKey(file);
    for (const engine of ['fal', 'replicate', 'runway', 'luma', 'diffusers', 'grok', 'gemini', 'openai']) {
      const url = `/api/${engine}/view?filename=${OLD_CLIP}&subfolder=some-model`;
      assert.ok(m.check.adultRefKeys({ url }).includes(key!), engine);
    }
    // Its hold carries the engine: a ComfyUI file of the same name keeps its own.
    assert.notEqual(
      m.untraced.untracedHoldId(key!, 'diffusers'),
      m.untraced.untracedHoldId(key!)
    );
  });
});

describe('routes out: refused while the check runs, with how many and why', () => {
  for (const mode of MODES) {
    it(`${mode}: Cut project export (an engine's clip and a ComfyUI still)`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      comfyFiles[COMFY_STILL] = 'untraced still';
      const refused = await m.exportProject.POST(
        req('/api/cut/export-project', who.headers, {
          shots: [
            { url: OLD_URL, kind: 'clip', durSec: 2 },
            { url: COMFY_URL, kind: 'still', durSec: 2 },
          ],
        })
      );
      assert.equal(refused.status, 409);
      assert.equal((await bodyOf(refused)).untracedWaiting, 2);
      assert.match(String((await bodyOf(refused)).error), /waiting for the picture check/);
      await checkPasses();
      const again = await m.exportProject.POST(
        req('/api/cut/export-project', who.headers, {
          shots: [{ url: OLD_URL, kind: 'clip', durSec: 2 }],
        })
      );
      assert.notEqual((await bodyOf(again)).untracedWaiting, 1);
    });

    it(`${mode}: editor package`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const refused = await m.filmExport.POST(
        req('/api/film/export', who.headers, { recipe: recipe(OLD_URL), name: 'x' })
      );
      assert.equal(refused.status, 409);
      assert.equal((await bodyOf(refused)).untracedWaiting, 1);
    });

    it(`${mode}: Film render and the Cut render queue`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const film = { shots: [{ url: OLD_URL, kind: 'clip', durationSec: 2 }] };
      const assembled = await m.assemble.POST(req('/api/film/assemble', who.headers, film));
      assert.equal(assembled.status, 409, JSON.stringify(await bodyOf(assembled)));
      assert.equal((await bodyOf(assembled)).untracedWaiting, 1);
      const queued = await m.renders.POST(req('/api/cut/renders', who.headers, { request: film }));
      assert.equal(queued.status, 409, JSON.stringify(await bodyOf(queued)));
      assert.equal((await bodyOf(queued)).untracedWaiting, 1, JSON.stringify(await bodyOf(queued)));
    });

    it(`${mode}: a finished film's download, once a shot of it is held for its check`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      // The encode read the shot in the app (its check started); the download asks again.
      await m.diffusersView.GET(req(OLD_URL, who.headers));
      const refused = await m.heldServer.refuseHeldFilmDownload(who.userId, {
        shots: [{ url: OLD_URL }],
      } as never);
      assert.equal(refused?.status, 409);
    });

    it(`${mode}: Runway / Grok extend — the parent clip`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      await assert.rejects(
        () => m.parentClip.readParentClip(OLD_URL, 'http://castcut.test', who.userId),
        (error: Error) => error.message === m.parentClip.PARENT_CLIP_WAITING
      );
      await checkPasses();
      const read = await m.parentClip.readParentClip(OLD_URL, 'http://castcut.test', who.userId);
      assert.equal(Buffer.from(read.bytes).toString(), 'old clip bytes');
    });

    it(`${mode}: Luma extend — Luma is never asked while its clip waits`, async () => {
      const who = as(mode);
      const sub = 'ray-3_dot_2';
      m.luma.putLumaOutputForTests(sub, OLD_CLIP, Buffer.from('old luma clip'));
      const clip = `/api/luma/view?filename=${OLD_CLIP}&subfolder=${sub}`;
      asked = [];
      const refused = await m.ownerCtx.runAsComfyOwner(who.userId ?? '', () =>
        m.luma.queueLumaImage({ prompt: 'go on', tool: 'video', clipMode: 'extend', videoUrl: clip })
      );
      assert.equal(refused.ok, false);
      assert.equal(refused.status, 409);
      assert.equal(refused.error, m.parentClip.PARENT_CLIP_WAITING);
      assert.deepEqual(asked.filter(line => line.includes('luma')), []);
    });

    it(`${mode}: a page-built package and the server's ask the same: the shot waits`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const answer = await m.heldRoute.POST(
        req('/api/adult-check/held', who.headers, { urls: [OLD_URL] })
      );
      const held = (await bodyOf(answer)).held as { url: string; why?: string }[];
      assert.deepEqual(held.map(item => item.url), [OLD_URL]);
      assert.match(held[0]!.why ?? '', /waiting for the picture check/);
      // The server's own package of the same shot: refused too.
      const server = await m.filmExport.POST(
        req('/api/film/export', who.headers, { recipe: recipe(OLD_URL), name: 'x' })
      );
      assert.equal(server.status, 409);
    });

    it(`${mode}: a media backup leaves an untraced ComfyUI file out, counted`, async () => {
      const who = as(mode);
      comfyFiles[COMFY_STILL] = 'untraced still';
      const chunks: Uint8Array[] = [];
      for await (const chunk of m.backup.mediaBackupTar({
        owner: m.backup.mediaBackupOwner(who.userId),
        comfyUrl: COMFY,
        comfyFiles: [{ filename: COMFY_STILL, subfolder: '', type: 'output' }],
        reader: who.userId ? { kind: 'user', id: who.userId } : { kind: 'local' },
      })) {
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('latin1');
      assert.doesNotMatch(text, /untraced still/);
      assert.match(text, /"untracedWaitingLeftOut": 1/);
    });

    it(`${mode}: a review link of a kept film with such a shot`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      m.gallery.upsertGalleryEntries(who.userId ?? '', [
        {
          id: 'film-1',
          promptId: 'film-1',
          createdAt: Date.now(),
          status: 'completed',
          images: [],
          cutRecipe: recipe(OLD_URL),
        },
      ]);
      const { untracedFilmShareRefusal } = await import('./untraced-egress-server');
      const refused = await untracedFilmShareRefusal(who.userId, 'film-1');
      assert.equal(refused?.status, 409);
    });
  }
});

describe('what is made from it, and its kept copy', () => {
  for (const mode of MODES) {
    it(`${mode}: media made from it (Continue last frame) is held with it, and let go with it`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      await m.diffusersView.GET(req(OLD_URL, who.headers));
      const frame = { filename: 'last-frame_00001_.png', subfolder: '', type: 'input' };
      m.held.recordAdultHeldDerived(who.userId, { url: OLD_URL }, [frame]);
      const frameUrl = `/api/comfyui/view?filename=${frame.filename}&subfolder=&type=input`;
      const index = () => m.heldServer.adultHeldIndexFor(who.userId);
      assert.equal(index().held({ url: frameUrl }), true);
      await checkPasses();
      assert.equal(index().held({ url: frameUrl }), false);
    });

    it(`${mode}: kept in the Gallery, the copy is held by its entry until the check lets it go`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const kept = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'kept-1',
          engineId: 'diffusers',
          filename: OLD_CLIP,
          subfolder: '',
          type: 'output',
        })
      );
      assert.equal(kept.status, 200, JSON.stringify(await bodyOf(kept)));
      const index = () => m.heldServer.adultHeldIndexFor(who.userId);
      // Asked by its entry alone (a ZIP, a backup, a review link): no address, no content hash.
      assert.equal(index().held({ entryId: 'kept-1' }), true);
      await checkPasses();
      assert.equal(index().held({ entryId: 'kept-1' }), false);
    });
  }
});

/**
 * A cloud engine's view doesn't read `type` (every file it has is an output), so an address that
 * says another one names the same file, and is held as it is.
 */
describe('a cloud engine’s file by an address with another type', () => {
  const TYPES = ['input', 'temp', 'OUTPUT'];
  const SUB = 'ray-3_dot_2';
  const CLOUD = ['fal', 'replicate', 'runway', 'luma', 'grok', 'gemini', 'openai'];
  const FAL_SUB = 'fal-ai--flux--schnell';
  const FAL_STILL = 'req-old1.png';
  /** An old Fal still, in the app's cache as a finished job leaves it (its ZIP reads it there). */
  const oldFalStill = async () => {
    const asBefore = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
      if (url.endsWith('/old.png')) {
        return new Response('old fal still', { headers: { 'content-type': 'image/png' } });
      }
      return Response.json({ image: { url: 'https://fal.media/files/old.png' } });
    }) as typeof fetch;
    try {
      const { encodeFalPromptId, fetchFalJobStatus } = await import('../cloud/fal-client');
      const done = await fetchFalJobStatus(encodeFalPromptId('fal-ai/flux/schnell', 'req-old1'), 'k');
      assert.deepEqual(
        done?.images?.map(({ filename, subfolder }) => ({ filename, subfolder })),
        [{ filename: FAL_STILL, subfolder: FAL_SUB }]
      );
    } finally {
      globalThis.fetch = asBefore;
    }
  };
  const clipAs = (type: string) => `/api/luma/view?filename=${OLD_CLIP}&subfolder=${SUB}&type=${type}`;

  it('it is the same file for every cloud engine; Diffusers keeps its own types', () => {
    const query = `filename=${OLD_CLIP}&subfolder=some-model`;
    const key = m.check.adultFileKey({ filename: OLD_CLIP, subfolder: 'some-model', type: 'output' });
    for (const engine of CLOUD) {
      for (const type of TYPES) {
        const url = `/api/${engine}/view?${query}&type=${type}`;
        assert.deepEqual(m.check.adultRefKeys({ url }), [key], url);
        assert.equal(m.egress.mayBeUntracedAddress(url), true, url);
      }
    }
    const input = { filename: OLD_CLIP, subfolder: 'some-model', type: 'input' };
    assert.deepEqual(m.check.adultRefKeys({ url: `/api/diffusers/view?${query}&type=input` }), [
      m.check.adultFileKey(input),
    ]);
  });

  for (const mode of MODES) {
    for (const type of TYPES) {
      for (const before of ['never read', 'waiting'] as const) {
        const ready = async () => {
          const who = as(mode);
          m.luma.putLumaOutputForTests(SUB, OLD_CLIP, Buffer.from('old luma clip'));
          if (before === 'waiting') {
            // Opened in the app by its own address: its check runs.
            await m.lumaView.GET(req(clipAs('output'), who.headers));
            assert.equal(m.heldServer.adultHeldIndexFor(who.userId).held({ url: clipAs('output') }), true);
          }
          return who;
        };

        it(`${mode}, type=${type}, ${before}: the page's ask`, async () => {
          const who = await ready();
          const ask = async () =>
            (await bodyOf(
              await m.heldRoute.POST(req('/api/adult-check/held', who.headers, { urls: [clipAs(type)] }))
            )).held as { url: string }[];
          assert.deepEqual((await ask()).map(item => item.url), [clipAs(type)]);
          await checkPasses();
          assert.deepEqual(await ask(), [], 'cleared: it goes');
        });

        it(`${mode}, type=${type}, ${before}: a film`, async () => {
          const who = await ready();
          const film = () =>
            m.filmExport.POST(
              req('/api/film/export', who.headers, { recipe: recipe(clipAs(type)), name: 'x' })
            );
          assert.equal((await film()).status, 409);
          await checkPasses();
          assert.notEqual((await film()).status, 409, 'cleared: it goes');
        });

        it(`${mode}, type=${type}, ${before}: a cloud extend`, async () => {
          const who = await ready();
          const read = () => m.parentClip.readParentClip(clipAs(type), 'http://castcut.test', who.userId);
          await assert.rejects(read);
          await checkPasses();
          assert.equal(Buffer.from((await read()).bytes).toString(), 'old luma clip');
        });

        it(`${mode}, type=${type}, ${before}: the ZIP's reader, and a ZIP`, async () => {
          const who = as(mode);
          await oldFalStill();
          if (before === 'waiting') {
            const url = `/api/fal/view?filename=${FAL_STILL}&subfolder=${FAL_SUB}`;
            assert.equal((await m.falView.GET(req(url, who.headers))).status, 200);
          }
          const read = () =>
            m.output.fetchEngineOutputBuffer({
              engineId: 'fal',
              filename: FAL_STILL,
              subfolder: FAL_SUB,
              type: type as 'temp',
              reader: who.userId ? { kind: 'user', id: who.userId } : { kind: 'local' },
              leaving: true,
            });
          await assert.rejects(read, { name: 'ComfyFileRefused' });
          const zipped = async () => {
            const entry = {
              id: 'zip-cloud',
              promptId: 'fal-ai/flux/schnell::req-old1',
              engineId: 'fal',
              status: 'completed',
              images: [{ filename: FAL_STILL, subfolder: FAL_SUB, type }],
            };
            const job = m.archiveJob.createGalleryArchiveJob({
              ownerId: who.userId ?? '_global',
              total: 1,
            });
            await m.archiveJob.runGalleryArchiveJob(job.id, [entry] as never);
            const zip = m.archiveJob.getGalleryArchiveZipPath(job.id);
            return zip ? fs.readFileSync(zip).includes(FAL_STILL) : false;
          };
          assert.equal(await zipped(), false);
          await checkPasses();
          assert.equal((await read())?.buffer.toString(), 'old fal still');
          // A type no file has isn't read for a ZIP at all, as before.
          assert.equal(await zipped(), type !== 'OUTPUT');
        });
      }
    }

    it(`${mode}: a Gallery copy kept by such an address is held by its entry`, async () => {
      const who = as(mode);
      await oldFalStill();
      const kept = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'kept-cloud',
          engineId: 'fal',
          filename: FAL_STILL,
          subfolder: FAL_SUB,
          type: 'temp',
        })
      );
      assert.equal(kept.status, 200, JSON.stringify(await bodyOf(kept)));
      const held = () => m.heldServer.adultHeldIndexFor(who.userId).held({ entryId: 'kept-cloud' });
      assert.equal(held(), true);
      await checkPasses();
      assert.equal(held(), false);
    });
  }
});

describe('fail closed', () => {
  it('a check that can’t run stays held and is counted for the administrator', async () => {
    signIn();
    m.untraced.setUntracedCheckDepsForTests(cleanStillsPass({
      classify: async () => ({ flag: 'unknown', why: 'no model' }) as never,
      ask: async () => {
        throw new Error('no vision model');
      },
      askClip: async () => null,
      passes: () => false,
      log: () => {},
    }));
    engineFiles[OLD_CLIP] = 'old clip bytes';
    const cookie = signIn();
    await m.diffusersView.GET(req(OLD_URL, { cookie: cookie.alice! }));
    await m.untraced.untracedChecksIdle();
    m.held.resetAdultHeldRegisterCache();
    assert.equal(m.heldServer.adultHeldIndexFor('alice').held({ url: OLD_URL }), true);
    assert.ok(m.held.adultPendingCountForUser('alice') >= 1);
  });
});

/** A links row that won't decode (the store corrupted): AdultRegisterUnreadable on read. */
function breakLinks(userId: string | null) {
  m.db
    .getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run(userId ? `user:${userId}` : 'global', 'adult-derived-links', '{not json', Date.now());
  m.held.resetAdultHeldRegisterCache();
}

describe('reviewer follow-ups', () => {
  for (const mode of MODES) {
    it(`${mode}: a kept copy whose link can't be written isn't kept`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      breakLinks(who.userId);
      const refused = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'kept-2',
          engineId: 'diffusers',
          filename: OLD_CLIP,
          subfolder: '',
          type: 'output',
        })
      );
      // Refused, never kept: 503 at the link (sign-in on), or earlier — with sign-in off the shared
      // list is the one whose links won't read, so the file's own hold can't be written (refused).
      assert.ok([503, 404].includes(refused.status), String(refused.status));
      const stored = path.join(tempDir, 'gallery-media');
      const kept = fs.existsSync(stored)
        ? fs.readdirSync(stored, { recursive: true }).map(String).filter(name => name.includes('kept-2'))
        : [];
      assert.deepEqual(kept, []);
    });

    it(`${mode}: the page's engine name isn't trusted — an unknown one is read, and linked, as ComfyUI's`, async () => {
      const who = as(mode);
      comfyFiles[COMFY_STILL] = 'untraced still';
      const kept = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'kept-3',
          engineId: 'not-an-engine',
          filename: COMFY_STILL,
          subfolder: '',
          type: 'output',
        })
      );
      assert.equal(kept.status, 200, JSON.stringify(await bodyOf(kept)));
      assert.equal(m.heldServer.adultHeldIndexFor(who.userId).held({ entryId: 'kept-3' }), true);
    });

    it(`${mode}: a Gallery ZIP with a just-read untraced take doesn't leave`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      await m.diffusersView.GET(req(OLD_URL, who.headers));
      const refused = await m.heldServer.refuseHeldZipDownload(who.userId, {
        entries: [{ entryId: 'zip-1', urls: [OLD_URL] }],
      });
      assert.equal(refused?.status, 409);
    });

    it(`${mode}: a film to share that can't be read isn't shared (503), here and in the held check`, async () => {
      const who = as(mode);
      const unreadable = () => {
        throw new Error('the store is gone');
      };
      const { untracedFilmShareRefusal } = await import('./untraced-egress-server');
      assert.equal(
        (await untracedFilmShareRefusal(who.userId, 'film-x', 'review link', unreadable))?.status,
        503
      );
      // The held check, with something on the list (an empty list asks nothing).
      engineFiles[OLD_CLIP] = 'old clip bytes';
      await m.diffusersView.GET(req(OLD_URL, who.headers));
      assert.equal(
        (await m.heldServer.adultHeldFilmRefusal(who.userId, 'film-x', 'review link', {
          readEntries: unreadable,
        }))?.status,
        503
      );
    });

    it(`${mode}: a review link's answer is kept a minute, not read again for each request`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      m.gallery.upsertGalleryEntries(who.userId ?? '', [
        {
          id: 'film-2',
          promptId: 'film-2',
          createdAt: Date.now(),
          status: 'completed',
          images: [],
          cutRecipe: recipe(OLD_URL),
        },
      ]);
      const { untracedReviewRefusal, resetUntracedReviewAnswersForTests } = await import(
        './untraced-egress-server'
      );
      resetUntracedReviewAnswersForTests();
      const now = Date.now();
      assert.equal((await untracedReviewRefusal(who.userId, 'film-2', now))?.status, 409);
      const reads = () => asked.filter(line => line.includes('/v1/view')).length;
      const before = reads();
      assert.equal((await untracedReviewRefusal(who.userId, 'film-2', now + 1000))?.status, 409);
      assert.equal(reads(), before, 'not read again within the minute');
      await untracedReviewRefusal(who.userId, 'film-2', now + 61_000);
      assert.ok(reads() > before, 'read again after it');
    });
  }

  it('sign-in on: links that can’t be read hold everything a route would send out', async () => {
    signIn();
    engineFiles[OLD_CLIP] = 'old clip bytes';
    const cookie = signIn();
    // Something on the shared list (the untraced hold), so this user's links are followed into it.
    await m.diffusersView.GET(req(OLD_URL, { cookie: cookie.alice! }));
    breakLinks('alice');
    const index = m.heldServer.adultHeldIndexFor('alice');
    assert.equal(index.unreadable, true);
    assert.equal(index.held({ url: '/api/comfyui/view?filename=anything.png' }), true);
  });

  it('ComfyUI files keep their hold id and check record (no change for them)', async () => {
    const file = { filename: COMFY_STILL, subfolder: '', type: 'output' };
    const key = m.check.adultFileKey(file)!;
    const sha = m.seal.sha256Hex(new TextEncoder().encode('untraced still'));
    // Read clean before this release, under the bare file key: still clear, no new hold.
    m.owners.writeComfyFileCheck(key, sha, 'clear', 'clean');
    const state = m.untraced.ensureUntracedFileCheck({
      file,
      sha256: sha,
      load: async () => new TextEncoder().encode('untraced still'),
    });
    assert.equal(state, 'clear');
    assert.deepEqual(Object.keys(m.held.readAdultHeldRegister('').entries), []);
    // A new one is held under `untraced:<key>`, as before.
    const other = { filename: 'ComfyUI_00043_.png', subfolder: '', type: 'output' };
    const otherKey = m.check.adultFileKey(other)!;
    m.untraced.ensureUntracedFileCheck({
      file: other,
      sha256: sha,
      load: async () => new TextEncoder().encode('untraced still'),
    });
    assert.deepEqual(Object.keys(m.held.readAdultHeldRegister('').entries), [
      `untraced:${otherKey}`,
    ]);
  });
});

describe('files built in the page (a Gallery or Story ZIP, a LoRA dataset) ask as the server ZIP does', () => {
  /** The page's ask, answered by the real route as this user (page-export-held.ts). */
  const pageFetch = (who: { headers: Record<string, string> }) =>
    (async (input: string | URL | Request, init?: RequestInit) =>
      m.heldRoute.POST(
        req(String(input), who.headers, JSON.parse(String(init?.body ?? '{}')))
      )) as typeof fetch;
  const WITHHELD = { filename: 'ComfyUI_withheld_.png', subfolder: '', type: 'output' };
  const WITHHELD_URL = `/api/comfyui/view?filename=${WITHHELD.filename}&subfolder=&type=output`;
  const CLEAR = { filename: 'ComfyUI_clear_.png', subfolder: '', type: 'output' };
  const CLEAR_URL = `/api/comfyui/view?filename=${CLEAR.filename}&subfolder=&type=output`;

  for (const mode of MODES) {
    it(`${mode}: withheld (by its file or its take), waiting, and clear — the same takes the server ZIP leaves out`, async () => {
      const who = as(mode);
      m.held.recordAdultHeldFile(who.userId, 'zip-w', { file: WITHHELD, promptId: 'p-w' }, 'withheld');
      m.owners.recordComfyFileOwner(CLEAR, who.userId, 'output');
      comfyFiles[CLEAR.filename] = 'clear still';
      engineFiles[OLD_CLIP] = 'old clip bytes';
      await m.diffusersView.GET(req(OLD_URL, who.headers));
      const takeOf = (id: string) => `/api/gallery/media/${id}?variant=original`;

      const answer = await m.pageHeld.askServerHeld(
        [WITHHELD_URL, takeOf('zip-w'), OLD_URL, CLEAR_URL, takeOf('nothing-held')],
        { fetcher: pageFetch(who) }
      );
      const reason = (url: string) => m.pageHeld.heldReasonOf(answer, [url]);
      assert.equal(reason(WITHHELD_URL), 'withheld', 'by its file');
      assert.equal(reason(takeOf('zip-w')), 'withheld', 'by its take');
      assert.equal(reason(OLD_URL), 'waiting');
      // P3 item 5: a job's output waits once for the server's picture check (this ask started
      // it); it goes once the check lets it go (below).
      assert.equal(reason(CLEAR_URL), 'waiting-server', 'said as the server’s check');
      assert.equal(reason(takeOf('nothing-held')), null);

      // The server's own ZIP of the withheld take: left out, as the page leaves it out.
      const zip = await m.archive.POST(
        req('/api/gallery/archive', who.headers, {
          entries: [{ id: 'zip-w', promptId: 'p-w', images: [WITHHELD] }],
        })
      );
      assert.equal(zip.status, 409);
      assert.equal((await bodyOf(zip)).adultHeldLeftOut, 1);

      // Once the check lets the waiting ones go, the page may pack them.
      await checkPasses();
      const later = await m.pageHeld.askServerHeld([OLD_URL, CLEAR_URL], { fetcher: pageFetch(who) });
      assert.equal(m.pageHeld.heldReasonOf(later, [OLD_URL]), null);
      // P3 item 5: the job's output, too, once its check passed.
      assert.equal(m.pageHeld.heldReasonOf(later, [CLEAR_URL]), null);
    });

    it(`${mode}: a kept copy held only for its picture check is said as waiting, not withheld`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const kept = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'kept-page',
          engineId: 'diffusers',
          filename: OLD_CLIP,
          subfolder: '',
          type: 'output',
        })
      );
      assert.equal(kept.status, 200, JSON.stringify(await bodyOf(kept)));
      const url = '/api/gallery/media/kept-page?variant=original';
      const answer = await m.pageHeld.askServerHeld([url], { fetcher: pageFetch(who) });
      assert.equal(m.pageHeld.heldReasonOf(answer, [url]), 'waiting');
      const tally = new m.pageHeld.LeftOutTally();
      tally.add('waiting');
      assert.match(tally.message({ waitingNoun: 'take' }), /^1 take left out — still waiting/);
    });

    it(`${mode}: the check can't run here yet — the page is told, and says so`, async () => {
      const who = as(mode);
      m.ready.setPictureCheckReadyForTests(false);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      await m.diffusersView.GET(req(OLD_URL, who.headers));
      const answer = await m.pageHeld.askServerHeld([OLD_URL], { fetcher: pageFetch(who) });
      assert.match(answer.checkNote, /picture check can’t run yet/);
    });
  }

  it('sign-in on, signed out: no answer, so the page builds nothing', async () => {
    signIn();
    await assert.rejects(
      () => m.pageHeld.askServerHeld([CLEAR_URL], { fetcher: pageFetch({ headers: {} }) }),
      /This ZIP can't leave the app/
    );
  });

  it("sign-in on: one account's picture isn't another's to pack — the reader refuses it", async () => {
    const cookie = signIn();
    m.owners.recordComfyFileOwner(CLEAR, 'alice', 'output');
    comfyFiles[CLEAR.filename] = 'alice still';
    const mine = await m.comfyView.GET(req(CLEAR_URL, { cookie: cookie.alice! }));
    assert.equal(mine.status, 200);
    const theirs = await m.comfyView.GET(req(CLEAR_URL, { cookie: cookie.bob! }));
    assert.equal(theirs.status, 404);
  });
});

/**
 * The page's network: its held ask goes to the real route as this user; the media it fetches
 * (relative addresses) are recorded and answered; the server's own reads go to the stand-ins.
 */
function pageNetwork(who: { headers: Record<string, string> }) {
  const serverFetch = globalThis.fetch;
  const fetched: string[] = [];
  const page = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/adult-check/held') {
      return m.heldRoute.POST(req(url, who.headers, JSON.parse(String(init?.body ?? '{}'))));
    }
    if (url.startsWith('/')) {
      fetched.push(url);
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }
    return serverFetch(input, init);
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
      value: { setTimeout: () => 0 },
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


describe('the exports themselves, with the addresses they build, answered by the server', () => {
  type Entry = import('../gallery/comfyui-gallery-entry').ComfyGalleryEntry;
  const comfyTake = {
    id: 'take-comfy',
    promptId: 'p-comfy',
    prompt: 'a courier',
    comfyUrl: COMFY,
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: COMFY_STILL, subfolder: '', type: 'output' }],
  } as Entry;
  const diffusersTake = {
    id: 'take-diffusers',
    promptId: 'p-diffusers',
    prompt: 'a courier',
    comfyUrl: DIFFUSERS,
    engineId: 'diffusers',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: OLD_CLIP, subfolder: '', type: 'output' }],
  } as Entry;

  for (const mode of MODES) {
    it(`${mode}: Gallery ZIP — untraced ComfyUI and Diffusers takes wait, never fetched`, async () => {
      const who = as(mode);
      comfyFiles[COMFY_STILL] = 'untraced still';
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const net = pageNetwork(who);
      const undo = domStubs();
      try {
        const { downloadGalleryZipBundle } = await import('../gallery/zip-export');
        const result = await downloadGalleryZipBundle([comfyTake, diffusersTake], {
          fetcher: net.page,
        });
        assert.deepEqual(net.fetched, []);
        assert.equal(result.leftOut, 2);
        assert.match(result.message, /^2 takes left out — still waiting for the picture check/);
      } finally {
        undo();
      }
    });

    it(`${mode}: Gallery ZIP — a take the server can't read just now is left out, though the page could fetch it`, async () => {
      const who = as(mode);
      // No one traced to it, and ComfyUI doesn't answer the server for it (gone or busy): the
      // page's own fetch would still get bytes.
      delete comfyFiles[COMFY_STILL];
      const net = pageNetwork(who);
      const undo = domStubs();
      try {
        const { downloadGalleryZipBundle } = await import('../gallery/zip-export');
        const result = await downloadGalleryZipBundle([comfyTake], { fetcher: net.page });
        assert.deepEqual(net.fetched, [], 'never fetched by the page');
        assert.equal(result.leftOut, 1);
        assert.equal(
          result.message,
          "1 take left out — it couldn't be checked just now. Try again in a minute."
        );
      } finally {
        undo();
      }
    });

    it(`${mode}: Gallery ZIP — a take from its kept copy goes though its engine file can't be read just now`, async () => {
      const who = as(mode);
      // Kept on the server, and its check passed; then ComfyUI stops answering for the file. The
      // server's ZIP packs the kept copy without reading the engine file: the page does too.
      const kept = {
        ...comfyTake,
        id: 'take-kept',
        promptId: 'p-take-kept',
        durableOriginalPath: 'gallery-media/x/take-kept/original-0.png',
      } as Entry;
      m.gallery.upsertGalleryEntries(who.userId ?? '', [kept as never]);
      comfyFiles[COMFY_STILL] = 'untraced still';
      const persisted = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'take-kept',
          filename: COMFY_STILL,
          subfolder: '',
          type: 'output',
        })
      );
      assert.equal(persisted.status, 200, JSON.stringify(await bodyOf(persisted)));
      await checkPasses();
      delete comfyFiles[COMFY_STILL];
      const net = pageNetwork(who);
      const undo = domStubs();
      try {
        const { downloadGalleryZipBundle } = await import('../gallery/zip-export');
        const result = await downloadGalleryZipBundle([kept, comfyTake], { fetcher: net.page });
        assert.deepEqual(
          net.fetched.map(url => url.split('?')[0]),
          ['/api/gallery/media/take-kept'],
          'the kept copy only'
        );
        // The take with no kept copy is still left out: nothing the server could read.
        assert.equal(result.leftOut, 1);
        assert.equal(
          result.message,
          "1 take left out — it couldn't be checked just now. Try again in a minute."
        );
      } finally {
        undo();
      }
    });

    it(`${mode}: Story bundle — a still and a clip at the Gallery's own addresses wait`, async () => {
      const who = as(mode);
      comfyFiles[COMFY_STILL] = 'untraced still';
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const net = pageNetwork(who);
      const undo = domStubs();
      try {
        const gallery = await import('../gallery/comfyui-gallery');
        const { downloadRoleplayStoryBundle } = await import('../story/roleplay-export');
        const stillUrl = gallery.galleryEntryLightboxUrls(comfyTake)[0]!;
        const clipUrl = gallery.galleryEntryPrimaryViewUrl(diffusersTake)!;
        const result = await downloadRoleplayStoryBundle({
          story: [
            {
              id: 'b1',
              title: 'One',
              blurb: 'x',
              at: 0,
              stillStatus: 'completed',
              imageUrl: stillUrl,
              clipStatus: 'completed',
              clipUrl,
            },
          ],
          fetcher: net.page,
        });
        assert.deepEqual(net.fetched, []);
        assert.equal(result.adultHeldLeftOut, 2);
        assert.match(result.message, /^2 items left out — still waiting for the picture check/);
      } finally {
        undo();
      }
    });

    it(`${mode}: LoRA dataset — an untraced ComfyUI still waits, never fetched or captioned`, async () => {
      const who = as(mode);
      comfyFiles[COMFY_STILL] = 'untraced still';
      const net = pageNetwork(who);
      const undo = domStubs();
      globalThis.fetch = net.page;
      try {
        const { downloadLoraDatasetZip } = await import('../gallery/lora-dataset-export');
        const result = await downloadLoraDatasetZip([comfyTake], { captionMode: 'vision' });
        assert.deepEqual(net.fetched, []);
        assert.equal(result.count, 0);
        assert.match(result.leftOutMessage ?? '', /^1 picture left out — still waiting/);
      } finally {
        undo();
      }
    });
  }
});

describe('single saves from the page ask the server too, and say why they are refused', () => {
  type Entry = import('../gallery/comfyui-gallery-entry').ComfyGalleryEntry;
  const WITHHELD = { filename: 'ComfyUI_single_withheld_.png', subfolder: '', type: 'output' };
  const CLEAR = { filename: 'ComfyUI_single_clear_.png', subfolder: '', type: 'output' };
  const viewOf = (file: { filename: string }) =>
    `/api/comfyui/view?filename=${file.filename}&subfolder=&type=output`;
  const take = (id: string, file: { filename: string; subfolder: string; type: string }) =>
    ({
      id,
      promptId: `p-${id}`,
      prompt: 'a courier',
      comfyUrl: COMFY,
      status: 'completed',
      queuedAt: 1,
      images: [file],
    }) as Entry;

  /** The fixture's held, waiting and clear pictures for `who`. */
  function seed(who: Who) {
    m.held.recordAdultHeldFile(who.userId, 'single-w', { file: WITHHELD }, 'withheld');
    m.owners.recordComfyFileOwner(CLEAR, who.userId, 'output');
    comfyFiles[CLEAR.filename] = 'clear still';
    // P3 item 5: a job's output gets the server's picture check before it first leaves. The clear
    // picture here is the one that goes: its own check stands in as already passed for its bytes.
    stillPassed(m.owners,
      m.check.adultFileKey(CLEAR)!,
      m.seal.sha256Hex(new TextEncoder().encode('clear still')));
    comfyFiles[COMFY_STILL] = 'untraced still';
    engineFiles[OLD_CLIP] = 'old clip bytes';
  }

  /** Run with the page's network as the global fetch (helpers that take no fetcher). */
  async function withPageFetch<T>(who: Who, run: (fetched: string[]) => Promise<T>): Promise<T> {
    const net = pageNetwork(who);
    const serverFetch = globalThis.fetch;
    globalThis.fetch = net.page;
    try {
      return await run(net.fetched);
    } finally {
      globalThis.fetch = serverFetch;
    }
  }

  for (const mode of MODES) {
    it(`${mode}: Gallery single download — held refused with its reason, never fetched; clear saved`, async () => {
      const who = as(mode);
      seed(who);
      const undo = domStubs();
      try {
        const { downloadGalleryImage } = await import('../gallery/comfyui-gallery-export');
        const net = pageNetwork(who);
        await assert.rejects(
          () => downloadGalleryImage(take('single-w', WITHHELD), 0, { fetcher: net.page }),
          /^Error: 1 withheld picture left out — the adult check hasn't passed it\.$/
        );
        await assert.rejects(
          () => downloadGalleryImage(take('single-u', { filename: COMFY_STILL, subfolder: '', type: 'output' }), 0, { fetcher: net.page }),
          /^Error: 1 picture left out — still waiting for the picture check/
        );
        assert.deepEqual(net.fetched, []);
        await downloadGalleryImage(take('single-c', CLEAR), 0, { fetcher: net.page });
        assert.deepEqual((net.fetched as string[]).map(url => url.split('&comfyUrl')[0]), [viewOf(CLEAR)]);
      } finally {
        undo();
      }
    });

    it(`${mode}: Gallery Download images — held and waiting left out and counted, the clear one saved`, async () => {
      const who = as(mode);
      seed(who);
      const undo = domStubs();
      try {
        const { downloadGalleryImagesSequential } = await import('../gallery/comfyui-gallery-export');
        const net = pageNetwork(who);
        const result = await downloadGalleryImagesSequential(
          [
            take('seq-w', WITHHELD),
            take('seq-u', { filename: COMFY_STILL, subfolder: '', type: 'output' }),
            take('seq-c', CLEAR),
          ],
          { fetcher: net.page, pauseMs: 0 }
        );
        assert.equal(result.downloaded, 1);
        assert.equal(result.leftOut, 2);
        assert.match(result.message, /^1 withheld picture left out — the adult check hasn't passed it\. 1 take left out — still waiting/);
        assert.equal(net.fetched.length, 1);
        assert.match(net.fetched[0]!, /ComfyUI_single_clear_/);
      } finally {
        undo();
      }
    });

    it(`${mode}: Story single download — a waiting clip is refused with its reason`, async () => {
      const who = as(mode);
      seed(who);
      const undo = domStubs();
      try {
        const { downloadRoleplayUrl } = await import('../story/roleplay-export');
        const net = pageNetwork(who);
        await assert.rejects(
          () => downloadRoleplayUrl(OLD_URL, 'clip.mp4', { fetcher: net.page }),
          /^Error: 1 picture left out — still waiting for the picture check/
        );
        assert.deepEqual(net.fetched, []);
      } finally {
        undo();
      }
    });

    it(`${mode}: poster (Story, Day) — made from a withheld still: refused before it is drawn`, async () => {
      const who = as(mode);
      seed(who);
      const undo = domStubs();
      try {
        const { exportFilmPoster } = await import('../film/poster');
        await withPageFetch(who, async fetched => {
          await assert.rejects(
            () => exportFilmPoster({ imageUrl: viewOf(WITHHELD), characterName: 'Nora' }),
            /^Error: 1 withheld picture left out/
          );
          assert.deepEqual(fetched, []);
        });
      } finally {
        undo();
      }
    });

    it(`${mode}: a film recorded in the page — refused as the film route refuses`, async () => {
      const who = as(mode);
      seed(who);
      const { refuseServerHeldFilmShots } = await import('../video/assemble');
      await withPageFetch(who, async () => {
        await assert.rejects(
          () => refuseServerHeldFilmShots([{ url: OLD_URL, kind: 'clip', title: 'Old clip' } as never]),
          /^Error: This film can't leave the app yet: 1 shot is waiting for the picture check/
        );
        await assert.rejects(
          () =>
            refuseServerHeldFilmShots([
              { url: viewOf(WITHHELD), kind: 'still', title: 'Held still' } as never,
              { url: viewOf(CLEAR), kind: 'still', title: 'Clear still' } as never,
            ]),
          /1 shot \(Held still\) is withheld or not passed by the adult check/
        );
        await assert.rejects(
          () =>
            refuseServerHeldFilmShots([
              { url: 'blob:http://castcut.local/1', kind: 'clip', title: 'Stitched' } as never,
              { url: viewOf(CLEAR), kind: 'still', title: 'Clear still' } as never,
            ]),
          /^Error: This film can't leave the app: 1 shot was made in the page or comes from outside the app, so the picture check can't clear it\.$/
        );
        await refuseServerHeldFilmShots([{ url: viewOf(CLEAR), kind: 'still', title: 'Clear' } as never]);
      });
    });

    it(`${mode}: a film recorded in the page — a job's output waits once for the server's picture check`, async () => {
      const who = as(mode);
      seed(who);
      // P3 item 5: an output of a job the app queued, with no verdict yet for its bytes.
      const JOB = { filename: 'ComfyUI_single_job_.png', subfolder: '', type: 'output' };
      m.owners.recordComfyFileOwner(JOB, who.userId, 'output');
      comfyFiles[JOB.filename] = 'job still';
      const { refuseServerHeldFilmShots } = await import('../video/assemble');
      await withPageFetch(who, async () => {
        await assert.rejects(
          () => refuseServerHeldFilmShots([{ url: viewOf(JOB), kind: 'still', title: 'Job' } as never]),
          (error: Error) =>
            /1 picture is waiting for the server’s picture check/.test(error.message) &&
            !/couldn’t tell where/.test(error.message)
        );
      });
      await checkPasses();
      await withPageFetch(who, async () => {
        await refuseServerHeldFilmShots([{ url: viewOf(JOB), kind: 'still', title: 'Job' } as never]);
      });
    });

    it(`${mode}: Cut frame — from a withheld still framed in the page, or a waiting one: refused, said why`, async () => {
      const who = as(mode);
      seed(who);
      comfyFiles[COMFY_STILL] = 'untraced still';
      const { cutFrameSources, refuseHeldCutFrame } = await import('../film/cut-frame-sources');
      const net = pageNetwork(who);
      const options = { fetcher: net.page, pageHeld: () => false };
      // Framing cropped it in the page: the frame is asked about by its address from before.
      const [held] = cutFrameSources([{ url: viewOf(WITHHELD) }], [{ url: 'blob:http://castcut.local/crop' }]);
      await assert.rejects(
        () => refuseHeldCutFrame(held!, null, options),
        /^Error: 1 withheld picture left out — the adult check hasn't passed it\.$/
      );
      const [waits] = cutFrameSources([{ url: COMFY_URL }], [{ url: COMFY_URL }]);
      await assert.rejects(
        () => refuseHeldCutFrame(waits!, null, options),
        /^Error: 1 picture left out — still waiting for the picture check/
      );
      const [clear] = cutFrameSources([{ url: viewOf(CLEAR) }], [{ url: 'blob:http://castcut.local/c' }]);
      await refuseHeldCutFrame(clear!, null, options);
      assert.deepEqual(net.fetched, []);
    });

    it(`${mode}: a poster or film from a file the app ships (a sample, a wardrobe thumb) goes, as on the server`, async () => {
      const who = as(mode);
      seed(who);
      const { refuseHeldPageSave } = await import('../gallery/page-export-held');
      const { refuseServerHeldFilmShots } = await import('../video/assemble');
      const net = pageNetwork(who);
      const options = { fetcher: net.page, pageHeld: () => false, what: 'poster' };
      // The app's own files: no one made them, so no list or check names them (the server's routes
      // let them go). Story's poster from a wardrobe thumb; Short's first cut from the samples.
      await refuseHeldPageSave(['/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp'], options);
      await refuseHeldPageSave(['/samples/day-night.webp'], options);
      await withPageFetch(who, () =>
        refuseServerHeldFilmShots([
          { url: '/samples/day-sample-reel.mp4', kind: 'clip', title: 'Sample' } as never,
          { url: viewOf(CLEAR), kind: 'still', title: 'Clear' } as never,
        ])
      );
      // Not the app's own: still refused — from outside, made in the page, or the image route
      // wrapping an engine file.
      for (const url of [
        'https://elsewhere.example/still.png',
        'blob:http://castcut.local/still',
        `/_next/image?url=${encodeURIComponent(viewOf(WITHHELD))}&w=640&q=75`,
        '/samples/../api/comfyui/view?x=1',
      ]) {
        await assert.rejects(
          () => refuseHeldPageSave([url], options),
          /left out/,
          url
        );
      }
      await assert.rejects(
        () =>
          withPageFetch(who, () =>
            refuseServerHeldFilmShots([
              { url: '/samples/day-sample-reel.mp4', kind: 'clip', title: 'Sample' } as never,
              { url: viewOf(WITHHELD), kind: 'still', title: 'Held' } as never,
            ])
          ),
        /Held/
      );
      assert.deepEqual(net.fetched, []);
    });

    it(`${mode}: wardrobe pack — a held photo and one waiting for its check stay out, counted`, async () => {
      const who = as(mode);
      seed(who);
      const upload = { filename: 'garment-clear.png', subfolder: '', type: 'input' };
      m.owners.recordComfyFileOwner(upload, who.userId, 'upload');
      comfyFiles[upload.filename] = 'garment bytes';
      // An own upload goes once its picture check has passed it (tool-output-check.ts).
      const { adultFileKey } = await import('../gallery/adult-check');
      const { sha256Hex } = await import('../gallery/adult-seal-server');
      m.owners.writeComfyFileCheck(
        adultFileKey(upload)!,
        sha256Hex(new TextEncoder().encode('garment bytes')),
        'clear',
        'passed'
      );
      comfyFiles['garment-untraced.png'] = 'garment from elsewhere';
      const undo = domStubs();
      try {
        const { exportWardrobePack } = await import('../wardrobe/pack-client');
        await withPageFetch(who, async fetched => {
          const result = await exportWardrobePack('clothing', {
            saved: [
              { label: 'Held', text: 'a coat', imageFilename: 'garment-held.png', imageUrl: viewOf(WITHHELD) },
              { label: 'Waiting', text: 'a hat', imageFilename: 'garment-untraced.png' },
              { label: 'Clear', text: 'a scarf', imageFilename: upload.filename },
            ],
          });
          assert.equal(result.exported, 1);
          assert.equal(result.leftOut, 2);
          assert.match(
            result.message,
            /^1 withheld picture left out — the adult check hasn't passed it\. 1 picture left out — still waiting for the picture check/
          );
          assert.equal(fetched.length, 1);
          assert.match(fetched[0]!, /garment-clear\.png/);
        });
      } finally {
        undo();
      }
    });

    it(`${mode}: a take held only by its entry's record (no file keys) is left out of the page ZIP`, async () => {
      const who = as(mode);
      seed(who);
      m.held.recordAdultHeldPush(who.userId, [
        { id: 'entry-only', promptId: 'p-entry-only', images: [], adultCheck: { state: 'withheld', at: 1 } } as never,
      ]);
      m.held.resetAdultHeldRegisterCache();
      const record = m.held.readAdultHeldRegister(who.userId).entries['entry-only'];
      assert.deepEqual(record?.k, [], 'held by its entry and job only');
      const undo = domStubs();
      try {
        const { downloadGalleryZipBundle } = await import('../gallery/zip-export');
        const net = pageNetwork(who);
        const kept = {
          ...take('entry-only', CLEAR),
          durableOriginalPath: 'gallery-media/x/entry-only/original-0.png',
        } as Entry;
        // Its own file is clear: only the entry's record holds it.
        const own = await m.pageHeld.askServerHeld([viewOf(CLEAR)], { fetcher: net.page });
        assert.equal(own.held.size, 0);
        const result = await downloadGalleryZipBundle([kept], { fetcher: net.page });
        assert.deepEqual(net.fetched, []);
        assert.equal(result.leftOut, 1);
        assert.match(result.message, /^1 withheld picture left out/);
      } finally {
        undo();
      }
    });

    it(`${mode}: a Cut package with a kept copy waiting for its check: refused, said as waiting`, async () => {
      const who = as(mode);
      engineFiles[OLD_CLIP] = 'old clip bytes';
      const kept = await m.persist.POST(
        req('/api/gallery/media/persist', who.headers, {
          galleryEntryId: 'kept-cut',
          engineId: 'diffusers',
          filename: OLD_CLIP,
          subfolder: '',
          type: 'output',
        })
      );
      assert.equal(kept.status, 200);
      const { buildCutPackage } = await import('../film/cut-package-client');
      const net = pageNetwork(who);
      const cut = {
        sources: ['scenes'],
        extras: [
          { key: 'x:1', kind: 'media', title: 'Kept', url: '/api/gallery/media/kept-cut?variant=original', shotKind: 'clip' },
        ],
        options: { crossfadeSec: 0 },
      };
      await assert.rejects(
        buildCutPackage({
          cut: cut as never,
          name: 'Pack',
          full: true,
          heldIndex: { size: 0, held: () => false, heldBy: () => null, state: () => null },
          fetcher: net.page,
        }),
        (error: Error) =>
          /can't leave the app: 1 shot/.test(error.message) &&
          /1 shot: waiting for the picture check \(the app couldn’t tell where it came from\)\./.test(error.message)
      );
      assert.deepEqual(net.fetched, []);
    });
  }
});
