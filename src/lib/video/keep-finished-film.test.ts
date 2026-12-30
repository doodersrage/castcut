import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const jobs = ((globalThis as { __castcutFilmJobs?: Map<string, unknown> }).__castcutFilmJobs ??=
  new Map());
/** The film's shot list, kept with the encode (adultRefs) so a keep can follow its shots. */
const SHOT_URL = '/api/comfyui/view?filename=shot_00001_.mp4&subfolder=&type=output';
const SHOTS = { shots: [{ url: SHOT_URL, entryId: 'shot-1', title: 'Shot 1' }] };
const job = (
  id: string,
  bytes: number,
  owner?: string,
  adultRefs: typeof SHOTS | null = SHOTS
) =>
  jobs.set(id, {
    id,
    status: 'completed',
    progress: 1,
    label: 'done',
    createdAt: 1,
    updatedAt: 1,
    mimeType: 'video/mp4',
    extension: 'mp4',
    buffer: Buffer.alloc(bytes, 1),
    ...(owner ? { owner } : {}),
    ...(adultRefs ? { adultRefs } : {}),
  });

/** The one local user with sign-in off: sees every job. */
const LOCAL = { userId: null, all: true };

// M6 D16: a long film the server encoded is kept from the server's own copy — the upload path's
// 80 MB cap refused any film past it, so a 10-minute cut was never kept on the Cast.
describe('keeping a finished server encode', () => {
  const previous = process.env.PROMPT_DATA_DIR;
  let dir = '';
  let keepFinishedFilm: typeof import('./assemble-jobs').keepFinishedFilm;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-keep-film-'));
    process.env.PROMPT_DATA_DIR = dir;
    ({ keepFinishedFilm } = await import('./assemble-jobs'));
  });
  after(() => {
    jobs.delete('long');
    jobs.delete('huge');
    if (previous === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps a film past the 80 MB upload cap from the server’s copy', async () => {
    job('long', 100 * 1024 * 1024);
    const kept = await keepFinishedFilm({
      jobId: 'long',
      entryId: 'film-1',
      userId: null,
      viewer: LOCAL,
    });
    assert.equal(kept.ok, true);
    if (!kept.ok) return;
    assert.equal(fs.statSync(path.join(dir, kept.originalPath)).size, 100 * 1024 * 1024);
  });

  it('says when the encode is gone (the browser uploads instead), or too large to keep', async () => {
    assert.deepEqual(
      await keepFinishedFilm({ jobId: 'nope', entryId: 'film-2', userId: null, viewer: LOCAL }),
      { ok: false, status: 404, error: 'That encode is not here any more.' }
    );
    job('huge', 221 * 1024 * 1024);
    const huge = await keepFinishedFilm({
      jobId: 'huge',
      entryId: 'film-3',
      userId: null,
      viewer: LOCAL,
    });
    assert.equal(huge.ok ? 0 : huge.status, 413);
  });
});

/**
 * A finished film is kept only by someone who may see its job, the rule GET /api/film/assemble
 * reads it by (job-owner-server.ts): with sign-in on, the person who started it and any
 * administrator. Anyone else's keep reads as a gone encode, and nothing is written.
 */
describe('keeping a finished film follows the job access rule', () => {
  const ENV_KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'PROMPT_SESSION_SECRET'] as const;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let dir = '';
  let m: {
    db: typeof import('../sqlite/studio-db');
    auth: typeof import('../auth/store');
    session: typeof import('../auth/session');
    persist: typeof import('../../app/api/gallery/media/persist/route');
  };

  before(async () => {
    m = {
      db: await import('../sqlite/studio-db'),
      auth: await import('../auth/store'),
      session: await import('../auth/session'),
      persist: await import('../../app/api/gallery/media/persist/route'),
    };
  });

  const setUp = (signIn: boolean) => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-keep-film-owner-'));
    process.env.PROMPT_DATA_DIR = dir;
    process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
    if (signIn) process.env.PROMPT_AUTH_ENABLED = 'true';
    else delete process.env.PROMPT_AUTH_ENABLED;
    m.db.closeStudioDb();
    m.auth.invalidateAuthStoreCache();
  };

  afterEach(() => {
    jobs.delete('a-film');
    jobs.delete('old-film');
    m.db.closeStudioDb();
    m.auth.invalidateAuthStoreCache();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const account = (id: string, role: 'admin' | 'user') => {
    const user = m.auth.upsertUser({
      id,
      username: id,
      password: `${id}-password-long-enough`,
      role,
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    return `prompt-studio-session=${token}`;
  };

  const keep = (jobId: string, entryId: string, cookie?: string) =>
    m.persist.POST(
      new Request('http://castcut.test/api/gallery/media/persist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify({ kind: 'film-job', jobId, galleryEntryId: entryId }),
      })
    );

  /** The owner folder of every file kept under the data folder's media. */
  const keptOwners = () => {
    const root = path.join(dir, 'gallery-media');
    if (!fs.existsSync(root)) return [];
    return (fs.readdirSync(root, { recursive: true }) as string[])
      .filter(name => fs.statSync(path.join(root, name)).isFile())
      .map(name => name.split(path.sep)[0])
      .sort();
  };

  it('with sign-in on, another account keeping the film gets 404 and nothing is written', async () => {
    setUp(true);
    account('boss', 'admin');
    account('a', 'user');
    const b = account('b', 'user');
    job('a-film', 1024, 'a');
    const response = await keep('a-film', 'taken', b);
    assert.equal(response.status, 404);
    assert.deepEqual(keptOwners(), []);
  });

  it('with sign-in on, its owner and an administrator keep it', async () => {
    setUp(true);
    const boss = account('boss', 'admin');
    const a = account('a', 'user');
    job('a-film', 1024, 'a');
    const own = await keep('a-film', 'mine', a);
    assert.equal(own.status, 200, await own.clone().text());
    const byAdmin = await keep('a-film', 'admins', boss);
    assert.equal(byAdmin.status, 200, await byAdmin.clone().text());
    // The film and its note, once on each keeper's own media.
    assert.deepEqual(keptOwners(), ['a', 'a', 'boss', 'boss']);
  });

  it('with sign-in on, a job with no owner recorded is the administrators’ alone', async () => {
    setUp(true);
    account('boss', 'admin');
    const a = account('a', 'user');
    job('old-film', 1024);
    const response = await keep('old-film', 'old', a);
    assert.equal(response.status, 404);
    assert.deepEqual(keptOwners(), []);
  });

  it('with sign-in off, unchanged: any job is kept', async () => {
    setUp(false);
    job('a-film', 1024, 'a');
    const response = await keep('a-film', 'local');
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(keptOwners(), ['_global', '_global']);
  });
});

/**
 * A kept film follows its shots (the adult check): keeping a film the server encoded links its
 * Gallery copy to the shots the encode recorded, before the copy is written, so
 * /api/gallery/media/[id] refuses it while one of them is withheld — now or later — as
 * GET /api/film/assemble's download does (refuseHeldFilmDownload). A page's push can't lift it.
 */
describe('a kept film is held while one of its shots is', () => {
  const ENV_KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'PROMPT_SESSION_SECRET'] as const;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let dir = '';
  let m: {
    db: typeof import('../sqlite/studio-db');
    auth: typeof import('../auth/store');
    session: typeof import('../auth/session');
    held: typeof import('../sqlite/adult-held');
    seal: typeof import('../gallery/adult-seal-server');
    gallery: typeof import('../sqlite/gallery');
    heldServer: typeof import('../gallery/adult-held-server');
    persist: typeof import('../../app/api/gallery/media/persist/route');
    media: typeof import('../../app/api/gallery/media/[id]/route');
  };

  before(async () => {
    m = {
      db: await import('../sqlite/studio-db'),
      auth: await import('../auth/store'),
      session: await import('../auth/session'),
      held: await import('../sqlite/adult-held'),
      seal: await import('../gallery/adult-seal-server'),
      gallery: await import('../sqlite/gallery'),
      heldServer: await import('../gallery/adult-held-server'),
      persist: await import('../../app/api/gallery/media/persist/route'),
      media: await import('../../app/api/gallery/media/[id]/route'),
    };
  });

  const resetStores = () => {
    m.db.closeStudioDb();
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
    m.auth.invalidateAuthStoreCache();
  };

  let cookie = '';
  beforeEach(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-keep-film-held-'));
    process.env.PROMPT_DATA_DIR = dir;
    process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
    process.env.PROMPT_AUTH_ENABLED = 'true';
    resetStores();
    for (const [id, role] of [
      ['boss', 'admin'],
      ['a', 'user'],
    ] as const) {
      const user = m.auth.upsertUser({
        id,
        username: id,
        password: `${id}-password-long-enough`,
        role,
        groupIds: [],
        blockedFeatures: [],
        enabled: true,
      });
      if (id === 'a') {
        cookie = `prompt-studio-session=${m.session.createSessionToken({
          userId: user.id,
          username: user.username,
          role: user.role,
        })}`;
      }
    }
  });

  afterEach(() => {
    jobs.delete('shot-film');
    resetStores();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const keep = (entryId: string) =>
    m.persist.POST(
      new Request('http://castcut.test/api/gallery/media/persist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ kind: 'film-job', jobId: 'shot-film', galleryEntryId: entryId }),
      })
    );
  const read = (entryId: string) =>
    m.media.GET(
      new Request(`http://castcut.test/api/gallery/media/${entryId}?variant=original`, {
        headers: { cookie },
      }),
      { params: Promise.resolve({ id: entryId }) }
    );
  const holdShot = (state: 'pending' | 'withheld' | null) =>
    m.held.recordAdultHeldFile(
      'a',
      'shot-1',
      { file: { filename: 'shot_00001_.mp4', subfolder: '', type: 'output' } },
      state
    );
  const keptFiles = () => {
    const root = path.join(dir, 'gallery-media');
    if (!fs.existsSync(root)) return [];
    return (fs.readdirSync(root, { recursive: true }) as string[]).filter(name =>
      fs.statSync(path.join(root, name)).isFile()
    );
  };

  it('a film with a withheld shot is kept but never served, as its download is refused', async () => {
    job('shot-film', 1024, 'a');
    holdShot('withheld');
    // The download route's answer, for comparison: refused.
    assert.equal((await m.heldServer.refuseHeldFilmDownload('a', SHOTS))?.status, 409);
    const kept = await keep('kept-1');
    assert.equal(kept.status, 200, await kept.clone().text());
    assert.equal((await read('kept-1')).status, 404);
  });

  it('a shot withheld after the film was kept holds the kept copy from then on', async () => {
    job('shot-film', 1024, 'a');
    assert.equal((await keep('kept-2')).status, 200);
    assert.equal((await read('kept-2')).status, 200);
    holdShot('withheld');
    assert.equal((await read('kept-2')).status, 404);
    holdShot(null);
    assert.equal((await read('kept-2')).status, 200);
  });

  it('a page’s push of the entry with another shot list does not lift the hold', async () => {
    job('shot-film', 1024, 'a');
    holdShot('withheld');
    assert.equal((await keep('kept-3')).status, 200);
    m.gallery.upsertGalleryEntries('a', [
      {
        id: 'kept-3',
        promptId: '',
        prompt: 'Assembled film',
        comfyUrl: '',
        status: 'completed',
        queuedAt: 1,
        images: [],
        cutRecipe: {
          shots: [{ url: '/api/comfyui/view?filename=clean_00001_.mp4&subfolder=&type=output' }],
        },
      } as never,
    ]);
    assert.equal((await read('kept-3')).status, 404);
  });

  it('a film with no shot list (an earlier version) is not kept: 409, nothing written', async () => {
    job('shot-film', 1024, 'a', null);
    const response = await keep('kept-4');
    assert.equal(response.status, 409);
    assert.deepEqual(keptFiles(), []);
  });

  it('a register that can’t be read: 503, nothing written', async () => {
    job('shot-film', 1024, 'a');
    m.db
      .getStudioDb()
      .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
      .run('user:a', 'adult-held-register', '{not json', Date.now());
    m.held.resetAdultHeldRegisterCache();
    const response = await keep('kept-5');
    assert.equal(response.status, 503);
    assert.equal((await response.json()).adultRegisterUnreadable, true);
    assert.deepEqual(keptFiles(), []);
  });
});
