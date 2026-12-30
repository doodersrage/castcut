/**
 * The app's own kept pictures on their way out: a Gallery entry's kept copy (a ZIP, a Pictures
 * backup) and the identity lock (a backup, a cloud engine). One whose source no one could be
 * traced to waits for its picture check, left out and counted with the reason; the identity lock
 * follows what it was saved from. Each with sign-in off and on.
 */

import { cleanStillsPass, stillPassed } from './clean-stills-harness';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { adultFileKey } from '../gallery/adult-check';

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
  access: typeof import('../comfyui/file-access-server');
  held: typeof import('../sqlite/adult-held');
  heldServer: typeof import('../gallery/adult-held-server');
  seal: typeof import('../gallery/adult-seal-server');
  untraced: typeof import('./untraced-file-check-server');
  backup: typeof import('../storage/media-backup-server');
  gallery: typeof import('../sqlite/gallery');
  media: typeof import('../gallery/media-store');
  archiveJob: typeof import('../gallery/archive-job');
  persist: typeof import('../../app/api/gallery/media/persist/route');
  identity: typeof import('../../app/api/gallery/media/identity/route');
  backupRoute: typeof import('../../app/api/storage/media-backup/route');
  archive: typeof import('../../app/api/gallery/archive/route');
  archiveStatus: typeof import('../../app/api/gallery/archive/[jobId]/route');
  archiveDownload: typeof import('../../app/api/gallery/archive/[jobId]/download/route');
  falUpload: typeof import('../../app/api/fal/upload/route');
};
let m: Mods;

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
  untraced: await import('./untraced-file-check-server'),
  backup: await import('../storage/media-backup-server'),
  gallery: await import('../sqlite/gallery'),
  media: await import('../gallery/media-store'),
  archiveJob: await import('../gallery/archive-job'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  identity: await import('../../app/api/gallery/media/identity/route'),
  backupRoute: await import('../../app/api/storage/media-backup/route'),
  archive: await import('../../app/api/gallery/archive/route'),
  archiveStatus: await import('../../app/api/gallery/archive/[jobId]/route'),
  archiveDownload: await import('../../app/api/gallery/archive/[jobId]/download/route'),
  falUpload: await import('../../app/api/fal/upload/route'),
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

/** A links row that won't decode (the store corrupted): AdultRegisterUnreadable on read. */
function breakLinks(userId: string | null) {
  m.db
    .getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run(userId ? `user:${userId}` : 'global', 'adult-derived-links', '{not json', Date.now());
  m.held.resetAdultHeldRegisterCache();
}

const view = (filename: string) => `/api/comfyui/view?filename=${filename}&subfolder=&type=output`;
const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const refresh = () => {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
};

/** A Gallery entry on the server with its kept copies, as one kept before copies were linked. */
function keep(who: Who, id: string, names: string[], traced = false) {
  // The one pass over what saved data names has run: an entry saved since isn't traced by it.
  m.owners.ensureComfyOwnerBackfill();
  const images = names.map(file);
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      id,
      promptId: `job-${id}`,
      prompt: 'a street',
      status: 'completed',
      queuedAt: 1,
      comfyUrl: COMFY,
      images,
    } as never,
  ]);
  names.forEach((filename, index) => {
    m.media.persistGalleryOriginalFile({
      userId: who.userId,
      entryId: id,
      index,
      buffer: Buffer.from(`bytes of ${filename}`),
      contentType: 'image/png',
      filename,
    });
    if (traced) m.owners.recordComfyFileOwner(file(filename), who.userId ?? '', 'output');
  });
}

/**
 * P3 item 5: an app-queued job's output gets its own picture check before it first leaves. For
 * tests about something else, a stand-in row: its own check already passed for these bytes (the
 * kept copy's, or the ComfyUI file's where there is no kept copy).
 */
function outputChecked(filename: string, bytes = `bytes of ${filename}`) {
  stillPassed(m.owners,
    adultFileKey(file(filename))!,
    createHash('sha256').update(Buffer.from(bytes)).digest('hex'));
  refresh();
}

/** A ComfyUI still the app knows the maker of, held as the Gallery's own check holds a take. */
function hold(who: Who, filename: string, state: 'pending' | 'withheld' | null) {
  m.held.recordAdultHeldFile(who.userId, `entry-${filename}`, { file: file(filename) }, state);
  refresh();
}

async function startBackup(who: Who, extra: Record<string, unknown> = {}) {
  refresh();
  const response = await m.backupRoute.POST(
    req('/api/storage/media-backup', who.headers, { comfyFiles: [], ...extra })
  );
  const body = await bodyOf(response);
  assert.equal(response.status, 200, JSON.stringify(body));
  return body as {
    url: string;
    comfyFiles: number;
    message?: string;
    adultHeldLeftOut?: number;
    untracedWaitingLeftOut?: number;
  };
}

/** The archive behind a start answer: the names in it, its counts and its bytes. */
async function readBackup(who: Who, url: string) {
  const response = await m.backupRoute.GET(req(url, who.headers));
  assert.equal(response.status, 200, JSON.stringify(await bodyOf(response)));
  const tar = Buffer.from(await response.arrayBuffer());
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
  return { names, counts, tar };
}

const inBackup = (names: string[], prefix: string) => names.some(name => name.startsWith(prefix));

async function statusOf(who: Who, jobId: string) {
  return bodyOf(
    await m.archiveStatus.GET(req(`/api/gallery/archive/${jobId}`, who.headers), {
      params: Promise.resolve({ jobId }),
    })
  );
}

/** An archive job's status once it has finished. */
async function settled(who: Who, jobId: string) {
  for (let tries = 0; tries < 200; tries += 1) {
    const job = m.archiveJob.readGalleryArchiveJob(jobId);
    if (job?.status === 'ready' || job?.status === 'error') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return statusOf(who, jobId);
}

/** `listed`: the page says which of them the server keeps (it needn't). */
async function zip(who: Who, ids: Array<{ id: string; names: string[] }>, listed = true) {
  refresh();
  const started = await m.archive.POST(
    req('/api/gallery/archive', who.headers, {
      entries: ids.map(({ id, names }) => ({
        id,
        promptId: `job-${id}`,
        status: 'completed',
        comfyUrl: COMFY,
        images: names.map(file),
        ...(listed ? { durableOriginalPaths: names.map(() => 'kept') } : {}),
      })),
    })
  );
  const body = await bodyOf(started);
  assert.equal(started.status, 200, JSON.stringify(body));
  const jobId = String(body.jobId);
  const status = await settled(who, jobId);
  const params = { params: Promise.resolve({ jobId }) };
  return { jobId, status, job: m.archiveJob.readGalleryArchiveJob(jobId)!, params };
}

describe('a Gallery copy kept before copies were linked to their source', () => {
  for (const mode of MODES) {
    it(`${mode}: a backup leaves it out, says how many and why, and carries it once checked`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png', 'old_2.png']);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the traced take's own picture check already passed (a stand-in); this test is
      // about the untraced one.
      outputChecked('made_1.png');
      const started = await startBackup(who);
      assert.equal(started.untracedWaitingLeftOut, 1);
      assert.equal(started.adultHeldLeftOut, undefined);
      assert.match(started.message ?? '', /^1 item left out — still waiting for the picture check/);
      const first = await readBackup(who, started.url);
      assert.equal(inBackup(first.names, 'gallery-media/old-1/'), false);
      assert.equal(inBackup(first.names, 'gallery-media/made-1/'), true);
      assert.equal(first.counts.untracedWaitingLeftOut, 1);
      await checkPasses();
      const again = await startBackup(who);
      assert.equal(again.message, undefined);
      const second = await readBackup(who, again.url);
      assert.equal(inBackup(second.names, 'gallery-media/old-1/'), true);
      assert.equal(second.counts.untracedWaitingLeftOut, undefined);
    });

    it(`${mode}: it is linked to its source, every file of it, so it is held wherever its entry is asked about`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png', 'old_2.png']);
      await startBackup(who);
      await checkPasses();
      const index = () => m.heldServer.adultHeldIndexFor(who.userId);
      assert.equal(index().held({ entryId: 'old-1' }), false);
      for (const name of ['old_1.png', 'old_2.png']) {
        hold(who, name, 'pending');
        assert.equal(index().held({ entryId: 'old-1' }), true, name);
        hold(who, name, null);
      }
    });

    it(`${mode}: one the check withheld stays out, counted as withheld`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      m.untraced.setUntracedCheckDepsForTests(cleanStillsPass({
        classify: async () => ({ flag: 'adult', score: 0.99 }) as never,
        ask: async () => ({ reply: 'FAIL', ok: true }) as never,
        askClip: async () => null,
        passes: () => false,
        log: () => {},
      }));
      await startBackup(who);
      await m.untraced.untracedChecksIdle();
      const started = await startBackup(who);
      const { names, counts } = await readBackup(who, started.url);
      assert.equal(inBackup(names, 'gallery-media/old-1/'), false);
      assert.equal(
        (started.adultHeldLeftOut ?? 0) + (started.untracedWaitingLeftOut ?? 0),
        1,
        started.message
      );
      assert.equal(Number(counts.adultHeldLeftOut ?? 0) + Number(counts.untracedWaitingLeftOut ?? 0), 1);
    });

    it(`${mode}: one whose link can't be written doesn't leave`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      const { keptCopyLeaving } = await import('./kept-copy-server');
      const index = m.heldServer.adultHeldIndexFor(who.userId);
      breakLinks(who.userId);
      const ask = { owner: who.userId, entryId: 'old-1', index, comfyUrl: COMFY };
      assert.equal(await keptCopyLeaving(ask), 'adult');
      await checkPasses();
      assert.equal(await keptCopyLeaving(ask), 'adult');
    });

    it(`${mode}: an entry the server can't read doesn't leave a backup`, async () => {
      const who = as(mode);
      keep(who, 'made-1', ['made_1.png'], true);
      m.db
        .getStudioDb()
        .prepare("UPDATE gallery_entries SET json = '{not json' WHERE id = 'made-1'")
        .run();
      const started = await startBackup(who);
      assert.equal(started.adultHeldLeftOut, 1);
      const { names } = await readBackup(who, started.url);
      assert.equal(inBackup(names, 'gallery-media/made-1/'), false);
    });

    it(`${mode}: a Gallery ZIP leaves it out, keeps it from the purge and says why; it goes once checked`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the traced take's own picture check already passed (a stand-in); this test is
      // about the untraced one.
      outputChecked('made_1.png');
      const asked = [
        { id: 'old-1', names: ['old_1.png'] },
        { id: 'made-1', names: ['made_1.png'] },
      ];
      const first = await zip(who, asked);
      assert.equal(first.status.status, 'ready', JSON.stringify(first.status));
      assert.equal(first.job.imageCount, 1);
      assert.deepEqual(first.job.purgeEntryIds, ['made-1']);
      assert.deepEqual(first.status.leftOutIds, ['old-1']);
      assert.match(String(first.status.leftOutMessage), /^1 take left out — still waiting/);
      assert.match(String(first.status.message), /^Ready — 1 entries \(1 image\)\.$/);
      // The rest of it may go: what was left out isn't asked about again.
      refresh();
      const went = await m.archiveDownload.GET(
        req(`/api/gallery/archive/${first.jobId}/download`, who.headers),
        first.params
      );
      assert.equal(went.status, 200, JSON.stringify(await bodyOf(went)));
      assert.equal(Buffer.from(await went.arrayBuffer()).includes('bytes of old_1.png'), false);
      await checkPasses();
      const second = await zip(who, asked);
      assert.equal(second.job.imageCount, 2);
      assert.equal(second.status.leftOutIds, undefined);
    });

    it(`${mode}: a withheld take is named as left out and never in the purge; the rest goes`, async () => {
      const who = as(mode);
      keep(who, 'held-1', ['held_1.png'], true);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the take that goes had its own picture check already (a stand-in). None for the
      // withheld one: nothing is checked for it (asserted below).
      outputChecked('made_1.png');
      hold(who, 'held_1.png', 'withheld');
      const made = await zip(who, [
        { id: 'held-1', names: ['held_1.png'] },
        { id: 'made-1', names: ['made_1.png'] },
      ]);
      assert.deepEqual(made.status.leftOutIds, ['held-1']);
      assert.deepEqual(made.job.purgeEntryIds, ['made-1']);
      // P3 item 5: no picture check was started for the withheld take.
      assert.equal(waitingReads.length, 0);
      assert.match(String(made.status.message), /^Ready — 1 entries \(1 image\)\./);
      const went = await m.archiveDownload.GET(
        req(`/api/gallery/archive/${made.jobId}/download`, who.headers),
        made.params
      );
      assert.equal(went.status, 200);
    });

    it(`${mode}: a ZIP of nothing else is not made, and nothing is deleted`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      const { status, job } = await zip(who, [{ id: 'old-1', names: ['old_1.png'] }]);
      assert.equal(status.status, 'error');
      assert.match(String(status.error), /1 take left out — still waiting.*Nothing was archived or deleted\.$/);
      assert.deepEqual(job.purgeEntryIds, []);
    });

    it(`${mode}: a kept copy the page didn't list is asked about first: left out, and not purged`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the traced take's own picture check already passed (a stand-in); this test is
      // about the untraced one.
      outputChecked('made_1.png');
      const made = await zip(
        who,
        [
          { id: 'old-1', names: ['old_1.png'] },
          { id: 'made-1', names: ['made_1.png'] },
        ],
        false
      );
      assert.equal(made.status.status, 'ready', JSON.stringify(made.status));
      assert.deepEqual(made.status.leftOutIds, ['old-1']);
      assert.deepEqual(made.status.purgeIds, ['made-1']);
      assert.match(String(made.status.leftOutMessage), /^1 take left out — still waiting/);
      refresh();
      const went = await m.archiveDownload.GET(
        req(`/api/gallery/archive/${made.jobId}/download`, who.headers),
        made.params
      );
      assert.equal(went.status, 200);
      const bytes = Buffer.from(await went.arrayBuffer());
      assert.equal(bytes.includes('bytes of old_1.png'), false);
      assert.equal(bytes.includes('bytes of made_1.png'), true);
    });

    it(`${mode}: a ZIP of a take with no kept copy waits for the check of its ComfyUI file`, async () => {
      const who = as(mode);
      comfyFiles['loose_1.png'] = 'bytes of loose_1.png';
      const asked = [{ id: 'loose-1', names: ['loose_1.png'] }];
      const first = await zip(who, asked);
      assert.equal(first.status.status, 'error');
      assert.match(String(first.status.error), /still waiting for the picture check/);
      await checkPasses();
      assert.equal((await zip(who, asked)).job.imageCount, 1);
    });
  }
});

describe('what a backup left out, said in the app', () => {
  for (const mode of MODES) {
    it(`${mode}: ComfyUI files waiting for their check are counted when it starts`, async () => {
      const who = as(mode);
      comfyFiles['waits_1.png'] = 'waits';
      comfyFiles['known_1.png'] = 'known';
      m.owners.recordComfyFileOwner(file('known_1.png'), who.userId ?? '', 'output');
      // P3 item 5: the known output's own picture check already passed (a stand-in); this test is
      // about the file no one could be traced to.
      outputChecked('known_1.png', 'known');
      const files = { comfyFiles: [file('waits_1.png'), file('known_1.png')] };
      for (const round of ['not held yet', 'held by its first read']) {
        const started = await startBackup(who, files);
        assert.equal(started.untracedWaitingLeftOut, 1, round);
        assert.equal(started.adultHeldLeftOut, undefined, round);
        assert.equal(started.comfyFiles, 1, round);
        assert.match(started.message ?? '', /^1 item left out — .*the app couldn’t tell where it came from/);
        const { counts } = await readBackup(who, started.url);
        assert.equal(counts.untracedWaitingLeftOut, 1, round);
        assert.equal(counts.comfyFiles, 1, round);
      }
    });

    it(`${mode}: a restore says what the backup was made without, and why`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      keep(who, 'held-1', ['held_1.png'], true);
      m.held.recordAdultHeldFile(
        who.userId,
        'held-1',
        { file: file('held_1.png') },
        'withheld'
      );
      const started = await startBackup(who);
      assert.equal(started.adultHeldLeftOut, 1);
      const { tar } = await readBackup(who, started.url);
      const id = m.backup.startMediaRestoreUpload();
      m.backup.appendMediaRestoreChunk(id, 0, tar);
      const job = await m.backup.runMediaRestore({
        uploadId: id,
        owner: who.userId ?? '_global',
        comfyUrl: COMFY,
      });
      assert.equal(job.state, 'done', job.message);
      assert.match(job.leftOutAtExport ?? '', /^1 withheld item was left out when this backup was made: /);
      assert.match(job.leftOutAtExport ?? '', /1 item was left out when this backup was made, because the picture check hadn’t passed it\./);
    });
  }

  it('counts that aren’t whole numbers are not said', () => {
    assert.equal(m.backup.leftOutOfBackupMessage(undefined), '');
    assert.equal(m.backup.leftOutOfBackupMessage({ adultHeldLeftOut: '<b>', untracedWaitingLeftOut: -2 }), '');
  });
});

describe('the identity lock', () => {
  const save = (who: Who, filename: string, galleryEntryId?: string) =>
    m.persist.POST(
      req('/api/gallery/media/persist', who.headers, {
        kind: 'identity',
        ...file(filename),
        ...(galleryEntryId ? { galleryEntryId } : {}),
      })
    );
  const shown = (who: Who) => m.identity.GET(req('/api/gallery/media/identity', who.headers));
  /** Sent to a cloud engine as the page sends it: a smaller version, with where it was read. */
  const toCloud = (who: Who) => {
    refresh();
    const form = new FormData();
    form.append('image', new File(['a smaller version'], 'lock.png', { type: 'image/png' }));
    form.append('sourceUrl', 'http://castcut.test/api/gallery/media/identity?v=12');
    requestHeaders = new Headers(who.headers);
    return m.heldServer.refuseAdultHeldCloudUpload(
      new Request('http://castcut.test/api/fal/upload', {
        method: 'POST',
        headers: who.headers,
        body: form,
      }),
      { sourceUrl: 'http://castcut.test/api/gallery/media/identity?v=12' }
    );
  };
  const carried = async (who: Who) => {
    const started = await startBackup(who);
    const { names, counts } = await readBackup(who, started.url);
    return { started, counts, lock: inBackup(names, 'identity/') };
  };

  for (const mode of MODES) {
    it(`${mode}: saved from a picture the app made, it follows that picture's hold`, async () => {
      const who = as(mode);
      comfyFiles['face_1.png'] = 'a face';
      m.owners.recordComfyFileOwner(file('face_1.png'), who.userId ?? '', 'output');
      assert.equal((await save(who, 'face_1.png')).status, 200);
      assert.equal((await shown(who)).status, 200);
      // Never asked about: it waits for its check, as the picture itself would.
      assert.equal((await toCloud(who))?.status, 409);
      await checkPasses();
      assert.equal(await toCloud(who), null);
      assert.equal((await carried(who)).lock, true);

      hold(who, 'face_1.png', 'pending');
      assert.equal((await shown(who)).status, 200, 'its owner still sees it');
      assert.equal((await toCloud(who))?.status, 409);
      const waiting = await carried(who);
      assert.equal(waiting.lock, false);
      assert.equal(waiting.started.adultHeldLeftOut, 1);

      hold(who, 'face_1.png', 'withheld');
      assert.equal((await shown(who)).status, 404);
      assert.equal((await toCloud(who))?.status, 409);
      assert.equal((await carried(who)).lock, false);

      hold(who, 'face_1.png', null);
      assert.equal((await shown(who)).status, 200);
      assert.equal(await toCloud(who), null);
      assert.equal((await carried(who)).lock, true);
    });

    it(`${mode}: saved from a Gallery entry, it follows the entry's hold too`, async () => {
      const who = as(mode);
      comfyFiles['face_1.png'] = 'a face';
      m.owners.recordComfyFileOwner(file('face_1.png'), who.userId ?? '', 'output');
      assert.equal((await save(who, 'face_1.png', 'entry-9')).status, 200);
      m.held.recordAdultHeldFile(who.userId, 'entry-9', { file: file('other.png') }, 'withheld');
      refresh();
      assert.equal((await toCloud(who))?.status, 409);
      assert.equal((await carried(who)).lock, false);
    });

    it(`${mode}: saved from one no one could be traced to, it waits for the check and says so`, async () => {
      const who = as(mode);
      comfyFiles['found_1.png'] = 'a found face';
      assert.equal((await save(who, 'found_1.png')).status, 200);
      assert.equal((await shown(who)).status, 200);
      const refused = await toCloud(who);
      assert.equal(refused?.status, 409);
      const body = await bodyOf(refused!);
      assert.equal(body.untracedWaiting, 1);
      assert.match(String(body.error), /1 picture is waiting for the picture check/);
      const waiting = await carried(who);
      assert.equal(waiting.lock, false);
      assert.equal(waiting.started.untracedWaitingLeftOut, 1);
      assert.equal(waiting.counts.untracedWaitingLeftOut, 1);
      await checkPasses();
      assert.equal(await toCloud(who), null);
      assert.equal((await carried(who)).lock, true);
    });

    it(`${mode}: one saved before its source was recorded has its own check first`, async () => {
      const who = as(mode);
      m.media.persistIdentityFile({
        userId: who.userId,
        buffer: Buffer.from('an old lock'),
        contentType: 'image/jpeg',
      });
      assert.equal((await toCloud(who))?.status, 409);
      const waiting = await carried(who);
      assert.equal(waiting.lock, false);
      assert.equal(waiting.started.untracedWaitingLeftOut, 1);
      assert.equal((await shown(who)).status, 200);
      await checkPasses();
      assert.equal(await toCloud(who), null);
      assert.equal((await carried(who)).lock, true);
    });

    it(`${mode}: an uploaded one goes, unless the same picture is withheld`, async () => {
      const who = as(mode);
      const form = new FormData();
      form.append('kind', 'identity');
      form.append('file', new File(['my own photo'], 'me.png', { type: 'image/png' }));
      const saved = await m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          headers: who.headers,
          body: form,
        })
      );
      assert.equal(saved.status, 200);
      assert.equal(await toCloud(who), null);
      assert.equal((await carried(who)).lock, true);
      m.held.recordAdultHeldFile(
        who.userId,
        'entry-same',
        { file: file('same.png'), sha256: m.seal.sha256Hex(Buffer.from('my own photo')) },
        'withheld'
      );
      refresh();
      assert.equal((await toCloud(who))?.status, 409);
      assert.equal((await shown(who)).status, 404);
      assert.equal((await carried(who)).lock, false);
    });

    it(`${mode}: one that can't be linked isn't saved, and the one before stays`, async () => {
      const who = as(mode);
      m.media.persistIdentityFile({ userId: who.userId, buffer: Buffer.from('before') });
      comfyFiles['face_1.png'] = 'a face';
      m.owners.recordComfyFileOwner(file('face_1.png'), who.userId ?? '', 'output');
      breakLinks(who.userId);
      const refused = await save(who, 'face_1.png');
      assert.equal(refused.status, 503);
      assert.match(String((await bodyOf(refused)).error), /^The picture couldn't be saved/);
      assert.equal(
        m.media.readIdentityFile({ userId: who.userId })?.buffer.toString(),
        'before'
      );
    });

    it(`${mode}: an upload said to be the lock isn't sent when there is no lock to judge`, async () => {
      const who = as(mode);
      const refused = await toCloud(who);
      assert.equal(refused?.status, 409);
      assert.equal(
        (await bodyOf(refused!)).error,
        "This picture can't go to a cloud engine: the app has no saved face picture to check it against. Choose the face picture again."
      );
    });

    it(`${mode}: the upload route itself refuses a withheld one`, async () => {
      const who = as(mode);
      comfyFiles['face_1.png'] = 'a face';
      m.owners.recordComfyFileOwner(file('face_1.png'), who.userId ?? '', 'output');
      await save(who, 'face_1.png');
      hold(who, 'face_1.png', 'withheld');
      const form = new FormData();
      form.append('image', new File(['a smaller version'], 'lock.png', { type: 'image/png' }));
      form.append('sourceUrl', '/api/gallery/media/identity?v=12');
      const refused = await m.falUpload.POST(
        new Request('http://castcut.test/api/fal/upload', {
          method: 'POST',
          headers: who.headers,
          body: form,
        })
      );
      assert.equal(refused.status, 409);
    });
  }
});

describe('a ZIP or a render held only for the picture check says it is waiting', () => {
  for (const mode of MODES) {
    it(`${mode}: what is made from a waiting file and a held one isn't said to be only waiting`, async () => {
      const who = as(mode);
      comfyFiles['waits_1.png'] = 'waits';
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      await fetchFilmShotBytes({ url: view('waits_1.png'), userId: who.userId });
      for (const name of ['waits_1.png', 'known_1.png'])
        m.held.recordAdultKeptCopy(who.userId, 'two-1', { file: file(name) });
      for (const name of ['known_1.png', 'waits_1.png'])
        m.held.recordAdultKeptCopy(who.userId, 'two-2', { file: file(name) });
      // Both on the shared list, where one mark is kept for what is made from them.
      hold({ ...who, userId: null }, 'known_1.png', 'pending');
      for (const entryId of ['two-1', 'two-2']) {
        const refused = await m.heldServer.refuseHeldZipDownload(who.userId, {
          entries: [{ entryId, urls: [] }],
        });
        assert.equal(refused?.status, 409);
        assert.equal((await bodyOf(refused!)).untracedWaiting, undefined, entryId);
      }
    });

    it(`${mode}: waiting is said as waiting, withheld as withheld`, async () => {
      const who = as(mode);
      comfyFiles['waits_1.png'] = 'waits';
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      await fetchFilmShotBytes({ url: view('waits_1.png'), userId: who.userId });
      refresh();
      const film = () =>
        m.heldServer.refuseHeldFilmDownload(who.userId, {
          shots: [{ url: view('waits_1.png') }, { url: view('known_1.png') }],
        });
      const archive = () =>
        m.heldServer.refuseHeldZipDownload(who.userId, {
          entries: [{ entryId: 'zip-1', urls: [view('waits_1.png'), view('known_1.png')] }],
        });
      for (const refused of [await film(), await archive()]) {
        assert.equal(refused?.status, 409);
        const body = await bodyOf(refused!);
        assert.equal(body.untracedWaiting, 1);
        assert.match(String(body.error), /can't leave the app yet: 1 \w+ is waiting for the picture check/);
      }
      hold(who, 'known_1.png', 'pending');
      for (const refused of [await film(), await archive()]) {
        assert.equal(refused?.status, 409);
        const body = await bodyOf(refused!);
        assert.equal(body.untracedWaiting, undefined);
        assert.doesNotMatch(String(body.error), /waiting for the picture check/);
      }
    });
  }
});

describe('a kept copy named by its own address, on each way out', () => {
  const kept = (id: string) => `/api/gallery/media/${id}?variant=original`;
  const LOCK = '/api/gallery/media/identity?v=3';
  const shot = (url: string) => ({ url, kind: 'still', title: 'a street', durSec: 2, durationSec: 2 });
  const oldLock = (who: Who) =>
    m.media.persistIdentityFile({
      userId: who.userId,
      buffer: Buffer.from('an old lock'),
      contentType: 'image/png',
    });
  /** Waiting: an old kept copy, and an identity lock saved before its source was recorded. */
  const both = (who: Who) => {
    keep(who, 'old-1', ['old_1.png']);
    oldLock(who);
    refresh();
    return [kept('old-1'), LOCK];
  };
  const waits = async (response: Response, count: number) => {
    const body = await bodyOf(response);
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.untracedWaiting, count, JSON.stringify(body));
    assert.match(String(body.error), /waiting for the picture check/);
  };

  for (const mode of MODES) {
    it(`${mode}: film render`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/film/assemble/route');
      const film = { shots: both(who).map(shot) };
      await waits(await POST(req('/api/film/assemble', who.headers, film)), 2);
    });

    it(`${mode}: Cut render`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/cut/renders/route');
      const request = { shots: both(who).map(shot) };
      await waits(await POST(req('/api/cut/renders', who.headers, { request })), 2);
    });

    it(`${mode}: editor package`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/film/export/route');
      const recipe = { version: 1, shots: both(who).map(shot) };
      await waits(await POST(req('/api/film/export', who.headers, { recipe, name: 'x' })), 2);
    });

    it(`${mode}: editor project`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/cut/export-project/route');
      const shots = both(who).map(shot);
      await waits(await POST(req('/api/cut/export-project', who.headers, { shots })), 2);
    });

    it(`${mode}: parent clip`, async () => {
      const who = as(mode);
      const { readParentClip, PARENT_CLIP_WAITING } = await import('../cloud/parent-clip-server');
      const [url] = both(who);
      const read = () => readParentClip(url!, 'http://castcut.test', who.userId);
      await assert.rejects(read, (error: Error) => error.message === PARENT_CLIP_WAITING);
      await checkPasses();
      assert.equal((await read()).bytes.toString(), 'bytes of old_1.png');
    });

    it(`${mode}: review link, by the film's shots, or by the film itself when it has none`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/film/review/route');
      const [url] = both(who);
      keep(who, 'old-2', ['old_2.png']);
      keep(who, 'film-1', ['film_1.mp4'], true);
      m.gallery.upsertGalleryEntries(who.userId ?? '', [
        {
          id: 'film-1',
          promptId: 'film-1',
          status: 'completed',
          queuedAt: 1,
          comfyUrl: COMFY,
          images: [file('film_1.mp4')],
          cutRecipe: { version: 1, shots: [shot(url!)] },
        } as never,
      ]);
      refresh();
      const share = (entryId: string) =>
        POST(req('/api/film/review', who.headers, { entryId, title: 'x' }));
      // Nothing has read it before: its own kept copy is what is asked about.
      await waits(await share('old-2'), 1);
      await waits(await share('film-1'), 1);
      await checkPasses();
      assert.equal((await share('film-1')).status, 200);
      assert.equal((await share('old-2')).status, 200);
    });

    it(`${mode}: the held check a page asks before it packs a file`, async () => {
      const who = as(mode);
      const { POST } = await import('../../app/api/adult-check/held/route');
      const urls = both(who);
      const ask = async () =>
        (await bodyOf(await POST(req('/api/adult-check/held', who.headers, { urls })))).held as {
          url: string;
          why?: string;
        }[];
      const held = await ask();
      assert.deepEqual(held.map(item => item.url), urls);
      for (const item of held) {
        assert.equal(
          item.why,
          'waiting for the picture check (the app couldn’t tell where it came from)'
        );
      }
      await checkPasses();
      assert.deepEqual(await ask(), []);
    });

    it(`${mode}: cloud upload`, async () => {
      const who = as(mode);
      both(who);
      const upload = () => {
        refresh();
        const form = new FormData();
        form.append('image', new File(['a smaller version'], 'a.png', { type: 'image/png' }));
        form.append('sourceUrl', `http://castcut.test${kept('old-1')}`);
        return m.falUpload.POST(
          new Request('http://castcut.test/api/fal/upload', {
            method: 'POST',
            headers: who.headers,
            body: form,
          })
        );
      };
      await waits(await upload(), 1);
      await checkPasses();
      assert.equal((await bodyOf(await upload())).untracedWaiting, undefined);
      refresh();
      assert.equal(
        await m.heldServer.refuseAdultHeldCloudUpload(
          new Request('http://castcut.test/api/fal/upload', { headers: who.headers }),
          { sourceUrl: kept('old-1') }
        ),
        null
      );
    });

    it(`${mode}: the read that sends it out refuses it too, by its entry, its address or as the lock`, async () => {
      const who = as(mode);
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      const [url, lock] = both(who);
      const reads = [
        { url: view('elsewhere.png'), entryId: 'old-1' },
        { url: url! },
        { url: '/api/gallery/media/old-1' },
        { url: lock! },
      ];
      m.media.persistGalleryThumbFile({
        userId: who.userId,
        entryId: 'old-1',
        buffer: Buffer.from('a small copy'),
      });
      const leave = (read: (typeof reads)[number]) =>
        fetchFilmShotBytes({ ...read, userId: who.userId, leaving: true });
      for (const read of reads) {
        await assert.rejects(
          () => leave(read),
          (error: { name?: string; reason?: string }) =>
            error.name === 'ComfyFileRefused' && error.reason === 'waiting',
          JSON.stringify(read)
        );
      }
      // Read to be used here, it is read as before.
      const here = await fetchFilmShotBytes({ url: url!, userId: who.userId });
      assert.equal(here.buffer.toString(), 'bytes of old_1.png');
      await checkPasses();
      assert.deepEqual(
        (await Promise.all(reads.map(leave))).map(read => read.buffer.toString()),
        ['bytes of old_1.png', 'bytes of old_1.png', 'a small copy', 'an old lock']
      );
    });

    it(`${mode}: a render of one whose check can't be recorded is refused, not only said to wait`, async () => {
      const who = as(mode);
      const { refuseUntracedWaitingShots, untracedWaitingAddresses } = await import(
        './untraced-egress-server'
      );
      keep(who, 'bad-1', ['bad_1.png'], true);
      m.db
        .getStudioDb()
        .prepare("UPDATE gallery_entries SET json = '{not json' WHERE id = 'bad-1'")
        .run();
      refresh();
      const refused = await refuseUntracedWaitingShots([shot(kept('bad-1'))], {
        userId: who.userId,
      });
      assert.equal(refused?.status, 409);
      const body = await bodyOf(refused!);
      assert.equal(body.untracedWaiting, undefined);
      assert.match(String(body.error), /^This film can't leave the app: 1 shot/);
      assert.equal(
        (await untracedWaitingAddresses([kept('bad-1')], { userId: who.userId })).get(kept('bad-1')),
        'adult'
      );
    });
  }
});

describe('files kept past the images an entry lists', () => {
  const extra = (who: Who) =>
    m.media.persistGalleryOriginalFile({
      userId: who.userId,
      entryId: 'made-1',
      index: 1,
      buffer: Buffer.from('a second picture'),
      contentType: 'image/png',
      filename: 'made_2.png',
    });
  for (const mode of MODES) {
    it(`${mode}: one is checked as itself before a backup carries the take`, async () => {
      const who = as(mode);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the take's listed output had its own picture check already (a stand-in); this
      // test is about the extra kept file.
      outputChecked('made_1.png');
      const has = async () => {
        const started = await startBackup(who);
        const { names } = await readBackup(who, started.url);
        return { started, inIt: inBackup(names, 'gallery-media/made-1/') };
      };
      assert.equal((await has()).inIt, true);
      extra(who);
      const waiting = await has();
      assert.equal(waiting.inIt, false);
      assert.equal(waiting.started.untracedWaitingLeftOut, 1);
      await checkPasses();
      assert.equal((await has()).inIt, true);
    });

    it(`${mode}: so is one the page names in a ZIP that its entry doesn't`, async () => {
      const who = as(mode);
      keep(who, 'made-1', ['made_1.png'], true);
      extra(who);
      const asked = [{ id: 'made-1', names: ['made_1.png', 'made_2.png'] }];
      const first = await zip(who, asked);
      assert.equal(first.status.status, 'error');
      // A job's take: its wait is said as the server's own picture check (P3), still left out.
      assert.match(
        String(first.status.error),
        /^1 picture is waiting for the server’s picture check, so it was left out/
      );
      assert.deepEqual(first.job.purgeEntryIds, []);
      await checkPasses();
      const second = await zip(who, asked);
      assert.equal(second.job.imageCount, 2);
      assert.deepEqual(second.status.purgeIds, ['made-1']);
    });

    it(`${mode}: only a small copy of one is checked too`, async () => {
      const who = as(mode);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the listed output's own check already passed (a stand-in), so what waits is the
      // small copy alone.
      outputChecked('made_1.png');
      m.media.persistGalleryThumbFile({
        userId: who.userId,
        entryId: 'made-1',
        index: 2,
        buffer: Buffer.from('small'),
      });
      assert.equal((await startBackup(who)).untracedWaitingLeftOut, 1);
    });
  }
});

describe('Archive & purge removes only takes whose pictures are all in the ZIP', () => {
  for (const mode of MODES) {
    it(`${mode}: a partly read take is in the ZIP with what could be read, and stays`, async () => {
      const who = as(mode);
      keep(who, 'half-1', ['half_1.png'], true);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the kept outputs' own picture checks already passed (stand-ins).
      for (const name of ['half_1.png', 'made_1.png']) outputChecked(name);
      m.owners.recordComfyFileOwner(file('gone_1.png'), who.userId ?? '', 'output');
      const { status, job } = await zip(who, [
        { id: 'half-1', names: ['half_1.png', 'gone_1.png'] },
        { id: 'made-1', names: ['made_1.png'] },
      ]);
      assert.equal(status.status, 'ready', JSON.stringify(status));
      assert.equal(job.imageCount, 2);
      assert.deepEqual(status.purgeIds, ['made-1']);
      assert.deepEqual(status.leftOutIds, ['half-1']);
      assert.equal(
        status.leftOutMessage,
        '1 take kept in the Gallery: not all of its pictures are in the ZIP.'
      );
      assert.match(String(status.message), /^Ready — 2 entries \(2 images\)\./);
    });

    it(`${mode}: so does one with a kept picture the page didn't name`, async () => {
      const who = as(mode);
      keep(who, 'two-1', ['two_1.png', 'two_2.png'], true);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: every kept output's own picture check already passed (stand-ins), so two-1
      // stays only for the picture the page didn't name.
      for (const name of ['two_1.png', 'two_2.png', 'made_1.png']) outputChecked(name);
      const { status } = await zip(who, [
        { id: 'two-1', names: ['two_1.png'] },
        { id: 'made-1', names: ['made_1.png'] },
      ]);
      assert.deepEqual(status.purgeIds, ['made-1']);
      assert.deepEqual(status.leftOutIds, ['two-1']);
    });

    it(`${mode}: two pictures of one name from different folders both go`, async () => {
      const who = as(mode);
      keep(who, 'same-1', ['same.png', 'same.png'], true);
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: 'same-1',
        index: 1,
        buffer: Buffer.from('the other one'),
        contentType: 'image/png',
        filename: 'same.png',
      });
      const asked = [{ id: 'same-1', names: ['same.png', 'same.png'] }];
      // P3 item 5: both are an app-queued job's outputs: the first ZIP waits for their own picture
      // checks and leaves the take in the Gallery…
      const first = await zip(who, asked);
      assert.equal(first.status.purgeIds, undefined);
      assert.deepEqual(first.job.purgeEntryIds, []);
      await checkPasses();
      // …and once both have passed, both go.
      const { jobId, status, params } = await zip(who, asked);
      assert.deepEqual(status.purgeIds, ['same-1']);
      refresh();
      const went = await m.archiveDownload.GET(
        req(`/api/gallery/archive/${jobId}/download`, who.headers),
        params
      );
      const bytes = Buffer.from(await went.arrayBuffer());
      assert.ok(bytes.includes('bytes of same.png'));
      assert.ok(bytes.includes('the other one'));
    });

    it(`${mode}: a take with no job id stays, and is said`, async () => {
      const who = as(mode);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the traced take's own picture check already passed (a stand-in); this test is
      // about the take with no job id.
      outputChecked('made_1.png');
      const started = await m.archive.POST(
        req('/api/gallery/archive', who.headers, {
          entries: [
            { id: 'nojob-1', status: 'completed', comfyUrl: COMFY, images: [file('x.png')] },
            {
              id: 'made-1',
              promptId: 'job-made-1',
              status: 'completed',
              comfyUrl: COMFY,
              images: [file('made_1.png')],
              durableOriginalPaths: ['kept'],
            },
          ],
        })
      );
      const { jobId, message } = await bodyOf(started);
      assert.equal(
        message,
        '1 take kept in the Gallery: the app has no record of the job that made it, so it can’t go in the ZIP.'
      );
      const status = await settled(who, String(jobId));
      assert.deepEqual(status.purgeIds, ['made-1']);
      assert.deepEqual(status.leftOutIds, ['nojob-1']);
      assert.match(String(status.leftOutMessage), /no record of the job/);
    });

    it(`${mode}: a take withheld between the start and the job stays`, async () => {
      const who = as(mode);
      keep(who, 'late-1', ['late_1.png'], true);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the take that goes had its own picture check already (a stand-in).
      outputChecked('made_1.png');
      const entries = ['late-1', 'made-1'].map(id => ({
        id,
        promptId: `job-${id}`,
        status: 'completed' as const,
        comfyUrl: COMFY,
        images: [file(`${id.replace('-', '_')}.png`)],
        durableOriginalPaths: ['kept'],
      }));
      const job = m.archiveJob.createGalleryArchiveJob({
        ownerId: who.userId ?? '_global',
        total: 2,
        purgeEntryIds: entries.map(entry => entry.id),
      });
      // Nothing is named as safe to remove before the ZIP is made.
      assert.equal((await statusOf(who, job.id)).purgeIds, undefined);
      hold(who, 'late_1.png', 'withheld');
      await m.archiveJob.runGalleryArchiveJob(job.id, entries as never);
      const status = await statusOf(who, job.id);
      assert.deepEqual(status.purgeIds, ['made-1']);
      assert.deepEqual(status.leftOutIds, ['late-1']);
      assert.match(String(status.leftOutMessage), /^1 withheld picture left out/);
      assert.match(String(status.message), /^Ready — 1 entries \(1 image\)\./);
    });
  }
});

const PLATE = 'cast-plate-char-0f8fad5b-d9cb-469f-a165-70867728950e';
describe('kept pictures no Gallery entry is left of', () => {
  for (const mode of MODES) {
    it(`${mode}: a backup carries them once their picture check passed, and says how many when it starts and in its own counts`, async () => {
      const who = as(mode);
      keep(who, 'made-1', ['made_1.png'], true);
      // P3 item 5: the take's own picture check already passed (a stand-in); this test is about
      // the plates.
      outputChecked('made_1.png');
      for (const index of [0, 1]) {
        m.media.persistGalleryOriginalFile({
          userId: who.userId,
          entryId: PLATE,
          index,
          buffer: Buffer.from(`plate ${index}`),
          contentType: 'image/png',
        });
      }
      // A plate kept from pixels has no row to say what it was made from: its own bytes wait
      // for the picture check first (2026-12-18), then it goes.
      const waiting = await startBackup(who);
      assert.equal(waiting.untracedWaitingLeftOut, 1);
      const first = await readBackup(who, waiting.url);
      assert.equal(inBackup(first.names, `gallery-media/${PLATE}/`), false);
      await checkPasses();
      const started = (await startBackup(who)) as { url: string; message?: string };
      assert.equal(
        started.message,
        '2 kept pictures have no Gallery entry, so the app can’t tell where they came from. They are in this backup.'
      );
      const { names, counts } = await readBackup(who, started.url);
      assert.equal(inBackup(names, `gallery-media/${PLATE}/`), true);
      assert.equal(counts.withoutGalleryEntry, 2);
    });
  }
});

describe('a backup of a big Gallery starting', () => {
  for (const mode of MODES) {
    it(`${mode}: the server's other requests get their turn meanwhile`, async t => {
      const who = as(mode);
      for (let at = 0; at < 50; at += 1) {
        m.media.persistGalleryOriginalFile({
          userId: who.userId,
          entryId: `plate-${at}`,
          buffer: Buffer.from(`plate ${at}`),
        });
      }
      // Each take takes long.
      let clock = 0;
      t.mock.method(performance, 'now', () => (clock += 60));
      let turns = 0;
      let done = false;
      const other = () => {
        if (done) return;
        turns += 1;
        setImmediate(other);
      };
      setImmediate(other);
      await m.backup.mediaBackupLeavesOut({
        owner: m.backup.mediaBackupOwner(who.userId),
        comfyUrl: COMFY,
        comfyFiles: [],
        heldIndex: m.heldServer.adultHeldIndexFor(who.userId),
        reader: who.userId ? { kind: 'user', id: who.userId } : { kind: 'local' },
      });
      done = true;
      assert.ok(turns >= 50, String(turns));
    });
  }
});

describe('how many takes wait, in Heal & ready', () => {
  for (const mode of MODES) {
    it(`${mode}: what was kept or made from a waiting one isn't another`, async () => {
      const who = as(mode);
      keep(who, 'old-1', ['old_1.png']);
      await startBackup(who);
      m.held.recordAdultHeldDerived(who.userId, { url: view('old_1.png') }, [file('made_of_it.png')]);
      // …nor what was made from one waiting on their own list.
      hold(who, 'known_1.png', 'pending');
      m.held.recordAdultHeldDerived(who.userId, { url: view('known_1.png') }, [
        file('made_of_that.png'),
      ]);
      refresh();
      assert.equal(m.held.adultPendingCountForUser(who.userId), 2);
    });
  }
});

describe('what is said of media waiting for its picture check', () => {
  it('one, and several', async () => {
    const said = await import('./untraced-waiting');
    assert.match(
      said.untracedWaitingMessage(1, 'picture', 'picture'),
      /1 picture is waiting for the picture check \(the app couldn’t tell where it came from\)\. It can leave once it passes\./
    );
    assert.match(
      said.untracedWaitingMessage(3),
      /3 shots are waiting for the picture check \(the app couldn’t tell where they came from\)\. They can leave once they pass\./
    );
    assert.match(said.untracedLeftOutMessage(2, 'take'), /^2 takes left out — still waiting/);
    assert.equal(
      said.untracedLeftOutThenMessage(2),
      '2 items were left out when this backup was made, because the picture check hadn’t passed them. To include them, make a new backup on that install.'
    );
    assert.equal(said.untracedLeftOutThenMessage(0) + said.keptWithoutEntryMessage(0), '');
  });

  it('uploaded and imported pictures are each said apart', async () => {
    const said = await import('./untraced-waiting');
    const film = said.untracedWaitingMessage(4, 'film', 'shot', 1, 2);
    assert.match(film, /1 shot is waiting for the picture check \(the app couldn’t tell where it came from\), and /);
    assert.match(film, /1 uploaded picture is waiting for the picture check, and 2 imported pictures are waiting/);
    assert.match(
      said.untracedWaitingMessage(1, 'picture', 'picture', 0, 1),
      /: 1 imported picture is waiting for the picture check\. It can leave once it passes\./
    );
    const zip = said.untracedLeftOutMessage(3, 'take', 1, 1);
    assert.match(zip, /^1 take left out — still waiting/);
    assert.match(zip, /1 uploaded picture left out — waiting for the picture check\./);
    assert.match(zip, /1 imported picture left out — waiting for the picture check\./);
  });
});
