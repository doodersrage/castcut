/**
 * Server jobs belong to the person who started them (clip finishing, Make longer, film encodes):
 * with sign-in on, a user lists, reads, downloads and cancels only their own; an administrator
 * sees everyone's; a job recorded before owners were kept (no owner) is the administrator's.
 * With sign-in off, the one local user sees every job, as before.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// No real encode here: a film job waits until the test lets it finish, and Make longer stops at
// once (no ffmpeg), so each job is in the store with its owner without touching the GPU.
let releaseFilm: () => void = () => {};

type Mods = {
  db: typeof import('../sqlite/studio-db');
  jobsLog: typeof import('../sqlite/server-jobs');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  clip: typeof import('./clip-jobs-server');
  extend: typeof import('./extend-server');
  film: typeof import('../video/assemble-jobs');
  clipRoute: typeof import('../../app/api/clip/jobs/route');
  extendRoute: typeof import('../../app/api/clip/extend/route');
  filmRoute: typeof import('../../app/api/film/assemble/route');
  finishRoute: typeof import('../../app/api/clip/finish/route');
  soundRoute: typeof import('../../app/api/clip/sound-effect/route');
  rendersRoute: typeof import('../../app/api/cut/renders/route');
  renderQueue: typeof import('../film/cut-render-queue-server');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
};
let m: Mods;

before(async () => {
  const realEncode = await import('../video/server-encode');
  mock.module('../video/server-encode', {
    namedExports: {
      ...realEncode,
      isServerFilmEncodeAvailable: async () => true,
      resolveFfmpegBinary: async () => null,
      encodeFilmPlaylistServer: () =>
        new Promise(resolve => {
          releaseFilm = () =>
            resolve({
              buffer: Buffer.from('film-bytes'),
              mimeType: 'video/mp4',
              extension: 'mp4',
              width: 1080,
              height: 1920,
            });
        }),
    },
  });
  m = {
    db: await import('../sqlite/studio-db'),
    jobsLog: await import('../sqlite/server-jobs'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    clip: await import('./clip-jobs-server'),
    extend: await import('./extend-server'),
    film: await import('../video/assemble-jobs'),
    clipRoute: await import('../../app/api/clip/jobs/route'),
    extendRoute: await import('../../app/api/clip/extend/route'),
    filmRoute: await import('../../app/api/film/assemble/route'),
    finishRoute: await import('../../app/api/clip/finish/route'),
    soundRoute: await import('../../app/api/clip/sound-effect/route'),
    rendersRoute: await import('../../app/api/cut/renders/route'),
    renderQueue: await import('../film/cut-render-queue-server'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
  };
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let tempDir = '';

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-job-owner-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  m.clip.resetClipJobsForTest();
});

/** ComfyUI is away in these tests: this file's check passed before it went. */
async function checkedBefore(filename: string): Promise<void> {
  const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
  const { adultFileKey } = await import('../gallery/adult-check');
  writeComfyFileCheck(adultFileKey({ filename, subfolder: '', type: 'output' })!, 'a-hash', 'clear', 'the picture read as clean');
}

/**
 * Let a film encode a test started finish: it writes its film and its record into the data
 * folder as it ends, so the folder is removed only after that.
 */
async function settleFilms(): Promise<void> {
  for (let i = 0; i < 400 && m.film.filmAssembleBusy(); i += 1) {
    releaseFilm();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(m.film.filmAssembleBusy(), false, 'a film encode was still running');
}

afterEach(async () => {
  await settleFilms();
  m.clip.resetClipJobsForTest();
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  m.db.closeStudioDb();
});

/** Sign-in on with these accounts (the first is an admin); their session cookies. */
function signIn(...names: string[]): Record<string, string> {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const cookies: Record<string, string> = {};
  names.forEach((name, index) => {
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
  });
  return cookies;
}

const at = (pathAndQuery: string, cookie?: string, method = 'GET') =>
  new Request(`http://castcut.test${pathAndQuery}`, {
    method,
    headers: cookie ? { cookie } : {},
  });

/** A clip job as `owner` started it, that runs until it is cancelled. */
function startClip(owner: string | null) {
  const job = m.clip.startClipJob(
    'finish',
    ({ signal }) =>
      new Promise<string>((_, reject) =>
        signal.addEventListener('abort', () => reject(new m.clip.ClipJobCancelledError()))
      ),
    { owner }
  );
  assert.ok(job);
  return job;
}

async function listIds(cookie?: string): Promise<string[]> {
  const response = await m.clipRoute.GET(at('/api/clip/jobs', cookie));
  assert.equal(response.status, 200);
  const body = (await response.json()) as { jobs: Array<{ id: string }> };
  return body.jobs.map(job => job.id);
}

describe('clip jobs: each person sees and stops their own', () => {
  it('another user neither lists, reads nor cancels it; the owner and an admin do', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const job = startClip('alice');
    const byId = `/api/clip/jobs?jobId=${job.id}`;

    assert.deepEqual(await listIds(cookie.bob), []);
    assert.equal((await m.clipRoute.GET(at(byId, cookie.bob))).status, 404);
    assert.equal((await m.clipRoute.DELETE(at(byId, cookie.bob, 'DELETE'))).status, 404);
    assert.equal(m.clip.getClipJob(job.id)?.status, 'running', 'still running after the refusal');

    assert.deepEqual(await listIds(cookie.alice), [job.id]);
    const mine = await m.clipRoute.GET(at(byId, cookie.alice));
    assert.equal(mine.status, 200);
    const shown = ((await mine.json()) as { job: Record<string, unknown> }).job;
    assert.equal(shown.id, job.id);
    assert.equal('owner' in shown, false, 'the answer does not carry whose it is');

    assert.deepEqual(await listIds(cookie.admin), [job.id]);
    const cancelled = await m.clipRoute.DELETE(at(byId, cookie.admin, 'DELETE'));
    assert.equal(cancelled.status, 200);
    assert.equal(m.clip.getClipJob(job.id)?.status, 'cancelled');
  });

  it('the owner cancels their own', async () => {
    const cookie = signIn('admin', 'alice');
    const job = startClip('alice');
    const response = await m.clipRoute.DELETE(
      at(`/api/clip/jobs?jobId=${job.id}`, cookie.alice, 'DELETE')
    );
    assert.equal(response.status, 200);
    assert.equal(m.clip.getClipJob(job.id)?.status, 'cancelled');
  });

  it('after a restart, the recorded job is still only its owner’s (and an admin’s)', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const job = startClip('alice');
    m.clip.resetClipJobsForTest(); // memory gone, the record stays
    m.jobsLog.restartServerJobsForTest();
    const byId = `/api/clip/jobs?jobId=${job.id}`;
    assert.equal((await m.clipRoute.GET(at(byId, cookie.bob))).status, 404);
    const mine = await m.clipRoute.GET(at(byId, cookie.alice));
    assert.equal(mine.status, 200);
    const shown = ((await mine.json()) as { job: Record<string, unknown> }).job;
    assert.equal(shown.status, 'error');
    assert.equal('owner' in shown, false);
    assert.equal((await m.clipRoute.GET(at(byId, cookie.admin))).status, 200);
  });

  it('a job recorded without an owner (before owners were kept) is the admin’s alone', async () => {
    const cookie = signIn('admin', 'alice');
    m.jobsLog.journalServerJob('clip', {
      id: 'old-clip-job',
      tool: 'finish',
      status: 'completed',
      done: 1,
      total: 1,
      note: 'Done',
      startedAt: 1,
      url: '/api/comfyui/view?filename=old.mp4&subfolder=&type=output',
    });
    const byId = '/api/clip/jobs?jobId=old-clip-job';
    assert.equal((await m.clipRoute.GET(at(byId, cookie.alice))).status, 404);
    assert.equal((await m.clipRoute.GET(at(byId, cookie.admin))).status, 200);
  });

  it('with sign-in off, every job is listed, read and cancelled as before', async () => {
    const job = startClip(null);
    const old = 'old-clip-job';
    m.jobsLog.journalServerJob('clip', { id: old, tool: 'finish', status: 'completed' });
    assert.deepEqual(await listIds(), [job.id]);
    assert.equal((await m.clipRoute.GET(at(`/api/clip/jobs?jobId=${old}`))).status, 200);
    assert.equal((await m.clipRoute.GET(at(`/api/clip/jobs?jobId=${job.id}`))).status, 200);
    const cancelled = await m.clipRoute.DELETE(at(`/api/clip/jobs?jobId=${job.id}`, '', 'DELETE'));
    assert.equal(cancelled.status, 200);
    assert.equal(m.clip.getClipJob(job.id)?.status, 'cancelled');
  });

  it('signed out, with sign-in on: 401', async () => {
    signIn('admin');
    assert.equal((await m.clipRoute.GET(at('/api/clip/jobs'))).status, 401);
  });
});

describe('Make longer jobs: each person sees their own', () => {
  const input = (userId: string | null) =>
    ({
      clipUrl: '/api/comfyui/view?filename=a.mp4&subfolder=&type=output',
      scene: 'The shot carries on.',
      heat: 'clean',
      requestOrigin: 'http://castcut.test',
      userId,
    }) as Parameters<typeof m.extend.startClipExtendJob>[0];

  it('another user cannot read it, before or after a restart; the owner and an admin can', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const job = m.extend.startClipExtendJob(input('alice'));
    const byId = `/api/clip/extend?jobId=${job.id}`;
    assert.equal((await m.extendRoute.GET(at(byId, cookie.bob))).status, 404);
    const mine = await m.extendRoute.GET(at(byId, cookie.alice));
    assert.equal(mine.status, 200);
    assert.equal('owner' in ((await mine.json()) as { job: object }).job, false);
    assert.equal((await m.extendRoute.GET(at(byId, cookie.admin))).status, 200);

    // Let it stop (no ffmpeg here), then read it back from the record as after a restart.
    for (let i = 0; i < 200 && m.extend.getClipExtendJob(job.id)?.status === 'running'; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    m.jobsLog.restartServerJobsForTest();
    // The record carries whose it is (memory is gone after a restart).
    const recorded = m.jobsLog.readJournaledServerJob<{ status: string; owner?: string }>(
      'extend',
      job.id
    );
    assert.equal(recorded?.owner, 'alice');
    m.jobsLog.journalServerJob('extend', { id: 'old-extend', status: 'completed', done: 1 });
    assert.equal((await m.extendRoute.GET(at(byId, cookie.bob))).status, 404);
    assert.equal((await m.extendRoute.GET(at(byId, cookie.alice))).status, 200);
    const old = '/api/clip/extend?jobId=old-extend';
    assert.equal((await m.extendRoute.GET(at(old, cookie.alice))).status, 404);
    assert.equal((await m.extendRoute.GET(at(old, cookie.admin))).status, 200);
  });

  it('with sign-in off, it reads as before', async () => {
    const job = m.extend.startClipExtendJob(input(null));
    assert.equal((await m.extendRoute.GET(at(`/api/clip/extend?jobId=${job.id}`))).status, 200);
  });
});

describe('film encodes: each person sees and downloads their own', () => {
  const VIEW = '/api/comfyui/view?filename=a_00001_.mp4&subfolder=&type=output';
  const shots = [{ url: VIEW, kind: 'clip' as const, title: 'A' }];

  beforeEach(() => checkedBefore('a_00001_.mp4'));

  async function finished(id: string) {
    releaseFilm();
    for (let i = 0; i < 400 && m.film.getFilmAssembleJob(id)?.status !== 'completed'; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(m.film.getFilmAssembleJob(id)?.status, 'completed');
  }

  it('another user can neither read nor download it; the owner and an admin can', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const job = await m.film.startFilmAssembleJob({ shots, userId: 'alice' });
    await finished(job.id);
    const byId = `/api/film/assemble?jobId=${job.id}`;
    const download = `${byId}&download=1`;
    assert.equal((await m.filmRoute.GET(at(byId, cookie.bob))).status, 404);
    assert.equal((await m.filmRoute.GET(at(download, cookie.bob))).status, 404);
    assert.equal((await m.filmRoute.GET(at(`${byId}&download=stems`, cookie.bob))).status, 404);

    const mine = await m.filmRoute.GET(at(byId, cookie.alice));
    assert.equal(mine.status, 200);
    assert.equal('owner' in ((await mine.json()) as { job: object }).job, false);
    const film = await m.filmRoute.GET(at(download, cookie.alice));
    assert.equal(film.status, 200);
    assert.equal(Buffer.from(await film.arrayBuffer()).toString(), 'film-bytes');
    assert.equal((await m.filmRoute.GET(at(download, cookie.admin))).status, 200);
    const recorded = m.jobsLog.readJournaledServerJob<{ status: string; owner?: string }>(
      'film',
      job.id
    );
    assert.equal(recorded?.owner, 'alice', 'the record carries whose it is');
  });

  it('a recorded film with no owner is the admin’s; sign-in off reads every film', async () => {
    const cookie = signIn('admin', 'alice');
    m.jobsLog.journalServerJob('film', { id: 'old-film', status: 'error', ratio: 0, label: 'x' });
    const old = '/api/film/assemble?jobId=old-film';
    assert.equal((await m.filmRoute.GET(at(old, cookie.alice))).status, 404);
    assert.equal((await m.filmRoute.GET(at(old, cookie.admin))).status, 200);
    delete process.env.PROMPT_AUTH_ENABLED;
    m.auth.invalidateAuthStoreCache();
    // Accounts exist in this data folder, so sign-in stays on; a fresh one is sign-in off.
    m.db.closeStudioDb();
    process.env.PROMPT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-job-owner-off-'));
    try {
      const job = await m.film.startFilmAssembleJob({ shots, userId: null });
      assert.equal(
        (await m.filmRoute.GET(at(`/api/film/assemble?jobId=${job.id}`))).status,
        200
      );
    } finally {
      // Its film and record are written into this folder as it ends: removed after that.
      await settleFilms();
      m.db.closeStudioDb();
      fs.rmSync(process.env.PROMPT_DATA_DIR!, { recursive: true, force: true });
      process.env.PROMPT_DATA_DIR = tempDir;
    }
  });

  /** Withhold the film's shot in its owner's adult record (as the adult check does). */
  function withhold(owner: string) {
    m.held.recordAdultHeldFile(
      owner,
      'held-shot',
      { file: { filename: 'a_00001_.mp4', subfolder: '', type: 'output' } },
      'withheld'
    );
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
  }

  it('a shot withheld after the encode started holds the film at download, for the owner and an admin', async () => {
    const cookie = signIn('admin', 'alice');
    const job = await m.film.startFilmAssembleJob({ shots, userId: 'alice' });
    await finished(job.id);
    const byId = `/api/film/assemble?jobId=${job.id}`;
    assert.equal((await m.filmRoute.GET(at(`${byId}&download=1`, cookie.alice))).status, 200);
    withhold('alice');
    for (const who of ['alice', 'admin']) {
      for (const which of ['1', 'stems']) {
        const response = await m.filmRoute.GET(at(`${byId}&download=${which}`, cookie[who]));
        assert.equal(response.status, 409, `${who}, download=${which}`);
        const body = (await response.json()) as { adultHeld?: number[] };
        assert.deepEqual(body.adultHeld, [0]);
      }
    }
    // The status itself still answers (nothing of the film leaves with it).
    assert.equal((await m.filmRoute.GET(at(byId, cookie.alice))).status, 200);
  });

  it('with sign-in off, a shot withheld since the encode holds the film too', async () => {
    const job = await m.film.startFilmAssembleJob({ shots, userId: null });
    await finished(job.id);
    withhold('');
    const response = await m.filmRoute.GET(at(`/api/film/assemble?jobId=${job.id}&download=1`));
    assert.equal(response.status, 409);
  });

  it('an unreadable adult record: the download is refused with 503', async () => {
    const cookie = signIn('admin', 'alice');
    const job = await m.film.startFilmAssembleJob({ shots, userId: 'alice' });
    await finished(job.id);
    m.db
      .getStudioDb()
      .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
      .run('global', 'adult-held-register', '{"v":1,"entries":{"x":{"s":"pend', 1);
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
    const errors = console.error;
    console.error = () => {};
    try {
      const response = await m.filmRoute.GET(
        at(`/api/film/assemble?jobId=${job.id}&download=1`, cookie.alice)
      );
      assert.equal(response.status, 503);
    } finally {
      console.error = errors;
    }
  });

  it('a film recorded without its shots (an earlier version) is not downloaded', async () => {
    const cookie = signIn('admin', 'alice');
    m.jobsLog.journalServerJob('film', {
      id: 'old-done-film',
      status: 'completed',
      ratio: 1,
      label: 'Done',
      owner: 'alice',
      outputRelativePath: 'film-output/old-done-film.mp4',
    });
    fs.mkdirSync(path.join(tempDir, 'film-output'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'film-output', 'old-done-film.mp4'), 'old-bytes');
    for (const who of ['alice', 'admin']) {
      const response = await m.filmRoute.GET(
        at('/api/film/assemble?jobId=old-done-film&download=1', cookie[who])
      );
      assert.equal(response.status, 409, who);
      assert.match(((await response.json()) as { error: string }).error, /earlier version/);
    }
  });
});

describe('clip tools while another clip job runs', () => {
  const post = (route: string, body: unknown, cookie: string) =>
    new Request(`http://castcut.test${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(body),
    });

  it('another account is told only that one is running; the owner and an admin see which', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const job = startClip('alice');
    for (const [name, start] of [
      ['finish', () => m.finishRoute.POST(post('/api/clip/finish', { clipUrl: '/b.mp4' }, cookie.bob!))],
      ['sound', () => m.soundRoute.POST(post('/api/clip/sound-effect', { words: 'rain' }, cookie.bob!))],
    ] as const) {
      const refused = await start();
      assert.equal(refused.status, 409, name);
      const body = (await refused.json()) as Record<string, unknown>;
      assert.equal('running' in body, false, `${name}: nothing of the other job`);
      assert.equal(body.busy, true);
      assert.equal(JSON.stringify(body).includes(job.id), false);
    }
    for (const who of ['alice', 'admin']) {
      const refused = await m.finishRoute.POST(
        post('/api/clip/finish', { clipUrl: '/b.mp4' }, cookie[who]!)
      );
      assert.equal(refused.status, 409);
      const body = (await refused.json()) as { running?: { id: string } };
      assert.equal(body.running?.id, job.id, who);
    }
  });
});

describe('Cut renders: the download is checked again', () => {
  const VIEW = '/api/comfyui/view?filename=r_00001_.mp4&subfolder=&type=output';

  beforeEach(() => checkedBefore('r_00001_.mp4'));

  /** A queue of its own in this test's data folder, polling quickly. */
  function freshQueue() {
    const queue = m.renderQueue.createCutRenderQueue({
      dir: () => path.join(tempDir, 'cut-renders'),
      start: m.film.startFilmAssembleJob,
      job: m.film.getFilmAssembleJob,
      stems: () => null,
      refs: () => null,
      busy: () => false,
      forget: () => {},
      dataDir: () => tempDir,
      pollMs: 5,
      now: () => Date.now(),
      refusal: () => null,
      notify: () => {},
    });
    (globalThis as { __castcutCutRenders?: unknown }).__castcutCutRenders = queue;
    return queue;
  }

  afterEach(() => {
    const holder = globalThis as { __castcutCutRenders?: { close: () => void } };
    holder.__castcutCutRenders?.close();
    delete holder.__castcutCutRenders;
  });

  /** Alice lines up a render of one shot; it renders (stand-in encode) and is done. */
  async function renderedBy(cookie: string): Promise<string> {
    const queue = freshQueue();
    const response = await m.rendersRoute.POST(
      new Request('http://castcut.test/api/cut/renders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify({
          label: 'Film',
          filename: 'walk',
          request: { shots: [{ url: VIEW, kind: 'clip', title: 'Walk' }] },
        }),
      })
    );
    assert.equal(response.status, 202);
    const { render } = (await response.json()) as { render: { id: string } & object };
    assert.equal('adultRefs' in render, false, 'the page is not sent the shot list');
    for (let i = 0; i < 400 && (await queue.get(render.id))?.status !== 'done'; i += 1) {
      releaseFilm();
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal((await queue.get(render.id))?.status, 'done');
    // It still tidies up and saves its list after it reads done: let that finish.
    await queue.idle();
    return render.id;
  }

  const download = (id: string, cookie: string) =>
    m.rendersRoute.GET(at(`/api/cut/renders?id=${id}&download=film`, cookie));

  it('a shot withheld after the render holds its download (409)', async () => {
    const cookie = signIn('admin', 'alice');
    const id = await renderedBy(cookie.alice!);
    assert.equal((await download(id, cookie.alice!)).status, 200);
    m.held.recordAdultHeldFile(
      'alice',
      'held-render-shot',
      { file: { filename: 'r_00001_.mp4', subfolder: '', type: 'output' } },
      'withheld'
    );
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
    const refused = await download(id, cookie.alice!);
    assert.equal(refused.status, 409);
    assert.deepEqual(((await refused.json()) as { adultHeld?: number[] }).adultHeld, [0]);
  });

  it('an unreadable adult record: 503', async () => {
    const cookie = signIn('admin', 'alice');
    const id = await renderedBy(cookie.alice!);
    m.db
      .getStudioDb()
      .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
      .run('global', 'adult-held-register', '{"v":1,"entries":{"x":{"s":"pend', 1);
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
    const errors = console.error;
    console.error = () => {};
    try {
      assert.equal((await download(id, cookie.alice!)).status, 503);
    } finally {
      console.error = errors;
    }
  });

  it('a render lined up by an earlier version (no shot list kept) is not downloaded', async () => {
    const cookie = signIn('admin', 'alice');
    const dir = path.join(tempDir, 'cut-renders');
    fs.mkdirSync(dir, { recursive: true });
    const id = 'roldrender01';
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify([
        {
          id,
          label: 'Film',
          filename: 'old',
          status: 'done',
          ratio: 1,
          progress: 'Done',
          createdAt: Date.now(),
          finishedAt: Date.now(),
          extension: 'mp4',
          userId: 'alice',
        },
      ])
    );
    fs.writeFileSync(path.join(dir, `${id}.mp4`), 'old-film');
    freshQueue();
    const refused = await download(id, cookie.alice!);
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { error: string }).error, /earlier version/);
  });
});
