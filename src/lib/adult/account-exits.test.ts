/**
 * Films, packages, links, ZIPs and backups on an install with several accounts: what is held stays,
 * and what isn't goes as before.
 */

import { stillPassed } from './clean-stills-harness';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
  archiveDownload: typeof import('../../app/api/gallery/archive/[jobId]/download/route');
  release: typeof import('./adult-release-server');
  verdicts: typeof import('./server-verdict-server');
  classifier: typeof import('./nudity-classifier-server');
  jobs: typeof import('../video/assemble-jobs');
  cloud: typeof import('./cloud-upload-check-server');
  notices: typeof import('../sqlite/server-notices');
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
    archiveDownload: await import('../../app/api/gallery/archive/[jobId]/download/route'),
    release: await import('./adult-release-server'),
    verdicts: await import('./server-verdict-server'),
    classifier: await import('./nudity-classifier-server'),
    jobs: await import('../video/assemble-jobs'),
    cloud: await import('./cloud-upload-check-server'),
    notices: await import('../sqlite/server-notices'),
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

function standIns() {
  answer = null;
  gateSays = 'cannot run';
  waitingReads = [];
  m.untraced.setUntracedCheckDepsForTests({
    classify: () => {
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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-accounts-'));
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

type Who = { headers: Record<string, string>; userId: string };
let people: Record<string, Who> = {};
function signIn() {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  people = {};
  for (const [name, role] of [
    ['alice', 'user'],
    ['bob', 'user'],
    ['boss', 'admin'],
  ] as const) {
    const user = m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role,
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    people[name] = {
      userId: name,
      headers: {
        cookie: `prompt-studio-session=${m.session.createSessionToken({
          userId: user.id,
          username: user.username,
          role: user.role,
        })}`,
      },
    };
  }
}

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

const shot = (url: string) => ({
  url,
  kind: 'still',
  title: 'a street',
  durSec: 1,
  durationSec: 1,
});
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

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

/** What couldn't be told is counted apart, never as withheld, and not whose record it is. */
function saysNotChecked(
  body: Record<string, unknown>,
  counts: Record<string, unknown>,
  expected: boolean
) {
  assert.equal(body.couldNotCheckLeftOut, expected ? 1 : undefined);
  assert.equal(counts.couldNotCheckLeftOut, expected ? 1 : undefined);
  if (!expected) return;
  assert.equal(body.adultHeldLeftOut, undefined);
  // Known by its name only: another try may never help, so none is promised.
  assert.match(String(body.message), /^1 could not be checked, so it was left out\.(?! Try again)/);
  assert.equal(/alice/.test(JSON.stringify(body)), false);
}

/** The finished ZIP's job; null: refused before it was made. */
async function zipOf(who: Who, ...entries: Record<string, unknown>[]) {
  refresh();
  const started = await m.archive.POST(
    req('/api/gallery/archive', who.headers, {
      entries: entries.map(entry => ({
        promptId: `job-${String(entry.id)}`,
        status: 'completed',
        comfyUrl: COMFY,
        ...entry,
      })),
    })
  );
  const body = await bodyOf(started);
  if (started.status === 409) return null;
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


const SHARED = 'shared_00001_.png';
/** A file every account may use, its picture check passed. */
function sharedFile(filename = SHARED, buffer: Buffer = PICTURE) {
  comfyFiles[filename] = buffer;
  m.owners.recordComfyFileOwner(output(filename), '', 'output');
  passedCheck(filename, buffer);
}
const passedCheck = (filename: string, buffer: Buffer) =>
  stillPassed(m.owners,
    m.check.adultFileKey(output(filename))!,
    m.seal.sha256Hex(buffer));
type Mark = 'pending' | 'withheld';
function mark(owner: string, state: Mark | null, sha256?: string, filename = SHARED) {
  m.held.recordAdultHeldFile(owner, `take-of-${owner}`, { file: output(filename), sha256 }, state);
  refresh();
}
const OLDER = () => m.seal.sha256Hex(Buffer.from('an older picture'));
/** A hold on other content of the shared name (`read`: with what the server read). */
function markOlder(owner: string, read = true) {
  mark(owner, 'withheld', OLDER());
  if (!read) return;
  const [fileKey] = m.held.readAdultHeldRegister(owner).entries[`take-of-${owner}`]!.k;
  m.held.linkAdultFileReads(owner, `take-of-${owner}`, [
    { fileKey: fileKey!, sha256: OLDER() },
  ]);
  refresh();
}
/** The list reads again: as it was. */
let whole: { json: string } | undefined;
function mendList(owner: string) {
  m.db
    .getStudioDb()
    .prepare("UPDATE kv SET json = ? WHERE key = 'adult-held-register' AND scope = ?")
    .run(whole!.json, `user:${owner}`);
  refresh();
}
/** A list that doesn't read. */
function breakList(owner: string) {
  whole = m.db
    .getStudioDb()
    .prepare("SELECT json FROM kv WHERE key = 'adult-held-register' AND scope = ?")
    .get(`user:${owner}`) as { json: string } | undefined;
  m.db
    .getStudioDb()
    .prepare("UPDATE kv SET json = '{no' WHERE key = 'adult-held-register' AND scope = ?")
    .run(`user:${owner}`);
  refresh();
}

/** A second of tone, as a .wav. */
const TONE = (() => {
  const rate = 8000;
  const wav = Buffer.alloc(44 + rate * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + rate * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(rate * 2, 40);
  for (let at = 0; at < rate; at += 1) {
    wav.writeInt16LE(Math.round(8000 * Math.sin((at * 440 * 2 * Math.PI) / rate)), 44 + at * 2);
  }
  return `data:audio/wav;base64,${wav.toString('base64')}`;
})();

const film = (filename = SHARED) => ({
  shots: [shot(viewOf(filename))],
  width: 320,
  height: 180,
  stems: true,
  // Something to make stems of.
  audioBedUrl: TONE,
});

/** Each finished download: makes one, and gives the ask for it. */
const DOWNLOADS: { name: string; make: (who: Who) => Promise<() => Promise<Response>> }[] = [
  ...(['film', 'stems'] as const).map(which => ({
    name: `Cut render, ${which}`,
    make: async (who: Who) => {
      const made = await m.renders.POST(
        req('/api/cut/renders', who.headers, { request: film(), filename: 'x' })
      );
      assert.equal(made.status, 202, await made.clone().text());
      const id = String(((await bodyOf(made)).render as { id: string }).id);
      for (let tries = 0; tries < 1500; tries += 1) {
        const list = (await bodyOf(await m.renders.GET(req('/api/cut/renders', who.headers))))
          .renders as Array<{ id: string; status: string }>;
        const status = list.find(item => item.id === id)?.status ?? '';
        assert.notEqual(status, 'error');
        if (status === 'done') break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return () => m.renders.GET(req(`/api/cut/renders?id=${id}&download=${which}`, who.headers));
    },
  })),
  ...(['1', 'stems'] as const).map(which => ({
    name: `film job, ${which === '1' ? 'film' : 'stems'}`,
    make: async (who: Who) => {
      const made = await m.assemble.POST(req('/api/film/assemble', who.headers, film()));
      assert.equal(made.status, 202, await made.clone().text());
      const id = String(((await bodyOf(made)).job as { id: string }).id);
      await filmJobsDone();
      return () =>
        m.assemble.GET(req(`/api/film/assemble?jobId=${id}&download=${which}`, who.headers));
    },
  })),
  {
    name: 'Gallery ZIP',
    make: async (who: Who) => {
      const job = await zipOf(who, { id: 'pick-1', images: [output(SHARED)] });
      assert.equal(job?.status, 'ready');
      return () =>
        m.archiveDownload.GET(req(`/api/gallery/archive/${job!.id}/download`, who.headers), {
          params: Promise.resolve({ jobId: job!.id }),
        });
    },
  },
  {
    name: 'editor package',
    make: async (who: Who) => {
      const made = await m.filmExport.POST(
        req('/api/film/export', who.headers, {
          recipe: { version: 1, shots: film().shots },
          name: 'x',
        })
      );
      assert.equal(made.status, 200, await made.clone().text());
      const { url } = await bodyOf(made);
      return () => m.filmExport.GET(req(String(url), who.headers));
    },
  },
];
/** Each ask that starts one. */
const STARTS: { name: string; ok: number; ask: (who: Who, filename?: string) => Promise<Response> }[] = [
  {
    name: 'Cut render',
    ok: 202,
    ask: (who, name) =>
      m.renders.POST(req('/api/cut/renders', who.headers, { request: film(name), filename: 'x' })),
  },
  {
    name: 'film render',
    ok: 202,
    ask: (who, name) => m.assemble.POST(req('/api/film/assemble', who.headers, film(name))),
  },
  {
    name: 'editor package',
    ok: 200,
    ask: (who, name) =>
      m.filmExport.POST(
        req('/api/film/export', who.headers, {
          recipe: { version: 1, shots: film(name).shots },
          name: 'x',
        })
      ),
  },
  {
    name: 'editor project',
    ok: 200,
    ask: (who, name) =>
      m.exportProject.POST(
        req('/api/cut/export-project', who.headers, { shots: film(name).shots })
      ),
  },
];

describe('exits with several accounts', { skip: !ffmpeg && 'no ffmpeg' }, () => {
  beforeEach(() => {
    signIn();
    sharedFile();
    refresh();
  });
  // A render started and refused or left alone: none outlives its data folder.
  afterEach(async () => {
    await filmJobsDone();
  });

  it('editor package: a shot is listed as a shot', async () => {
    const bob = people.bob!;
    const shots = [{ ...film().shots[0]!, title: 'Mine', sound: true }];
    const made = await m.filmExport.POST(
      req('/api/film/export', bob.headers, { recipe: { version: 1, shots }, name: 'x' })
    );
    assert.equal(made.status, 200, await made.clone().text());
    const { url } = await bodyOf(made);
    mark('alice', 'withheld');
    const held = await m.filmExport.GET(req(String(url), bob.headers));
    assert.equal(held.status, 409);
    const says = String((await bodyOf(held)).error);
    assert.ok(says.includes('1 shot (Mine)'), says);
  });

  for (const { name, make } of DOWNLOADS) {
    for (const state of ['pending', 'withheld'] as const) {
      it(`${name}: held (${state}), it stays`, async () => {
        const get = await make(people.bob!);
        mark('alice', state);
        assert.equal((await get()).status, 409);
      });
    }
    it(`${name}: a list that can’t be read is a 503, then it goes`, async () => {
      const get = await make(people.bob!);
      mark('alice', 'pending', undefined, 'another.png');
      breakList('alice');
      assert.equal((await get()).status, 503);
      mark('bob', 'pending', undefined, 'another.png');
      m.db.getStudioDb().prepare("DELETE FROM kv WHERE key = 'adult-held-register' AND scope = 'user:alice'").run();
      refresh();
      assert.equal((await get()).status, 200);
    });
    it(`${name}: nothing in it held, it goes`, async () => {
      const get = await make(people.bob!);
      mark('alice', 'withheld', undefined, 'another.png');
      assert.equal((await get()).status, 200);
    });
    it(`${name}: a hold on other content of that name, it goes`, async () => {
      const get = await make(people.bob!);
      markOlder('alice');
      assert.equal((await get()).status, 200);
    });
    it(`${name}: a hold known by its name, it stays`, async () => {
      const get = await make(people.bob!);
      markOlder('alice', false);
      assert.equal((await get()).status, 409);
    });
    it(`${name}: a hold on this very content, it stays`, async () => {
      const get = await make(people.bob!);
      mark('alice', 'withheld', m.seal.sha256Hex(PICTURE));
      assert.equal((await get()).status, 409);
    });
  }

  for (const { name, ok, ask } of STARTS) {
    it(`${name}: with a held shot it isn’t made; without, it is`, async () => {
      mark('alice', 'withheld');
      assert.equal((await ask(people.bob!)).status, 409);
      mark('alice', null);
      assert.equal((await ask(people.bob!)).status, ok);
    });
    it(`${name}: nothing in it held, it is made`, async () => {
      markOlder('alice');
      assert.equal((await ask(people.bob!)).status, ok);
      sharedFile('clean.png');
      assert.equal((await ask(people.bob!, 'clean.png')).status, ok);
    });
  }

  it('a hold takes effect at once, and its refusal names only the shot', async () => {
    const get = await DOWNLOADS.find(each => each.name === 'film job, film')!.make(people.bob!);
    assert.equal((await get()).status, 200);
    // Written as a route writes it: no cache is reset here.
    m.held.recordAdultHeldFile(
      'alice',
      'untraced:x',
      { file: output(SHARED) },
      'pending',
      'a reason of its own'
    );
    const refused = await get();
    assert.equal(refused.status, 409);
    const said = JSON.stringify(await bodyOf(refused));
    assert.match(said, /a street/);
    assert.doesNotMatch(said, /alice|untraced|reason of its own|account/i);
  });

  it('a waiting hold is checked by the server once a download meets it, then the film goes', async () => {
    const get = await DOWNLOADS.find(each => each.name === 'film job, film')!.make(people.bob!);
    row(people.alice!, 'take-1', {
      images: [output(SHARED)],
      adultCheck: { state: 'passed', at: 1, reason: 'page gate' },
    });
    m.held.recordAdultHeldFile('alice', 'take-1', { file: output(SHARED) }, 'pending');
    refresh();
    // Only its picture was read so far.
    m.db.getStudioDb().prepare("DELETE FROM comfy_file_checks WHERE file_key LIKE 'gate:%'").run();
    answer = { flag: 'clean' };
    let asks = 0;
    m.verdicts.setServerGateAskForTests(async () => {
      asks += 1;
      return {
        available: true,
        reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' },
      } as never;
    });
    m.release.resetAdultReleasesForTests();
    try {
      assert.equal((await get()).status, 409);
      await new Promise(resolve => setTimeout(resolve, 20));
      await m.release.adultReleasesIdle();
      assert.ok(asks > 0);
      assert.equal(m.held.readAdultHeldRegister('alice').entries['take-1'], undefined);
      assert.equal((await get()).status, 200);
    } finally {
      m.verdicts.setServerGateAskForTests(null);
    }
  });

  it('a film whose shot can’t be read just now is a 503, and goes on a later try', async () => {
    for (const name of ['film job, film', 'editor package']) {
      sharedFile();
      const get = await DOWNLOADS.find(each => each.name === name)!.make(people.bob!);
      markOlder('alice');
      delete comfyFiles[SHARED];
      assert.equal((await get()).status, 503, name);
      sharedFile();
      assert.equal((await get()).status, 200, name);
      mark('alice', null);
    }
  });

  it('a shot named every way it can be: held by its overlay or its entry too', async () => {
    const full = (over: Record<string, unknown>) => ({
      ...film(),
      shots: [{ ...shot(viewOf('base.png')), entryId: 'e-1', promptId: 'p-1', ...over }],
    });
    sharedFile('base.png');
    for (const over of [{ pipUrl: viewOf(SHARED) }, { entryId: 'take-of-alice' }]) {
      const body = full(over);
      const made = await m.assemble.POST(
        req('/api/film/assemble', people.bob!.headers, body)
      );
      assert.equal(made.status, 202, await made.clone().text());
      const id = String(((await bodyOf(made)).job as { id: string }).id);
      await filmJobsDone();
      const get = () =>
        m.assemble.GET(req(`/api/film/assemble?jobId=${id}&download=1`, people.bob!.headers));
      assert.equal((await get()).status, 200, JSON.stringify(over));
      mark('alice', 'withheld');
      assert.equal((await get()).status, 409, JSON.stringify(over));
      const again = await m.assemble.POST(
        req('/api/film/assemble', people.bob!.headers, body)
      );
      assert.equal(again.status, 409, JSON.stringify(over));
      mark('alice', null);
    }
  });

  it('an editor package whose clip’s still is held stays', async () => {
    sharedFile('base.png');
    const shots = [{ ...shot(viewOf('base.png')), stillEntryId: 'take-of-alice' }];
    const ask = () =>
      m.filmExport.POST(
        req('/api/film/export', people.bob!.headers, { recipe: { version: 1, shots }, name: 'x' })
      );
    const made = await ask();
    assert.equal(made.status, 200);
    mark('alice', 'withheld');
    const { url } = await bodyOf(made);
    assert.equal((await m.filmExport.GET(req(String(url), people.bob!.headers))).status, 409);
    assert.equal((await ask()).status, 409);
  });

  it('a film of a tool’s result follows what it was made from', async () => {
    comfyFiles['made.png'] = PICTURE;
    m.owners.recordComfyFileOwner(output('made.png'), 'bob', 'output');
    passedCheck('made.png', PICTURE);
    m.held.recordAdultHeldDerived(
      'bob',
      { url: viewOf(SHARED) },
      [output('made.png')],
      viewOf(SHARED)
    );
    const made = await m.assemble.POST(
      req('/api/film/assemble', people.bob!.headers, film('made.png'))
    );
    assert.equal(made.status, 202, await made.clone().text());
    const id = String(((await bodyOf(made)).job as { id: string }).id);
    await filmJobsDone();
    const get = () =>
      m.assemble.GET(req(`/api/film/assemble?jobId=${id}&download=1`, people.bob!.headers));
    assert.equal((await get()).status, 200);
    mark('alice', 'withheld');
    assert.equal((await get()).status, 409);
    // A hold on other content of the source's name.
    markOlder('alice');
    assert.equal((await get()).status, 200);
  });

  it('a film with no recorded owner: held (pending), it stays', async () => {
    const refs = { shots: film().shots };
    assert.equal(await m.heldServer.refuseHeldFilmDownload(null, refs), null);
    mark('boss', 'pending');
    assert.equal((await m.heldServer.refuseHeldFilmDownload(null, refs))?.status, 409);
    mark('boss', null);
    assert.equal(await m.heldServer.refuseHeldFilmDownload(null, refs), null);
  });

  it('a kept film with no recipe on its row follows its shots', async () => {
    await keptFilm(people.bob!, false);
    const share = () =>
      m.filmReview.POST(
        req('/api/film/review', people.bob!.headers, { entryId: 'film-9', title: 'x' })
      );
    assert.equal((await share()).status, 200);
    mark('alice', 'withheld');
    assert.notEqual((await share()).status, 200);
  });

  it('a backup and a list that can’t be read', async () => {
    await keptFilm(people.bob!);
    mark('alice', 'pending', undefined, 'another.png');
    breakList('alice');
    const ordered = await m.backupRoute.POST(
      req('/api/storage/media-backup', people.bob!.headers, { comfyFiles: [] })
    );
    assert.equal(ordered.status, 503);
    mendList('alice');
    assert.ok((await startBackup(people.bob!)).names.some(name => name.includes('film-9/')));
  });

  it('the ask a page makes before it packs a file', async () => {
    const ask = async (name: string) =>
      (
        (await bodyOf(
          await m.heldRoute.POST(
            req('/api/adult-check/held', people.bob!.headers, { urls: [viewOf(name)] })
          )
        )) as { held: unknown[] }
      ).held.length;
    assert.equal(await ask(SHARED), 0);
    mark('alice', 'withheld');
    assert.equal(await ask(SHARED), 1);
    sharedFile('clean.png');
    assert.equal(await ask('clean.png'), 0);
  });

  /** A film Bob made, kept by `keeper` from the server's own copy of the encode. */
  async function keptFilm(keeper: Who, recipe = true) {
    const made = await m.assemble.POST(req('/api/film/assemble', people.bob!.headers, film()));
    const jobId = String(((await bodyOf(made)).job as { id: string }).id);
    await filmJobsDone();
    const kept = await m.jobs.keepFinishedFilm({
      jobId,
      entryId: 'film-9',
      userId: keeper.userId,
      viewer: { userId: keeper.userId, all: keeper === people.boss },
    });
    assert.equal(kept.ok, true, JSON.stringify(kept));
    row(keeper, 'film-9', {
      promptId: 'film-film-9',
      derivedKind: 'film',
      adultCheck: { state: 'passed', at: 1, inherited: true },
      images: [output('film-9.mp4')],
      ...(recipe ? { cutRecipe: { version: 1, shots: film().shots } } : {}),
    });
  }

  for (const keeper of ['bob', 'boss']) {
    for (const [marker, state] of [
      ['alice', 'pending'],
      ['alice', 'withheld'],
      ['bob', 'withheld'],
    ] as const) {
      it(`a kept film with a held shot: no link, backup or ZIP (${keeper}, ${marker}, ${state})`, async () => {
        const who = people[keeper]!;
        await keptFilm(who);
        const share = () =>
          m.filmReview.POST(req('/api/film/review', who.headers, { entryId: 'film-9', title: 'x' }));
        const made = await share();
        assert.equal(made.status, 200, await made.clone().text());
        const { token } = (await bodyOf(made)).review as { token: string };
        const context = { params: Promise.resolve({ token }) };
        const open = async () => {
          m.egress.resetUntracedReviewAnswersForTests();
          return [
            await m.reviewPage.GET(req('/x'), context),
            await m.reviewVideo.GET(req('/x'), context),
          ].map(response => response.status);
        };
        const inBackup = async () =>
          (await startBackup(who)).names.some(name => name.includes('film-9/'));
        const zipped = async () =>
          (await zipOf(who, { id: 'film-9', images: [output('film-9.mp4')] }))?.status ?? '';
        assert.deepEqual(await open(), [200, 200]);
        assert.equal(await inBackup(), true);
        assert.equal(await zipped(), 'ready');
        mark(marker, state);
        const said = {
          share: (await share()).status === 200,
          open: (await open()).includes(200),
          backup: await inBackup(),
          zip: (await zipped()) === 'ready',
        };
        assert.deepEqual(said, { share: false, open: false, backup: false, zip: false });
        mark(marker, null);
        assert.deepEqual(await open(), [200, 200]);
        assert.equal(await inBackup(), true);
      });
    }
  }

  // A film kept earlier, and another account's record.
  for (const [said, record, now, goes] of [
    ['other content, by its content', 'other', 'there', true],
    ['this content, and no shot', 'same', 'gone', false],
    ['its name, and no shot', 'name', 'gone', false],
    ['its name, and the shot', 'name', 'there', false],
    ['its name, and another file', 'name', 'used again', false],
  ] as const) {
    it(`a kept film and another account’s record: ${said}`, async () => {
      const bob = people.bob!;
      await keptFilm(bob);
      if (record === 'other') markOlder('alice');
      else mark('alice', 'withheld', record === 'same' ? m.seal.sha256Hex(PICTURE) : undefined);
      if (now === 'gone') delete comfyFiles[SHARED];
      if (now === 'used again') sharedFile(SHARED, Buffer.concat([PICTURE, Buffer.from('new')]));
      refresh();
      const { names, body, counts } = await startBackup(bob);
      assert.equal(names.some(name => name.includes('film-9/')), goes);
      saysNotChecked(body, counts, record === 'name');
    });
  }

  it('a kept film and a shot on record under another name', async () => {
    // Two accounts have the same picture.
    await keptFilm(people.bob!);
    mark('alice', 'withheld', m.seal.sha256Hex(PICTURE), 'another.png');
    assert.ok(!(await startBackup(people.bob!)).names.some(name => name.includes('film-9/')));
  });

  it('a kept film with nothing held is shared and backed up', async () => {
    await keptFilm(people.bob!);
    mark('alice', 'withheld', undefined, 'another.png');
    const share = await m.filmReview.POST(
      req('/api/film/review', people.bob!.headers, { entryId: 'film-9', title: 'x' })
    );
    assert.equal(share.status, 200);
    assert.ok((await startBackup(people.bob!)).names.some(name => name.includes('film-9/')));
    // A hold on other content of that name.
    markOlder('alice');
    assert.ok((await startBackup(people.bob!)).names.some(name => name.includes('film-9/')));
  });
});

/** A picture the app keeps; `entry`: with the row of an import. */
function keep(
  who: Who,
  entryId: string,
  options: { buffer?: Buffer; contentType?: string; filename?: string; entry?: boolean } = {}
) {
  const { buffer = PICTURE, contentType = 'image/png', filename = 'original-0.png' } = options;
  m.media.persistGalleryOriginalFile({
    userId: who.userId,
    entryId,
    buffer,
    contentType,
    filename,
  });
  if (options.entry) {
    row(who, entryId, { promptId: `upload-${entryId}`, images: [output(filename)] });
    // Saved before the owner record began: its job and its file are known from then.
    m.owners.recordComfyJobOwner(`upload-${entryId}`, who.userId, { origin: 'before' });
    m.owners.recordComfyFileOwner(output(filename), who.userId, 'before');
    // The server confirmed the entry then: its row speaks for the file.
    m.verdicts.markEntryConfirmed(who.userId, entryId, m.seal.sha256Hex(buffer));
  }
}
const leaving = (who: Who, entryId: string) => {
  refresh();
  return m.kept.keptCopyLeaving({
    owner: who.userId,
    entryId,
    index: m.heldServer.adultHeldIndexFor(who.userId),
    comfyUrl: COMFY,
  });
};
const upload = (who: Who, bytes: Buffer = PICTURE) =>
  m.cloud.cloudUploadBytesLeaving({ userId: who.userId, bytes, mime: 'image/png' });
const sha = () => m.seal.sha256Hex(PICTURE);
const OTHER = 'held-elsewhere.png';

describe('what is laid over a film, at its download', { skip: !ffmpeg && 'no ffmpeg' }, () => {
  afterEach(async () => {
    await filmJobsDone();
  });
  /** Makes this film both ways it can be made; each one's download, and what is said of it. */
  const MAKES: Record<
    string,
    (who: Who, request: object) => Promise<{ get: () => Promise<Response>; said: string }>
  > = {
    'in the page': async (who, request) => {
      const made = await m.assemble.POST(req('/api/film/assemble', who.headers, request));
      assert.ok(made.ok, await made.clone().text());
      const id = String(((await bodyOf(made)).job as { id: string }).id);
      await filmJobsDone();
      const ask = (more = '') =>
        m.assemble.GET(req(`/api/film/assemble?jobId=${id}${more}`, who.headers));
      const job = (await bodyOf(await ask())).job as { leftOutNote?: string };
      return { get: () => ask('&download=1'), said: job.leftOutNote ?? '' };
    },
    'in the render queue': async (who, request) => {
      const made = await m.renders.POST(
        req('/api/cut/renders', who.headers, { request, filename: 'x' })
      );
      assert.equal(made.status, 202, await made.clone().text());
      const id = String(((await bodyOf(made)).render as { id: string }).id);
      let entry: { id: string; status: string; progress: string } | undefined;
      for (let tries = 0; tries < 1500 && entry?.status !== 'done'; tries += 1) {
        const list = (await bodyOf(await m.renders.GET(req('/api/cut/renders', who.headers))))
          .renders as Array<{ id: string; status: string; progress: string }>;
        entry = list.find(item => item.id === id);
        assert.notEqual(entry?.status, 'error');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return {
        get: () => m.renders.GET(req(`/api/cut/renders?id=${id}&download=film`, who.headers)),
        said: entry?.progress ?? '',
      };
    },
  };
  for (const who of ['bob', 'off'] as const)
    for (const [how, make] of Object.entries(MAKES)) {
      const begin = () => {
        if (who === 'bob') signIn();
        const by: Who = who === 'bob' ? people.bob! : { headers: {}, userId: '' };
        comfyFiles['shown.png'] = PICTURE;
        m.owners.recordComfyFileOwner(output('shown.png'), by.userId, 'output');
        passedCheck('shown.png', PICTURE);
        return by;
      };
      it(`a film made ${how} without a gone overlay and logo goes, and says so (${who})`, async () => {
        const by = begin();
        for (const name of ['pip-gone.png', 'logo-gone.png']) {
          m.owners.recordComfyFileOwner(output(name), by.userId, 'before');
        }
        const request = {
          ...film('shown.png'),
          shots: [{ ...shot(viewOf('shown.png')), pipUrl: viewOf('pip-gone.png') }],
          logo: { url: viewOf('logo-gone.png') },
        };
        const { get, said } = await make(by, request);
        assert.equal(said, 'left out an overlay and the logo (couldn’t be read)');
        const got = await get();
        assert.equal(got.status, 200);
        assert.equal(got.headers.get('content-type'), 'video/mp4');
      });
      it(`a film made ${how} with a picked logo goes (${who})`, async () => {
        const by = begin();
        const sharp = (await import('sharp')).default;
        const noise = await sharp(randomBytes(64 * 64 * 3), {
          raw: { width: 64, height: 64, channels: 3 },
        })
          .png()
          .toBuffer();
        const url = `data:image/png;base64,${noise.toString('base64')}`;
        const request = { ...film('shown.png'), logo: { url } };
        await checkPasses();
        const { get, said } = await make(by, request);
        assert.doesNotMatch(said, /left out/);
        // Nothing not read by now could be: only the logo's own answer lets it go.
        await checkAnswers({ flag: 'unknown' });
        const got = await get();
        assert.equal(got.status, 200);
        assert.equal(got.headers.get('content-type'), 'video/mp4');
      });
    }
});

describe('kept pictures with several accounts', () => {
  beforeEach(() => signIn());

  // Another account's record, by its file's name or its content.
  for (const [said, record, now, goes] of [
    ['other content, by its content', 'other', 'gone', true],
    ['this content, and no file', 'same', 'gone', false],
    ['its name, and no file', 'name', 'gone', false],
    ['its name, and the file', 'name', 'there', false],
    ['its name, and another file', 'name', 'used again', false],
  ] as const) {
    it(`Pictures backup, a kept picture and another account’s record: ${said}`, async () => {
      const bob = people.bob!;
      keep(bob, 'kept-1', { entry: true });
      await startBackup(bob);
      await checkPasses();
      assert.ok((await startBackup(bob)).names.some(name => name.includes('kept-1/')));
      const sha256 = { other: OLDER(), same: sha(), name: undefined }[record];
      mark('alice', 'withheld', sha256, 'original-0.png');
      if (now === 'there') sharedFile('original-0.png');
      if (now === 'used again') {
        sharedFile('original-0.png', Buffer.concat([PICTURE, Buffer.from('new')]));
        refresh();
      }
      const { names, body, counts } = await startBackup(bob);
      assert.equal(names.some(name => name.includes('kept-1/')), goes);
      saysNotChecked(body, counts, record === 'name');
    });
  }

  describe('a ZIP of kept pictures whose names are on two records', () => {
    const NAMES = { 'kept-1': 'one.png', 'kept-2': 'two.png' } as const;
    type Id = keyof typeof NAMES;
    const ids = Object.keys(NAMES) as Id[];
    /** Both kept and passed; the record is of other content, so only ComfyUI's file tells. */
    async function kept(onRecord: readonly Id[]) {
      const bob = people.bob!;
      for (const id of ids) {
        keep(bob, id, { entry: true, filename: NAMES[id] });
        sharedFile(NAMES[id]);
      }
      await startBackup(bob);
      await checkPasses();
      for (const id of onRecord) {
        m.held.recordAdultHeldFile(
          'alice',
          `take-of-${id}`,
          { file: output(NAMES[id]), sha256: OLDER() },
          'withheld'
        );
        const [fileKey] = m.held.readAdultHeldRegister('alice').entries[`take-of-${id}`]!.k;
        m.held.linkAdultFileReads('alice', `take-of-${id}`, [
          { fileKey: fileKey!, sha256: OLDER() },
        ]);
      }
      refresh();
      return bob;
    }
    const zip = (who: Who) =>
      zipOf(who, ...ids.map(id => ({ id, promptId: `upload-${id}`, images: [output(NAMES[id])] })));
    const download = async (who: Who, id: string) => {
      refresh();
      const response = await m.archiveDownload.GET(
        req(`/api/gallery/archive/${id}/download`, who.headers),
        { params: Promise.resolve({ jobId: id }) }
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      return { status: response.status, has: ids.map(each => bytes.includes(NAMES[each])) };
    };
    const zipFiles = (id: string) =>
      fs.existsSync(path.join(process.env.PROMPT_DATA_DIR!, 'gallery-archive-jobs', id, 'archive.zip'));

    it('ComfyUI’s file is there, and is another picture: both are in it', async () => {
      const bob = await kept(ids);
      const job = await zip(bob);
      assert.equal(job?.status, 'ready', job?.error);
      assert.equal(job?.leftOut === undefined, true);
      assert.deepEqual(await download(bob, job!.id), { status: 200, has: [true, true] });
    });

    it('one file is gone: that take is left out, said and not purged, and the ZIP downloads', async () => {
      const bob = await kept(['kept-1']);
      delete comfyFiles['one.png'];
      const job = await zip(bob);
      assert.equal(job?.status, 'ready', job?.error);
      assert.deepEqual(job?.leftOut?.ids, ['kept-1']);
      assert.match(job!.leftOut!.message, /^1 take could not be checked, so it was left out\. /);
      assert.deepEqual(job?.purgeEntryIds, ['kept-2']);
      assert.equal(job?.imageCount, 1);
      assert.match(job!.message, /^Ready — 1 entries \(1 image\)/);
      assert.deepEqual(await download(bob, job!.id), { status: 200, has: [false, true] });
    });

    it('every file is gone: no ZIP is made, and it says why', async () => {
      const bob = await kept(ids);
      for (const id of ids) delete comfyFiles[NAMES[id]];
      const job = await zip(bob);
      assert.equal(job?.status, 'error');
      assert.match(job!.error!, /^2 takes could not be checked, so they were left out\. /);
      assert.match(job!.error!, /Nothing was archived or deleted\.$/);
      assert.deepEqual(job?.purgeEntryIds, []);
      assert.equal(zipFiles(job!.id), false);
    });

    it('a file goes after the ZIP is made: it isn’t downloaded until the file is back', async () => {
      const bob = await kept(ids);
      const job = await zip(bob);
      assert.equal(job?.status, 'ready', job?.error);
      const bytes = comfyFiles['two.png']!;
      delete comfyFiles['two.png'];
      assert.equal((await download(bob, job!.id)).status, 503);
      comfyFiles['two.png'] = bytes;
      assert.equal((await download(bob, job!.id)).status, 200);
    });
  });

  it('Pictures backup, a ComfyUI file that can’t be read', async () => {
    const bob = people.bob!;
    sharedFile();
    mark('alice', 'withheld');
    delete comfyFiles[SHARED];
    const { body, counts } = await startBackup(bob, [output(SHARED)]);
    assert.equal(counts.couldNotCheckLeftOut, 1);
    assert.match(
      String(body.message),
      /^1 could not be checked, so it was left out\. Try again later\./
    );
  });

  for (const entry of [false, true]) {
    const kind = entry ? 'with an entry' : 'with no entry';
    const ways: { name: string; goes: (who: Who) => Promise<boolean> }[] = [
      {
        name: 'Pictures backup',
        goes: async who => (await startBackup(who)).names.some(name => name.includes('kept-1/')),
      },
      {
        name: 'a new ZIP',
        goes: async who => {
          const job = await zipOf(who, {
            id: 'kept-1',
            ...(entry ? { promptId: 'upload-kept-1' } : {}),
            images: [{ ...output('') }],
          });
          return job?.status === 'ready' && !job.leftOut?.ids.length;
        },
      },
    ];
    for (const { name, goes } of ways) {
      for (const state of ['pending', 'withheld'] as const) {
        it(`${name}, a kept picture ${kind}: held (${state}) by its content, it stays`, async () => {
          const bob = people.bob!;
          keep(bob, 'kept-1', { entry });
          await goes(bob);
          await checkPasses();
          assert.equal(await goes(bob), true);
          mark('alice', state, sha(), OTHER);
          assert.equal(await goes(bob), false);
          assert.equal(await leaving(bob, 'kept-1'), state === 'pending' ? 'waiting' : 'adult');
          mark('alice', null);
          assert.equal(await goes(bob), true);
        });
      }
      it(`${name}, a kept picture ${kind}: a hold on other content of its name, it goes`, async () => {
        const bob = people.bob!;
        keep(bob, 'kept-1', { entry });
        await goes(bob);
        await checkPasses();
        mark('alice', 'withheld', m.seal.sha256Hex(Buffer.from('an older one')), 'original-0.png');
        assert.equal(await goes(bob), true);
      });
    }
  }

  it('cloud upload: held by its content, it stays; other content goes', async () => {
    const bob = people.bob!;
    answer = { flag: 'clean' };
    assert.equal(await upload(bob), 'go');
    mark('alice', 'withheld', sha(), OTHER);
    assert.equal(await upload(bob), 'adult');
    mark('alice', null, sha(), OTHER);
    mark('alice', 'pending', sha(), OTHER);
    assert.equal(await upload(bob), 'waiting');
    assert.equal(await upload(bob, Buffer.concat([PICTURE, Buffer.from('other')])), 'go');
    breakList('alice');
    assert.notEqual(await upload(bob), 'go');
  });

  it('a kept picture, while a list can’t be read: it stays', async () => {
    const bob = people.bob!;
    keep(bob, 'kept-1');
    await leaving(bob, 'kept-1');
    await checkPasses();
    assert.equal(await leaving(bob, 'kept-1'), 'go');
    mark('alice', 'pending', sha(), OTHER);
    breakList('alice');
    assert.notEqual(await leaving(bob, 'kept-1'), 'go');
  });

  it('the other lists have nothing to ask when no other list has a content hash', () => {
    mark('bob', 'withheld', sha(), OTHER);
    mark('alice', 'withheld', undefined, OTHER);
    assert.equal(m.held.adultHeldContentElsewhere('bob'), null);
    mark('alice', 'withheld', sha(), OTHER);
    assert.equal(m.held.adultHeldContentElsewhere('bob')?.(sha()), 'withheld');
    assert.equal(m.held.adultHeldContentElsewhere('alice')?.(sha()), 'withheld');
  });

  it('more kept pictures than the queue takes: the rest are queued by the next ask', async () => {
    const bob = people.bob!;
    const ids = Array.from({ length: 230 }, (_, at) => `many-${at}`);
    for (const [at, id] of ids.entries()) {
      keep(bob, id, { buffer: Buffer.concat([PICTURE, Buffer.from(String(at))]) });
    }
    const ask = async () => {
      const said = await Promise.all(ids.map(id => leaving(bob, id)));
      return said.filter(each => each === 'waiting').length;
    };
    assert.equal(await ask(), 230);
    await checkPasses();
    const left = await ask();
    assert.ok(left > 0 && left < 50, String(left));
    await checkPasses();
    assert.equal(await ask(), 0);
  });

  const svg = '<?xml version="1.0"?>\n<!-- a drawing -->\n<svg xmlns="http://www.w3.org/2000/svg"/>';
  const FILES: [string, () => Buffer][] = [
    ['PNG', () => PICTURE],
    ['TIFF', () => Buffer.from('II*\0 some picture', 'latin1')],
    ['TIFF (big-endian)', () => Buffer.from('MM\0* some picture', 'latin1')],
    ['AVI', () => Buffer.from('RIFF\x10\0\0\0AVI LIST', 'latin1')],
    ['SVG', () => Buffer.from(`\ufeff${svg}`)],
  ];
  for (const entry of [false, true]) {
    for (const [label, filename] of [
      ['audio/mpeg', 'line.mp3'],
      ['model/gltf-binary', 'thing.glb'],
      ['application/octet-stream', 'thing.glb'],
    ] as const) {
      it(`kept as ${label}, ${entry ? 'with' : 'no'} entry: a picture is checked, the real thing goes`, async () => {
        const bob = people.bob!;
        for (const [at, [name, bytes]] of FILES.entries()) {
          keep(bob, `is-${at}`, { buffer: bytes(), contentType: label, filename, entry });
          assert.equal(await leaving(bob, `is-${at}`), 'waiting', name);
        }
        for (const [at, real] of ['ID3 a line', 'glTF\x02\0\0\0', 'RIFF\x10\0\0\0WAVEfmt '].entries()) {
          keep(bob, `real-${at}`, {
            buffer: Buffer.from(real, 'latin1'),
            contentType: label,
            filename,
            entry,
          });
          assert.equal(await leaving(bob, `real-${at}`), 'go', real);
        }
      });
    }
  }

  it('kept pictures withheld: one notice a day for their account, naming none', async () => {
    const bob = people.bob!;
    gateSays = 'fails';
    for (const id of ['first', 'second']) {
      keep(bob, id, { buffer: Buffer.concat([PICTURE, Buffer.from(id)]) });
      assert.equal(await leaving(bob, id), 'waiting');
      // Asked about again while it waits.
      await leaving(bob, id);
    }
    await checkAnswers({ flag: 'adult' });
    assert.equal(await leaving(bob, 'first'), 'adult');
    const said = (owner: string) =>
      m.notices.readServerNotices({ owner, sinceAt: 0 }).notices.map(({ title, body }) => ({
        title,
        body,
      }));
    assert.deepEqual(said('bob'), [
      {
        title: 'Kept pictures were withheld',
        body: "The picture check didn't pass them, so they aren't shown or sent out. The files are still on the server. A Pictures backup says how many.",
      },
    ]);
    assert.deepEqual(said('alice'), []);
  });

  it('a kept picture that passes: no notice', async () => {
    const bob = people.bob!;
    keep(bob, 'first');
    await leaving(bob, 'first');
    await checkPasses();
    assert.deepEqual(m.notices.readServerNotices({ owner: 'bob', sinceAt: 0 }).notices, []);
  });

  it('what is said when a file can’t be read', () => {
    assert.equal(
      m.check.adultUnreadShotMessage(),
      "This film can't leave the app just now: a shot in it couldn't be checked. Try again in a minute. If this keeps happening, the shot's file may be gone from ComfyUI."
    );
    assert.equal(
      m.check.adultUnreadShotMessage('ZIP', 'picture'),
      "This ZIP can't leave the app just now: a picture in it couldn't be checked. Try again in a minute. If this keeps happening, the picture's file may be gone from ComfyUI."
    );
  });
});

describe('a kept take whose content is on a list its own account asks', () => {
  /** With sign-in on, an account that isn't the administrator. Off: no account, the shared list. */
  function person(mode: 'sign-in on' | 'sign-in off'): Who {
    if (mode === 'sign-in on') {
      signIn();
      return people.bob!;
    }
    assert.equal(m.auth.isAuthEnabled(), false);
    assert.equal(m.held.adultOwnerScope(null), 'global');
    return { userId: '', headers: {} };
  }
  /** A take as saved: its row names the ComfyUI file, and the app keeps a copy of it. */
  function take(who: Who, origin: 'before' | 'no owner record') {
    const file = output('take-1_00001_.png');
    comfyFiles[file.filename] = PICTURE;
    keep(who, 'take-1', { filename: file.filename });
    row(who, 'take-1', { images: [file] });
    if (origin === 'before') {
      // Its row and its job were in the saved data too, and the server confirmed it.
      m.verdicts.markEntryConfirmed(who.userId, 'take-1', m.seal.sha256Hex(PICTURE));
      passedCheck(file.filename, PICTURE);
      m.owners.recordComfyJobOwner('job-take-1', who.userId, { origin: 'before' });
      m.owners.recordComfyFileOwner(file, who.userId, 'before');
      assert.deepEqual(
        m.owners.comfyFileOwners(file).map(each => each.origin),
        ['before']
      );
      return;
    }
    // Saving the row traced it: taken off again. Its picture check passed when it was opened.
    m.owners.ensureComfyOwnerBackfill();
    m.db
      .getStudioDb()
      .prepare('DELETE FROM comfy_owned_files WHERE file_key = ?')
      .run(m.check.adultFileKey(file)!);
    assert.deepEqual(m.owners.comfyFileOwners(file), []);
    passedCheck(file.filename, PICTURE);
  }
  const WAYS: { name: string; goes: (who: Who) => Promise<boolean> }[] = [
    { name: 'asked for itself', goes: async who => (await leaving(who, 'take-1')) === 'go' },
    {
      name: 'Pictures backup',
      goes: async who => (await startBackup(who)).names.some(name => name.includes('take-1/')),
    },
    {
      name: 'a new ZIP',
      goes: async who => {
        const job = await zipOf(who, { id: 'take-1', images: [output('take-1_00001_.png')] });
        return job?.status === 'ready' && !job.leftOut?.ids.length;
      },
    },
  ];
  for (const [mode, list, whose] of [
    ['sign-in on', 'bob', 'their own list'],
    ['sign-in on', '', 'the shared list'],
    ['sign-in off', '', 'the shared list'],
  ] as const) {
    for (const origin of ['before', 'no owner record'] as const) {
      for (const { name, goes } of WAYS) {
        for (const state of ['pending', 'withheld'] as const) {
          it(`${name}, ${mode}, ${origin}: held (${state}) on ${whose}, it stays`, async () => {
            const who = person(mode);
            take(who, origin);
            // Held under another take and another file name.
            mark(list, state, sha(), OTHER);
            assert.equal(await goes(who), false);
            mark(list, null, sha(), OTHER);
            assert.equal(await goes(who), true);
          });
        }
        it(`${name}, ${mode}, ${origin}: other content held on ${whose}, it goes`, async () => {
          const who = person(mode);
          take(who, origin);
          mark(list, 'withheld', m.seal.sha256Hex(Buffer.from('an older one')), OTHER);
          assert.equal(await goes(who), true);
        });
      }
    }
  }

  it('a small copy held by its content: the take stays', async () => {
    const bob = person('sign-in on');
    take(bob, 'before');
    const small = Buffer.from('a small copy');
    m.media.persistGalleryThumbFile({ userId: bob.userId, entryId: 'take-1', buffer: small });
    assert.equal(await leaving(bob, 'take-1'), 'go');
    mark('bob', 'withheld', m.seal.sha256Hex(small), OTHER);
    assert.equal(await leaving(bob, 'take-1'), 'adult');
  });

  for (const mode of ['sign-in on', 'sign-in off'] as const) {
    it(`${mode}: with no content hash on any list, a kept file is read once, to compare it`, async () => {
      const who = person(mode);
      take(who, 'before');
      const reads = async () => {
        const real = fs.readFileSync;
        let count = 0;
        const spy = mock.method(fs, 'readFileSync', ((...args: Parameters<typeof real>) => {
          if (/gallery-media.*original$/.test(String(args[0]))) count += 1;
          return real(...args);
        }) as typeof real);
        try {
          assert.equal(await leaving(who, 'take-1'), 'go');
        } finally {
          spy.mock.restore();
        }
        return count;
      };
      // Held by name only: no list has a content. (Compared with what the server confirmed.)
      mark(who.userId, 'withheld', undefined, OTHER);
      assert.equal(await reads(), 1);
      mark(who.userId, 'withheld', m.seal.sha256Hex(Buffer.from('an older one')), OTHER);
      assert.equal(await reads(), 2);
    });
  }
});
