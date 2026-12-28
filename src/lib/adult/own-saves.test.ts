/**
 * What the app saves into the Gallery itself — a tool's result, a poster, a film, an import — on
 * its way into a film or a Cut render while the picture check can't run: it goes when its entry
 * isn't held and what it was made from may go. Told from the server's own row and links, with
 * sign-in off and on.
 */

import { keptFileRef } from './kept-media-address';
import { cleanStillsPass, stillPassed } from './clean-stills-harness';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { adultFileKey } from '../gallery/adult-check';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

async function load() {
  // A render that is accepted stops there: nothing is encoded.
  const jobs = await import('../video/assemble-jobs');
  mock.module('../video/assemble-jobs', {
    namedExports: { ...jobs, startFilmAssembleJob: async () => ({ id: 'job', status: 'queued' }) },
  });
  const encode = await import('../video/server-encode');
  mock.module('../video/server-encode', {
    namedExports: { ...encode, isServerFilmEncodeAvailable: async () => true },
  });
  const queue = await import('../film/cut-render-queue-server');
  const render = { id: 'render', status: 'queued', request: { shots: [] } };
  mock.module('../film/cut-render-queue-server', {
    namedExports: { ...queue, cutRenderQueue: () => ({ add: async () => render }) },
  });
  return {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    access: await import('../comfyui/file-access-server'),
    held: await import('../sqlite/adult-held'),
    versions: await import('../sqlite/picture-versions'),
    seal: await import('../gallery/adult-seal-server'),
    ratings: await import('../sqlite/job-rating'),
    toolJobs: await import('../sqlite/tool-jobs'),
    untraced: await import('./untraced-file-check-server'),
    gallery: await import('../sqlite/gallery'),
    media: await import('../gallery/media-store'),
    keep: await import('../video/film-keep'),
    persist: await import('../../app/api/gallery/media/persist/route'),
    assemble: await import('../../app/api/film/assemble/route'),
    renders: await import('../../app/api/cut/renders/route'),
    backup: await import('../../app/api/storage/media-backup/route'),
    archive: await import('../../app/api/gallery/archive/route'),
    png: await (await import('sharp'))
      .default({ create: { width: 8, height: 8, channels: 3, background: '#456' } })
      .png()
      .toBuffer(),
  };
}
let m: Awaited<ReturnType<typeof load>>;
before(async () => {
  m = await load();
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
let comfyFiles: Record<string, string> = {};
/** Files whose reads hang until `answerAll`; the reads waiting. */
let hanging = new Set<string>();
const stalled: Array<{ name: string; answer: () => void }> = [];
function answerAll() {
  hanging = new Set();
  for (const read of stalled.splice(0)) read.answer();
}

function refresh() {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  refresh();
}

/** The picture check: it can't run (no model, no vision model), or it reads everything clean. */
function checkReads(answer: 'nothing' | 'clean') {
  m.untraced.setUntracedCheckDepsForTests(cleanStillsPass({
    classify: async () =>
      answer === 'clean'
        ? { flag: 'clean', score: 0.01 }
        : { flag: 'unknown', why: 'no model here' },
    ask: async () => ({ available: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => {},
  }));
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-own-saves-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_SERVER_STORAGE = 'true';
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  checkReads('nothing');
  comfyFiles = {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.pathname === '/view') {
      const name = url.searchParams.get('filename') ?? '';
      if (hanging.has(name)) {
        await new Promise<void>(answer => stalled.push({ name, answer }));
      }
      const body = comfyFiles[name];
      if (body !== undefined) {
        return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } });
      }
    }
    if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
    if (url.pathname.startsWith('/history')) return Response.json({});
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  answerAll();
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

type Who = { headers: Record<string, string>; userId: string | null };
const MODES = ['sign-in off', 'sign-in on'] as const;

/** Who asks, once the one pass over what saved data names has run. */
function as(mode: (typeof MODES)[number]): Who {
  let who: Who = { headers: {}, userId: null };
  if (mode === 'sign-in on') {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    m.auth.invalidateAuthStoreCache();
    const user = m.auth.upsertUser({
      id: 'alice',
      username: 'alice',
      password: 'alice-password-long-enough',
      role: 'admin',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    who = { headers: { cookie: `prompt-studio-session=${token}` }, userId: 'alice' };
  }
  m.owners.ensureComfyOwnerBackfill();
  return who;
}

const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const view = (filename: string) => `/api/comfyui/view?filename=${filename}&subfolder=&type=output`;
const keptUrl = (id: string) => `/api/gallery/media/${id}?variant=original`;
const post = (who: Who, url: string, body: unknown) =>
  new Request(`http://castcut.test${url}`, {
    method: 'POST',
    headers: { ...who.headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

/** A picture of its own for each entry: one held by its content must not stand for another. */
const picture = (id: string) => Buffer.concat([m.png, Buffer.from(id)]);

/** The page's upload of a copy to keep, as persistGalleryOriginal sends it. */
async function upload(who: Who, id: string, name: string, from: Record<string, string> = {}) {
  const form = new FormData();
  form.append('kind', 'original');
  form.append('galleryEntryId', id);
  for (const [key, value] of Object.entries(from)) form.append(key, value);
  const clip = name.endsWith('.mp4');
  const bytes = clip ? Buffer.from(`bytes of ${id}`) : picture(id);
  form.append(
    'file',
    new File([new Uint8Array(bytes)], name, { type: clip ? 'video/mp4' : 'image/png' })
  );
  return m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      method: 'POST',
      headers: who.headers,
      body: form,
    })
  );
}

function push(who: Who, entry: Record<string, unknown> & { id: string }) {
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    { prompt: 'a street', status: 'completed', queuedAt: 1, comfyUrl: COMFY, ...entry } as never,
  ]);
}

/** Saved by the app: its copy uploaded, then its row pushed. */
async function save(
  who: Who,
  kind: string,
  id: string,
  row: Record<string, unknown> = {},
  from: Record<string, string> = {}
) {
  const name = `castcut-${kind}-${id}.${['finish', 'film', 'extend'].includes(kind) ? 'mp4' : 'png'}`;
  const response = await upload(who, id, name, from);
  assert.equal(response.status, 200, await response.clone().text());
  push(who, { id, promptId: `${kind}-${id}`, images: [file(name)], ...row });
}

/** A render's take: an engine's job, its file traced to its maker or not. */
function take(who: Who, id: string, how: { traced: boolean; kept?: boolean; promptId?: string }) {
  const name = `${id}.png`;
  push(who, { id, promptId: how.promptId ?? `job-${id}`, images: [file(name)] });
  comfyFiles[name] = `bytes of ${name}`;
  if (how.kept !== false) {
    m.media.persistGalleryOriginalFile({
      userId: who.userId,
      entryId: id,
      buffer: Buffer.from(`bytes of ${name}`),
      contentType: 'image/png',
      filename: name,
    });
  }
  if (how.traced) m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'output');
}

/**
 * P3 item 5: an app-queued job's output gets its own picture check before it first leaves, and the
 * check can't run in these tests. For tests about what was saved from it, a stand-in row: the
 * take's own check already passed (its kept copy's and its ComfyUI file's bytes are the same).
 * Written before anything is saved from it: a save records a source as told only when it may go.
 */
function outputChecked(id: string) {
  const name = `${id}.png`;
  stillPassed(m.owners,
    adultFileKey(file(name))!,
    createHash('sha256').update(Buffer.from(`bytes of ${name}`)).digest('hex'));
  refresh();
}

/** The same of a still the app saved from it: its own check has passed too (stand-in rows). */
function savedChecked(who: Who, ...ids: string[]) {
  for (const id of ids) {
    const kept = m.media.readGalleryOriginalFile({ userId: who.userId, entryId: id })!;
    const ref = keptFileRef(who.userId ?? '', id, 0, kept.filename ?? '');
    stillPassed(m.owners, adultFileKey(ref)!, createHash('sha256').update(kept.buffer).digest('hex'));
  }
}

/** Deleted: its row and its kept copy. */
function remove(who: Who, id: string) {
  m.db.getStudioDb().prepare('DELETE FROM gallery_entries WHERE id = ?').run(id);
  m.gallery.upsertGalleryEntries(who.userId ?? '', []);
  const folder = path.join(tempDir, 'gallery-media', who.userId ?? '_global', id);
  fs.rmSync(folder, { recursive: true, force: true });
  delete comfyFiles[`${id}.png`];
  refresh();
}

/** Past the wait before a check that couldn't run is tried again. */
function later() {
  m.db.getStudioDb().prepare('UPDATE comfy_file_checks SET at = 1').run();
}

function hold(who: Who, id: string, state: 'pending' | 'withheld' | null) {
  m.held.recordAdultHeldFile(who.userId, `entry-${id}`, { file: file(`${id}.png`) }, state);
  refresh();
}

const shot = (id: string, url = keptUrl(id)) => ({
  entryId: id,
  url,
  kind: 'clip',
  title: 'a street',
  durationSec: 2,
});

/** Both renders' answers for a film of these entries. */
async function render(who: Who, ids: string[]) {
  refresh();
  const film = { shots: ids.map(id => shot(id)) };
  const answers = [
    await m.assemble.POST(post(who, '/api/film/assemble', film)),
    await m.renders.POST(post(who, '/api/cut/renders', { request: film })),
  ];
  return Promise.all(
    answers.map(async answer => ({
      status: answer.status,
      body: (await answer.json()) as { error?: string; untracedWaiting?: number; importedWaiting?: number },
    }))
  );
}
async function accepts(who: Who, ids: string[], why = '') {
  for (const { status, body } of await render(who, ids)) {
    assert.equal(status, 202, `${why} ${JSON.stringify(body)}`);
  }
}
async function refuses(who: Who, ids: string[], how: 'waiting' | 'held', why = '') {
  for (const { status, body } of await render(who, ids)) {
    assert.equal(status, 409, `${why} ${JSON.stringify(body)}`);
    assert.equal(Boolean(body.untracedWaiting), how === 'waiting', `${why} ${body.error}`);
  }
}

describe('the one pass over saved data and the adult check’s records', () => {
  it('skips the keys the adult check writes under, by their writers’ own names', () => {
    assert.deepEqual(
      [...m.owners.ADULT_CHECK_RECORD_KEYS].sort(),
      [
        m.held.ADULT_LINKS_KEY,
        m.held.ADULT_JOB_SOURCES_KEY,
        m.held.ADULT_OWN_CHECK_KEY,
        m.held.ADULT_FULL_CHECK_KEY,
        m.ratings.JOB_RATING_KEY,
        m.ratings.JOB_RATING_SINCE_KEY,
        m.toolJobs.TOOL_JOB_KEY,
        m.owners.COMFY_INPUT_SHA_KEY,
        m.owners.COMFY_FILE_JOB_KEY,
        m.seal.SEALS_KEY,
        m.seal.ROLLOUT_KEY,
        m.versions.PICTURE_VERSIONS_KEY.replace(/:$/, ''),
      ].sort()
    );
    // A job's or a file's own row under one of them is skipped too.
    assert.equal(m.owners.isAdultCheckRecordKey(`${m.held.ADULT_JOB_SOURCES_KEY}:job-1`), true);
    assert.equal(m.owners.isAdultCheckRecordKey(`${m.held.ADULT_OWN_CHECK_KEY}:f:0123`), true);
    assert.equal(m.owners.isAdultCheckRecordKey(`${m.held.ADULT_FULL_CHECK_KEY}:f:0123`), true);
    assert.equal(m.owners.isAdultCheckRecordKey(`${m.owners.COMFY_INPUT_SHA_KEY}:f:0123`), true);
    assert.equal(m.owners.isAdultCheckRecordKey(`${m.versions.PICTURE_VERSIONS_KEY}a:b`), true);
    assert.equal(m.owners.isAdultCheckRecordKey('gallery-entries'), false);
    assert.equal(m.owners.ADULT_HELD_REGISTER_KEY, m.held.ADULT_HELD_KEY);
  });
});

for (const mode of MODES) {
  describe(`what the app saved itself, the picture check unable to run — ${mode}`, () => {
    it('a relit still and a finished clip go into a film', async () => {
      const who = as(mode);
      take(who, 'src', { traced: true });
      // A tool's own file is recorded as its maker's when the server puts it in ComfyUI.
      m.owners.recordComfyFileOwner(file('tool_out.png'), who.userId ?? '', 'upload');
      const from = { madeFromUrl: view('tool_out.png'), madeFromEntryId: 'src' };
      await save(who, 'relight', 'lit', { parentGalleryEntryId: 'src' }, from);
      await save(who, 'finish', 'fin', { parentGalleryEntryId: 'src' }, from);
      // The file it was made from is an own upload: it gets the picture check before it leaves
      // (tool-output-check.ts), which can't run here, so the film waits for it.
      await refuses(who, ['lit', 'fin'], 'waiting');
    });

    it('saved before results were linked, by the parent its row names: it gets its own check', async () => {
      const who = as(mode);
      take(who, 'src', { traced: true });
      await save(who, 'relight', 'lit', { parentGalleryEntryId: 'src' });
      // Only the page names what it was made from: its own picture check, which can't run here.
      await refuses(who, ['lit'], 'waiting', 'row-named');
      await m.untraced.untracedChecksIdle();
      checkReads('clean');
      m.db.getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
      await render(who, ['lit']);
      await m.untraced.untracedChecksIdle();
      await accepts(who, ['lit'], 'once checked');
    });

    it('a passed import going out again does not wait', async () => {
      const who = as(mode);
      checkReads('clean');
      await save(who, 'upload', 'mine');
      await render(who, ['mine']);
      await m.untraced.untracedChecksIdle();
      await accepts(who, ['mine'], 'first');
      await accepts(who, ['mine'], 'again');
    });

    it('a film, a poster and an import do too', async () => {
      const who = as(mode);
      take(who, 'src', { traced: true });
      // P3 item 5: the traced take's own picture check already passed (a stand-in).
      outputChecked('src');
      await save(who, 'film', 'listed', { cutRecipe: { version: 1, shots: [shot('src')] } });
      await save(who, 'film', 'linked');
      m.held.recordAdultKeptFilm([who.userId], 'linked', { shots: [shot('src')] });
      await save(who, 'poster', 'post', {}, { madeFromUrl: keptUrl('src') });
      savedChecked(who, 'post');
      await save(who, 'upload', 'mine');
      for (const id of ['listed', 'linked', 'post']) await accepts(who, [id], id);
      // An import is the account's own upload: it waits for its own picture check, which can't
      // run here (adult/tool-output-check.ts).
      await refuses(who, ['mine'], 'waiting', 'mine');
    });

    it('an import saved with no mark from the page still waits for its own picture check', async () => {
      const who = as(mode);
      // A page that fetched a picture waiting for its check and imported its bytes again.
      await save(who, 'upload', 'again');
      await refuses(who, ['again'], 'waiting', 'import');
      // Said as an import, apart from pictures the app couldn't trace.
      const [{ body }] = await render(who, ['again']);
      assert.match(String(body.error), /1 imported picture is waiting for the picture check/);
      assert.equal(body.importedWaiting, 1);
    });

    it('each follows what it was made from: held, refused; let go, accepted', async () => {
      const who = as(mode);
      take(who, 'src', { traced: true });
      // P3 item 5: the traced take's own picture check already passed (a stand-in).
      outputChecked('src');
      const parent = { parentGalleryEntryId: 'src' };
      await save(who, 'relight', 'by-link', {}, { madeFromUrl: view('src.png') });
      await save(who, 'finish', 'by-entry', {}, { madeFromEntryId: 'src' });
      await save(who, 'relight', 'by-row', parent);
      await save(who, 'poster', 'post', {}, { madeFromUrl: keptUrl('src') });
      await save(who, 'film', 'film', { cutRecipe: { version: 1, shots: [shot('src')] } });
      await save(who, 'extend', 'further', { parentGalleryEntryId: 'by-row' });
      savedChecked(who, 'by-link', 'by-entry', 'post');
      const all = ['by-link', 'by-entry', 'post', 'film'];
      // Named by the page only: they also get their own check (passed here).
      const pageNamed = ['by-row', 'further'];
      checkReads('clean');
      for (const id of pageNamed) await render(who, [id]);
      await m.untraced.untracedChecksIdle();
      for (const state of ['withheld', 'pending'] as const) {
        hold(who, 'src', state);
        for (const id of all) await refuses(who, [id], 'held', `${id} ${state}`);
        for (const id of pageNamed) {
          const [{ status }] = await render(who, [id]);
          assert.equal(status, 409, `${id} ${state}`);
        }
        hold(who, 'src', null);
        for (const id of [...all, ...pageNamed]) await accepts(who, [id], id);
      }
    });

    it('its own hold keeps it', async () => {
      const who = as(mode);
      await save(who, 'upload', 'mine', { adultCheck: { state: 'pending', at: 1 } });
      await refuses(who, ['mine'], 'held');
    });

    it('an import of a held picture’s own bytes stays', async () => {
      const who = as(mode);
      await save(who, 'upload', 'mine');
      const sha256 = m.seal.sha256Hex(picture('mine'));
      m.held.recordAdultHeldFile(who.userId, 'other', { file: file('o.png'), sha256 }, 'withheld');
      await refuses(who, ['mine'], 'held');
    });

    it('made from one no one could be traced to: it waits with it, and goes with it', async () => {
      const who = as(mode);
      take(who, 'old', { traced: false });
      take(who, 'gone', { traced: false, kept: false });
      await save(who, 'relight', 'lit', { parentGalleryEntryId: 'old' });
      await save(who, 'relight', 'lit-2', { parentGalleryEntryId: 'gone' });
      await save(who, 'film', 'film', { cutRecipe: { version: 1, shots: [shot('old')] } });
      for (const id of ['lit', 'lit-2', 'film']) await refuses(who, [id], 'waiting', id);
      await m.untraced.untracedChecksIdle();
      checkReads('clean');
      m.db.getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
      for (const id of ['lit', 'lit-2', 'film']) {
        await render(who, [id]);
        await m.untraced.untracedChecksIdle();
        await accepts(who, [id], id);
      }
    });

    it('a traced source deleted since: what was saved from it still goes', async () => {
      const who = as(mode);
      take(who, 'src', { traced: true });
      // P3 item 5: the traced take's own picture check passed before anything was saved from it
      // (a stand-in), so the saves record it as told.
      outputChecked('src');
      await save(who, 'relight', 'lit', {}, { madeFromEntryId: 'src' });
      await save(who, 'poster', 'post', {}, { madeFromUrl: keptUrl('src') });
      savedChecked(who, 'lit', 'post');
      remove(who, 'src');
      for (const id of ['lit', 'post']) await accepts(who, [id], id);
    });

    it('an untraced source, never asked about before and deleted since: it waits', async () => {
      const who = as(mode);
      take(who, 'old', { traced: false });
      take(who, 'bare', { traced: false, kept: false });
      take(who, 'old-2', { traced: false });
      await save(who, 'relight', 'lit', {}, { madeFromEntryId: 'old' });
      await save(who, 'relight', 'lit-2', {}, { madeFromEntryId: 'bare' });
      await save(who, 'poster', 'post', {}, { madeFromUrl: keptUrl('old-2') });
      for (const id of ['old', 'bare', 'old-2']) remove(who, id);
      for (const id of ['lit', 'lit-2', 'post']) await refuses(who, [id], 'waiting', id);
    });

    it('a poster from an untraced address: it waits, and goes once the check reads it clean', async () => {
      const who = as(mode);
      comfyFiles['loose.png'] = 'bytes of loose.png';
      await save(who, 'poster', 'post', {}, { madeFromUrl: view('loose.png') });
      await refuses(who, ['post'], 'waiting');
      await m.untraced.untracedChecksIdle();
      checkReads('clean');
      // Ten minutes on, using the poster is what asks again: the original isn't opened.
      later();
      await render(who, ['post']);
      await m.untraced.untracedChecksIdle();
      await accepts(who, ['post']);
    });

    it('data from before the file-owner record: what a result was made from is not recorded as owned', async () => {
      const who = as(mode);
      // As data saved before the file-owner record: its one pass hasn't run yet.
      m.db.getStudioDb().prepare("DELETE FROM schema_meta WHERE key = 'comfy-owner-backfill'").run();
      m.owners.resetComfyOwnerBackfillMemo();
      comfyFiles['loose.png'] = 'bytes of loose.png';
      // The save is the first use: the pass runs while the result's link names its source.
      await save(who, 'poster', 'post', {}, { madeFromUrl: view('loose.png') });
      assert.ok(m.db.getSchemaMeta('comfy-owner-backfill'), 'the pass ran');
      const owners = m.owners.comfyFileOwners(file('loose.png'));
      assert.ok(
        owners.every(row => row.origin === 'untraced'),
        JSON.stringify(owners)
      );
      await refuses(who, ['post'], 'waiting');
    });

    it('data from before the file-owner record: a link written before the pass runs claims nothing', async () => {
      const who = as(mode);
      comfyFiles['loose.png'] = 'bytes of loose.png';
      await save(who, 'poster', 'post', {}, { madeFromUrl: view('loose.png') });
      await m.untraced.untracedChecksIdle();
      push(who, { id: 'named', promptId: 'job-named', images: [file('named.png')] });
      // The pass runs again over everything saved, the result's link with it.
      const db = m.db.getStudioDb();
      db.prepare("DELETE FROM schema_meta WHERE key = 'comfy-owner-backfill'").run();
      db.prepare('DELETE FROM comfy_owned_files').run();
      db.prepare('DELETE FROM comfy_file_checks').run();
      m.owners.resetComfyOwnerBackfillMemo();
      m.owners.ensureComfyOwnerBackfill();
      assert.deepEqual(m.owners.comfyFileOwners(file('loose.png')), []);
      // What the user's own Gallery names is still theirs.
      assert.deepEqual(
        m.owners.comfyFileOwners(file('named.png')).map(row => [row.owner, row.origin]),
        [[who.userId ?? '', 'before']]
      );
      await refuses(who, ['post'], 'waiting');
    });

    it('a check that couldn’t run is tried again by using the result', async () => {
      const who = as(mode);
      const { linkToolOutput } = await import('./tool-output-server');
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      for (const name of ['loose.png', 'deep.png']) {
        comfyFiles[name] = `bytes of ${name}`;
        // Opened once, by the page or the tool: held, its check unable to run.
        await fetchFilmShotBytes({ url: view(name), userId: who.userId });
      }
      await m.untraced.untracedChecksIdle();
      refresh();
      // Made by a tool from a file with no Gallery entry: the page names only the tool's file.
      m.owners.recordComfyFileOwner(file('tool_out.png'), who.userId ?? '', 'upload');
      linkToolOutput(who.userId, { url: view('deep.png'), bytes: Buffer.from('bytes of deep.png'), readFrom: null }, [
        file('tool_out.png'),
      ]);
      await save(who, 'relight', 'by-tool', {}, { madeFromUrl: view('tool_out.png') });
      await save(who, 'relight', 'by-address', {}, { madeFromUrl: view('loose.png') });
      const all = ['by-tool', 'by-address'];
      for (const id of all) await refuses(who, [id], 'waiting', id);
      await m.untraced.untracedChecksIdle();
      checkReads('clean');
      later();
      for (const id of all) {
        await render(who, [id]);
        await m.untraced.untracedChecksIdle();
        await accepts(who, [id], id);
      }
    });

    it('a source that was never there: linked or not, it has its own check', async () => {
      const who = as(mode);
      const gone = { parentGalleryEntryId: 'never' };
      await save(who, 'relight', 'linked', gone, { madeFromEntryId: 'never' });
      await save(who, 'relight', 'lit', gone);
      await save(who, 'poster', 'post', {}, { madeFromUrl: view('never.png') });
      await save(who, 'film', 'film', { cutRecipe: { version: 1, shots: [{ entryId: 'never' }] } });
      // The film it is for is known, the picture it was drawn from isn't.
      take(who, 'src', { traced: true });
      const from = { madeFromUrl: view('never.png'), madeFromEntryId: 'src' };
      await save(who, 'poster', 'post-2', {}, from);
      for (const id of ['linked', 'lit', 'post', 'post-2', 'film']) await refuses(who, [id], 'waiting', id);
    });

    describe('a source whose read never answers', () => {
      const LIMIT = 250;
      let limitOf: (ms: number | null) => void = () => {};
      beforeEach(async () => {
        const server = (await import('./kept-copy-server')) as {
          setSourceAskLimitForTests?: (ms: number | null) => void;
        };
        limitOf = server.setSourceAskLimitForTests ?? (() => {});
        limitOf(LIMIT);
      });
      afterEach(() => limitOf(null));

      /** Saved as `save` does, and it must be answered soon after the limit (one, for both). */
      async function savesInTime(who: Who, id: string, from: Record<string, string>) {
        const started = Date.now();
        const answered = await Promise.race([
          save(who, 'relight', id, {}, from).then(() => true),
          new Promise<false>(resolve => setTimeout(() => resolve(false), 2_000)),
        ]);
        assert.ok(answered, 'the save is still waiting');
        // The hanging source never answers until `answerAll()` runs after this call, so finishing
        // well under the race timeout proves the save did not wait for it. Keep generous headroom
        // for busy CI runners (issue #559: 470 ms / 518 ms against the old 450 ms bound).
        assert.ok(Date.now() - started < LIMIT * 6, `${Date.now() - started} ms`);
      }
      const told = (who: Who, id: string) =>
        (m.held.adultEntryLinks(who.userId, id).madeFrom ?? []).map(source => source.ok === true);

      it('the result is kept in time, and waits for its own check once the source is gone', async () => {
        const who = as(mode);
        hanging.add('loose.png');
        await savesInTime(who, 'lit', { madeFromUrl: view('loose.png') });
        assert.ok(m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'lit' }));
        assert.deepEqual(told(who, 'lit'), [false]);
        answerAll();
        await refuses(who, ['lit'], 'waiting');
      });

      it('only the one that answered is recorded as told', async () => {
        const who = as(mode);
        take(who, 'src', { traced: true });
        // P3 item 5: the traced take's own picture check already passed (a stand-in): one still
        // waiting for it isn't told from.
        outputChecked('src');
        take(who, 'bare', { traced: false, kept: false });
        hanging = new Set(['loose.png', 'bare.png']);
        await savesInTime(who, 'a', { madeFromUrl: view('loose.png'), madeFromEntryId: 'src' });
        assert.deepEqual(told(who, 'a'), [false, true]);
        await savesInTime(who, 'b', { madeFromUrl: view('src.png'), madeFromEntryId: 'bare' });
        assert.deepEqual(told(who, 'b'), [true, false]);
      });

      it('both hang: both are asked, in one wait, and a late answer still starts the check', async () => {
        const who = as(mode);
        take(who, 'bare', { traced: false, kept: false });
        comfyFiles['loose.png'] = 'bytes of loose.png';
        hanging = new Set(['loose.png', 'bare.png']);
        await savesInTime(who, 'lit', { madeFromUrl: view('loose.png'), madeFromEntryId: 'bare' });
        assert.deepEqual(stalled.map(read => read.name).sort(), ['bare.png', 'loose.png']);
        const held = () => {
          refresh();
          const index = m.held.adultHeldIndexForUser(who.userId);
          return ['loose.png', 'bare.png'].map(name => Boolean(index.held({ url: view(name) })));
        };
        assert.deepEqual(held(), [false, false]);
        answerAll();
        for (let tries = 0; tries < 100 && held().includes(false); tries += 1) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.deepEqual(held(), [true, true]);
        assert.deepEqual(told(who, 'lit'), [false, false]);
      });

      it('a hold that can’t be recorded in time is refused; a late failure hurts nothing', async () => {
        const who = as(mode);
        take(who, 'old', { traced: false });
        comfyFiles['loose.png'] = 'bytes of loose.png';
        hanging.add('loose.png');
        m.db.getStudioDb().exec(
          `CREATE TRIGGER no_hold BEFORE INSERT ON kv WHEN NEW.key = 'adult-held-register'
           AND NEW.json LIKE '%untraced:%' BEGIN SELECT RAISE(ABORT, 'disk full'); END`
        );
        const from = { madeFromUrl: view('loose.png'), madeFromEntryId: 'old' };
        const response = await upload(who, 'a', 'castcut-relit.png', from);
        assert.equal(response.status, 503);
        assert.equal(m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'a' }), null);
        await savesInTime(who, 'b', { madeFromUrl: view('loose.png') });
        answerAll();
        await new Promise(resolve => setTimeout(resolve, 50));
        m.db.getStudioDb().exec('DROP TRIGGER no_hold');
        assert.ok(m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'b' }));
      });
    });

    it('a source whose hold can’t be recorded: the result isn’t kept', async () => {
      const who = as(mode);
      comfyFiles['loose.png'] = 'bytes of loose.png';
      take(who, 'old', { traced: false });
      // The shared held list can be read, not written: only that write is refused.
      m.db.getStudioDb().exec(
        `CREATE TRIGGER no_hold BEFORE INSERT ON kv WHEN NEW.key = 'adult-held-register'
         AND NEW.json LIKE '%untraced:%' BEGIN SELECT RAISE(ABORT, 'disk full'); END`
      );
      for (const [id, from] of [
        ['a', { madeFromUrl: view('loose.png') }],
        ['b', { madeFromEntryId: 'old' }],
      ] as const) {
        const response = await upload(who, id, 'castcut-relit.png', from);
        assert.equal(response.status, 503, id);
        assert.equal(m.media.readGalleryOriginalFile({ userId: who.userId, entryId: id }), null);
      }
      m.db.getStudioDb().exec('DROP TRIGGER no_hold');
    });

    it('sources that lead round in a loop, or on and on, have their own check', async () => {
      const who = as(mode);
      await save(who, 'relight', 'a', { parentGalleryEntryId: 'b' });
      await save(who, 'relight', 'b', { parentGalleryEntryId: 'a' });
      await refuses(who, ['a'], 'waiting');
      for (let i = 0; i < 40; i += 1) {
        await save(who, 'relight', `c${i}`, { parentGalleryEntryId: `c${i + 1}` });
      }
      await refuses(who, ['c0'], 'waiting');
    });

    it('still waits: an engine’s job, one linked to an untraced file, and two pictures', async () => {
      const who = as(mode);
      take(who, 'engine', { traced: false });
      take(who, 'tied', { traced: false, promptId: 'upload-tied' });
      m.held.recordAdultKeptCopy(who.userId, 'tied', { file: file('tied.png') });
      take(who, 'two', { traced: false, promptId: 'upload-two' });
      push(who, { id: 'two', promptId: 'upload-two', images: [file('two.png'), file('b.png')] });
      // Another entry's id in its job id.
      take(who, 'near', { traced: false, promptId: 'upload-near-2' });
      for (const id of ['engine', 'tied', 'two', 'near']) await refuses(who, [id], 'waiting', id);
    });

    it('still waits: one with no kept copy, asked for where it is', async () => {
      const who = as(mode);
      take(who, 'bare', { traced: false, kept: false, promptId: 'upload-bare' });
      await save(who, 'relight', 'lit', { parentGalleryEntryId: 'bare' });
      await refuses(who, ['lit'], 'waiting');
    });

    it('still waits: one only the page says was saved so', async () => {
      const who = as(mode);
      const response = await upload(who, 'said', 'castcut-said.png');
      assert.equal(response.status, 200);
      refresh();
      const entry = {
        id: 'said',
        promptId: 'upload-said',
        status: 'completed',
        comfyUrl: COMFY,
        images: [file('castcut-said.png')],
        durableOriginalPaths: ['kept'],
      };
      const started = await m.archive.POST(post(who, '/api/gallery/archive', { entries: [entry] }));
      const { jobId } = (await started.json()) as { jobId: string };
      const { readGalleryArchiveJob } = await import('../gallery/archive-job');
      for (let tries = 0; tries < 200; tries += 1) {
        if (['ready', 'error'].includes(readGalleryArchiveJob(jobId)?.status ?? '')) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const job = readGalleryArchiveJob(jobId)!;
      assert.deepEqual(job.leftOut?.ids, ['said']);
      assert.deepEqual(job.purgeEntryIds ?? [], []);
    });

    it('a picture waiting by its file name is asked about again by the ZIP, its kept copy or not', async () => {
      const who = as(mode);
      take(who, 'src', { traced: true });
      // P3 item 5: the take's own output check already passed (a stand-in); this test is about
      // the waiting file the ZIP names.
      outputChecked('src');
      comfyFiles['loose.png'] = 'bytes of loose.png';
      const { readGalleryArchiveJob } = await import('../gallery/archive-job');
      /** A ZIP of this take, listed with the waiting file: its job, every check it started over. */
      const zipOf = async (id: string) => {
        refresh();
        const entry = {
          id,
          promptId: `job-${id}`,
          status: 'completed',
          comfyUrl: COMFY,
          images: [file('loose.png')],
        };
        const started = await m.archive.POST(post(who, '/api/gallery/archive', { entries: [entry] }));
        const { jobId } = (await started.json()) as { jobId: string };
        for (let tries = 0; tries < 200; tries += 1) {
          if (['ready', 'error'].includes(readGalleryArchiveJob(jobId)?.status ?? '')) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await m.untraced.untracedChecksIdle();
        return readGalleryArchiveJob(jobId)!;
      };
      // Its check can't run: it waits.
      assert.deepEqual((await zipOf('other')).leftOut?.ids, ['other']);
      assert.deepEqual((await zipOf('src')).leftOut?.ids, ['src']);
      checkReads('clean');
      later();
      assert.deepEqual((await zipOf('src')).leftOut?.ids, ['src']);
      const job = await zipOf('src');
      assert.equal(job.status, 'ready', job.error);
      assert.equal(job.leftOut, undefined);
    });

    it('a picture kept while the take was being asked about isn’t in the ZIP, and the take stays', async () => {
      const who = as(mode);
      checkReads('clean');
      comfyFiles['loose.png'] = 'bytes of loose.png';
      await save(who, 'relight', 'lit', {}, { madeFromUrl: view('loose.png') });
      await m.untraced.untracedChecksIdle();
      savedChecked(who, 'lit');
      await accepts(who, ['lit']);
      const { readGalleryArchiveJob } = await import('../gallery/archive-job');
      const answer = globalThis.fetch;
      let kept = false;
      globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
        if (!kept && String(input).includes('loose.png')) {
          kept = true;
          m.media.persistGalleryOriginalFile({
            userId: who.userId,
            entryId: 'lit',
            index: 1,
            buffer: Buffer.from('bytes kept since'),
          });
        }
        return answer(input, init);
      }) as typeof fetch;
      refresh();
      const entry = {
        id: 'lit',
        promptId: 'upload-lit',
        status: 'completed',
        comfyUrl: COMFY,
        images: [file('castcut-relit.png'), file('second.png')],
      };
      const started = await m.archive.POST(post(who, '/api/gallery/archive', { entries: [entry] }));
      const { jobId } = (await started.json()) as { jobId: string };
      for (let tries = 0; tries < 200; tries += 1) {
        if (['ready', 'error'].includes(readGalleryArchiveJob(jobId)?.status ?? '')) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const job = readGalleryArchiveJob(jobId)!;
      assert.ok(kept, 'kept meanwhile');
      // Its download asks about the whole take, so the take isn't in it while that one waits.
      assert.equal(job.status, 'error');
      assert.match(job.error ?? '', /1 take left out — still waiting for the picture check/);
      assert.deepEqual(job.purgeEntryIds ?? [], []);
    });

    it('a backup leaves an import out until its own picture check has passed it', async () => {
      const who = as(mode);
      await save(who, 'upload', 'mine');
      refresh();
      const started = await m.backup.POST(post(who, '/api/storage/media-backup', { comfyFiles: [] }));
      const body = (await started.json()) as { untracedWaitingLeftOut?: number };
      assert.equal(started.status, 200);
      // An own upload (adult/tool-output-check.ts); the check can't run here.
      assert.equal(body.untracedWaitingLeftOut, 1, JSON.stringify(body));
    });

    it('one that can’t be linked to its source isn’t kept', async () => {
      const who = as(mode);
      const scope = who.userId ? `user:${who.userId}` : 'global';
      m.db
        .getStudioDb()
        .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
        .run(scope, 'adult-derived-links', '{not json', Date.now());
      refresh();
      const from = { madeFromUrl: view('src.png'), adultHold: 'pending' };
      const response = await upload(who, 'lit', 'castcut-relit.png', from);
      assert.equal(response.status, 503);
      assert.equal(m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'lit' }), null);
      assert.equal(m.gallery.readGalleryEntryForCheck(who.userId ?? '', 'lit'), null);
    });

    it('saved again from another source, it follows both', async () => {
      const who = as(mode);
      take(who, 'one', { traced: true });
      take(who, 'two', { traced: true });
      // P3 item 5: both traced takes' own picture checks already passed (stand-ins).
      for (const id of ['one', 'two']) outputChecked(id);
      await save(who, 'relight', 'lit', {}, { madeFromEntryId: 'one', madeFromUrl: view('one.png') });
      await save(who, 'relight', 'lit', {}, { madeFromEntryId: 'two' });
      savedChecked(who, 'lit');
      await accepts(who, ['lit']);
      hold(who, 'one', 'withheld');
      await refuses(who, ['lit'], 'held');
    });

    it('saving one records no owner for its file name', async () => {
      const who = as(mode);
      await save(who, 'upload', 'mine');
      assert.deepEqual(m.owners.comfyFileOwners(file('castcut-upload-mine.png')), []);
      // It waits for its own picture check (an own upload).
      await refuses(who, ['mine'], 'waiting');
    });

    it('the wait says when the check can’t run, and nothing more when it can', async () => {
      const ready = await import('./picture-check-ready-server');
      const who = as(mode);
      take(who, 'old', { traced: false });
      const sentence = /The picture check can’t run yet: Heal & ready shows what it needs\.$/;
      try {
        ready.setPictureCheckReadyForTests(false);
        for (const { body } of await render(who, ['old'])) assert.match(body.error!, sentence);
        ready.setPictureCheckReadyForTests(true);
        for (const { body } of await render(who, ['old'])) {
          assert.equal(body.untracedWaiting, 1);
          assert.doesNotMatch(body.error!, sentence);
        }
      } finally {
        ready.setPictureCheckReadyForTests(null);
      }
    });
  });
}
