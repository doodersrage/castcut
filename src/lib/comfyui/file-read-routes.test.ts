/**
 * The access rule on every server path that reads a ComfyUI file by name, and on the job controls
 * (issue #138's routes): with sign-in on, a second account gets "not found" (404) or, for
 * queue-wide controls, 403; the owner and the administrator keep their own; server jobs read as
 * their recorded owner; sign-in off is unchanged. Each route is called as the server calls it.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { cleanStillsPass } from '../adult/clean-stills-harness';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  ownerCtx: typeof import('./file-owner-server');
  access: typeof import('./file-access-server');
  untraced: typeof import('../adult/untraced-file-check-server');
  shot: typeof import('../video/shot-fetch');
  pictureRef: typeof import('../adult/picture-ref-server');
  engine: typeof import('../engine/output-fetch');
  archive: typeof import('../gallery/archive-job');
  backup: typeof import('../storage/media-backup-server');
  playable: typeof import('../../app/api/cut/playable/route');
  frame: typeof import('../../app/api/clip/frame/route');
  archiveRoute: typeof import('../../app/api/gallery/archive/route');
  backupRoute: typeof import('../../app/api/storage/media-backup/route');
  cancel: typeof import('../../app/api/comfyui/cancel/route');
  status: typeof import('../../app/api/comfyui/status/route');
  queueDelete: typeof import('../../app/api/comfyui/queue/delete/route');
  interrupt: typeof import('../../app/api/comfyui/interrupt/route');
  extend: typeof import('../../app/api/clip/extend/route');
  upscale: typeof import('../../app/api/still/upscale/route');
  assemble: typeof import('../../app/api/film/assemble/route');
  pictureIo: typeof import('../media/picture-io-server');
  arrival: typeof import('../../app/api/media/arrival/route');
  roomCheck: typeof import('../../app/api/room-check/route');
  poseDetect: typeof import('../../app/api/pose-detect/route');
  lineFit: typeof import('../../app/api/film/line-fit/route');
  fixArea: typeof import('../../app/api/fix-area/route');
  referenceCheck: typeof import('../../app/api/reference-check/route');
  faceMatch: typeof import('../../app/api/face-match/route');
  faceFinish: typeof import('../../app/api/face-finish/route');
  duoStill: typeof import('../../app/api/duo-still-check/route');
  shotReframe: typeof import('../../app/api/shot-reframe/route');
  loraCheck: typeof import('../../app/api/comfyui/lora-check/route');
  detect: typeof import('../pose/detect-server');
  persist: typeof import('../../app/api/gallery/media/persist/route');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    ownerCtx: await import('./file-owner-server'),
    access: await import('./file-access-server'),
    untraced: await import('../adult/untraced-file-check-server'),
    shot: await import('../video/shot-fetch'),
    pictureRef: await import('../adult/picture-ref-server'),
    engine: await import('../engine/output-fetch'),
    archive: await import('../gallery/archive-job'),
    backup: await import('../storage/media-backup-server'),
    playable: await import('../../app/api/cut/playable/route'),
    frame: await import('../../app/api/clip/frame/route'),
    archiveRoute: await import('../../app/api/gallery/archive/route'),
    backupRoute: await import('../../app/api/storage/media-backup/route'),
    cancel: await import('../../app/api/comfyui/cancel/route'),
    status: await import('../../app/api/comfyui/status/route'),
    queueDelete: await import('../../app/api/comfyui/queue/delete/route'),
    interrupt: await import('../../app/api/comfyui/interrupt/route'),
    extend: await import('../../app/api/clip/extend/route'),
    upscale: await import('../../app/api/still/upscale/route'),
    assemble: await import('../../app/api/film/assemble/route'),
    pictureIo: await import('../media/picture-io-server'),
    arrival: await import('../../app/api/media/arrival/route'),
    roomCheck: await import('../../app/api/room-check/route'),
    poseDetect: await import('../../app/api/pose-detect/route'),
    lineFit: await import('../../app/api/film/line-fit/route'),
    fixArea: await import('../../app/api/fix-area/route'),
    referenceCheck: await import('../../app/api/reference-check/route'),
    faceMatch: await import('../../app/api/face-match/route'),
    faceFinish: await import('../../app/api/face-finish/route'),
    duoStill: await import('../../app/api/duo-still-check/route'),
    shotReframe: await import('../../app/api/shot-reframe/route'),
    loraCheck: await import('../../app/api/comfyui/lora-check/route'),
    detect: await import('../pose/detect-server'),
    persist: await import('../../app/api/gallery/media/persist/route'),
  };
});

const COMFY = 'http://127.0.0.1:8188';
const TOKEN = 'an-operator-token-long-enough-0123456789';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
  'PROMPT_NSFW_GENERATOR_ENABLED',
  'CASTCUT_NUDITY_CLASSIFIER',
  'PROMPT_SERVER_STORAGE',
  'CASTCUT_INPUT_STORE_DIR',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';

/** The stand-in ComfyUI: files by name; every call asked of it. */
let files: Record<string, Uint8Array> = {};
let asked: string[] = [];

/** A short real clip, when ffmpeg is here (the frame tests need one). */
let clipBytes: Uint8Array | null = null;
before(() => {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-read-clip-'));
    const out = path.join(dir, 'clip.mp4');
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=24', '-t', '2', '-pix_fmt', 'yuv420p', out],
      { stdio: 'ignore' }
    );
    clipBytes = new Uint8Array(fs.readFileSync(out));
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    clipBytes = null;
  }
});

function resetStores() {
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
}

const text = (value: string) => new TextEncoder().encode(value);

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-file-read-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.CASTCUT_INPUT_STORE_DIR = path.join(tempDir, 'input-store');
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  delete process.env.PROMPT_NSFW_GENERATOR_ENABLED;
  delete process.env.CASTCUT_NUDITY_CLASSIFIER;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  files = {};
  asked = [];
  // An untraced file's picture check reads it clean (file-owner.test.ts covers that check), and a
  // still a job made passes the question about it.
  m.untraced.setUntracedCheckDepsForTests(
    cleanStillsPass({
      classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
      ask: async () => ({ available: false, why: 'no vision model', reply: null }) as never,
      askClip: async () => null,
      log: () => {},
    })
  );
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url.pathname}${url.search}`);
    if (url.pathname === '/view' || url.pathname === '/v1/view') {
      const body = files[url.searchParams.get('filename') ?? ''];
      if (body === undefined) return new Response('nope', { status: 404 });
      const name = url.searchParams.get('filename') ?? '';
      return new Response(method === 'HEAD' ? null : new Uint8Array(body), {
        status: 200,
        headers: { 'content-type': name.endsWith('.mp4') ? 'video/mp4' : 'image/png' },
      });
    }
    if (url.pathname === '/upload/image') {
      const form = init?.body as FormData;
      const image = form.get('image') as File;
      files[image.name] = new Uint8Array(await image.arrayBuffer());
      return Response.json({ name: image.name, subfolder: '', type: 'input' });
    }
    if (url.pathname === '/system_stats') {
      return Response.json({ system: { comfyui_version: '0.3.60' } });
    }
    if (url.pathname.startsWith('/history')) return Response.json({});
    if (url.pathname === '/queue' && method === 'GET') {
      return Response.json({ queue_running: [], queue_pending: [] });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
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

after(() => {
  m.db.closeStudioDb();
});

const file = (name: string, type = 'output') => ({ filename: name, subfolder: '', type });
const viewPath = (name: string, type = 'output') =>
  `/api/comfyui/view?filename=${encodeURIComponent(name)}&subfolder=&type=${type}`;

/** Sign-in on with these accounts (the first is the admin); their session cookies. */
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

/** A job `owner` queued, and the file it made (its bytes on the stand-in). */
function made(owner: string, promptId: string, name: string, bytes: Uint8Array = text(name)) {
  m.owners.recordComfyJobOwner(promptId, owner, { comfyUrl: COMFY });
  m.owners.recordComfyJobOutputs(promptId, [file(name)]);
  files[name] = bytes;
}

const at = (route: string, init: RequestInit & { cookie?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set('cookie', init.cookie);
  return new Request(`http://castcut.test${route}`, { ...init, headers });
};
const post = (route: string, body: unknown, cookie?: string, extra: Record<string, string> = {}) =>
  at(route, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...extra },
    cookie,
  });

describe('GET /api/cut/playable', () => {
  const playable = (url: string, cookie?: string) =>
    m.playable.GET(at(`/api/cut/playable?url=${encodeURIComponent(url)}`, { cookie }));

  it('another account’s file is not found (404, nothing else said); the owner’s plays', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-alice', 'alice_00001_.png');
    const refused = await playable(viewPath('alice_00001_.png'), cookie.bob);
    assert.equal(refused.status, 404);
    assert.deepEqual(await refused.json(), { error: 'Not found.' });
    // ComfyUI's own address, named directly: the same answer.
    const direct = await playable(`${COMFY}/view?filename=alice_00001_.png&type=output`, cookie.bob);
    assert.equal(direct.status, 404);
    // Nothing of hers was fetched for him.
    assert.equal(asked.filter(call => call.includes('alice_00001_')).length, 0);
    const own = await playable(viewPath('alice_00001_.png'), cookie.alice);
    assert.equal(own.status, 200);
    assert.equal(Buffer.from(await own.arrayBuffer()).toString(), 'alice_00001_.png');
  });

  it('the administrator’s own file plays for them, not for another account', async () => {
    const cookie = signIn('admin', 'bob');
    made('admin', 'p-admin', 'admin_00001_.png');
    assert.equal((await playable(viewPath('admin_00001_.png'), cookie.admin)).status, 200);
    assert.equal((await playable(viewPath('admin_00001_.png'), cookie.bob)).status, 404);
  });

  it('a file the adult check withheld plays for nobody, its owner included', async () => {
    const cookie = signIn('admin', 'alice');
    made('alice', 'p-held', 'held_00001_.png');
    m.held.recordAdultHeldFile('alice', 'held-1', { file: file('held_00001_.png') }, 'withheld');
    assert.equal((await playable(viewPath('held_00001_.png'), cookie.alice)).status, 404);
  });

  it('by content under another name: a copy of a withheld picture is refused too', async () => {
    const cookie = signIn('admin', 'alice');
    const bytes = text('the same picture');
    made('alice', 'p-a', 'withheld_00001_.png', bytes);
    made('alice', 'p-b', 'copy_00001_.png', bytes);
    m.held.recordAdultHeldFile(
      'alice',
      'held-2',
      { file: file('withheld_00001_.png'), sha256: m.seal.sha256Hex(bytes) },
      'withheld'
    );
    assert.equal((await playable(viewPath('copy_00001_.png'), cookie.alice)).status, 404);
  });

  it('sign-in off: unchanged, any file plays', async () => {
    made('alice', 'p-off', 'off_00001_.png');
    files['untraced.png'] = text('untraced');
    assert.equal((await playable(viewPath('off_00001_.png'))).status, 200);
    assert.equal((await playable(viewPath('untraced.png'))).status, 200);
  });
});

describe('POST /api/clip/frame', () => {
  it('another account’s clip is not found (404), before anything is extracted', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-clip', 'clip_00001_.mp4', clipBytes ?? text('clip'));
    const response = await m.frame.POST(
      post('/api/clip/frame', { clipUrl: viewPath('clip_00001_.mp4') }, cookie.bob)
    );
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Not found.' });
    assert.equal(asked.filter(call => call.startsWith('POST /upload')).length, 0);
  });

  it('the frame of a held clip is held as the clip is, and withheld with it later', async t => {
    if (!clipBytes) return t.skip('ffmpeg is not on this machine');
    const cookie = signIn('admin', 'alice');
    made('alice', 'p-clip', 'clip_00001_.mp4', clipBytes);
    // Held for its adult check: its owner may still work from it.
    m.held.recordAdultHeldFile(
      'alice',
      'clip-held',
      { file: file('clip_00001_.mp4'), sha256: m.seal.sha256Hex(clipBytes) },
      'pending'
    );
    const response = await m.ownerCtx.runAsComfyOwner('alice', () =>
      m.frame.POST(post('/api/clip/frame', { clipUrl: viewPath('clip_00001_.mp4') }, cookie.alice))
    );
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    const { url } = (await response.json()) as { url: string };
    const frameName = new URL(url, 'http://x').searchParams.get('filename') ?? '';
    const frameFile = file(frameName, 'input');
    m.held.resetAdultHeldRegisterCache();
    assert.equal(m.held.adultHeldIndexForUser('alice').state({ url }), 'pending');
    // Another account never has it; the owner, while it is pending.
    assert.equal(m.seal.adultFileVerdict('bob', { file: frameFile }).verdict, 'refuse');
    assert.equal(m.seal.adultFileVerdict('alice', { file: frameFile }).verdict, 'serve');
    // The clip is withheld later: so is its frame, for everyone.
    m.held.recordAdultHeldFile(
      'alice',
      'clip-held',
      { file: file('clip_00001_.mp4'), sha256: m.seal.sha256Hex(clipBytes) },
      'withheld'
    );
    m.held.resetAdultHeldRegisterCache();
    assert.equal(m.seal.adultFileVerdict('alice', { file: frameFile }).verdict, 'refuse');
  });
});

describe('the Gallery ZIP and the Pictures backup', () => {
  async function zipImages(cookie: string, ownerId: string, name: string) {
    const response = await m.archiveRoute.POST(
      post(
        '/api/gallery/archive',
        {
          entries: [
            {
              id: 'e1',
              promptId: 'p-z',
              comfyUrl: COMFY,
              status: 'completed',
              images: [file(name)],
            },
          ],
        },
        cookie
      )
    );
    assert.equal(response.status, 200, await response.clone().text());
    const { jobId } = (await response.json()) as { jobId: string };
    for (let i = 0; i < 200; i += 1) {
      const job = m.archive.readGalleryArchiveJob(jobId);
      if (job && (job.status === 'ready' || job.status === 'error')) {
        assert.equal(job.ownerId, ownerId);
        return job.imageCount;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('the ZIP never finished');
  }

  it('ZIP: another account’s file is left out; the owner’s goes in', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-z', 'zip_00001_.png');
    assert.equal(await zipImages(cookie.bob!, 'bob', 'zip_00001_.png'), 0);
    // P3 item 5: a job's output gets the server's picture check before it first leaves: the
    // first ZIP starts it, the next one carries it.
    await zipImages(cookie.alice!, 'alice', 'zip_00001_.png');
    await m.untraced.untracedChecksIdle();
    m.held.resetAdultHeldRegisterCache();
    assert.equal(await zipImages(cookie.alice!, 'alice', 'zip_00001_.png'), 1);
    assert.equal(await zipImages(cookie.admin!, 'admin', 'zip_00001_.png'), 0);
  });

  it('ZIP: the owner’s own file withheld by its content is left out', async () => {
    const cookie = signIn('admin', 'alice');
    const bytes = text('withheld zip');
    made('alice', 'p-w', 'w_00001_.png', bytes);
    made('alice', 'p-z', 'zipcopy_00001_.png', bytes);
    m.held.recordAdultHeldFile(
      'alice',
      'held-3',
      { file: file('w_00001_.png'), sha256: m.seal.sha256Hex(bytes) },
      'withheld'
    );
    assert.equal(await zipImages(cookie.alice!, 'alice', 'zipcopy_00001_.png'), 0);
  });

  async function backupTar(cookie: string | undefined, names: string[]) {
    const started = await m.backupRoute.POST(
      post('/api/storage/media-backup', { comfyFiles: names.map(name => file(name)) }, cookie)
    );
    assert.equal(started.status, 200, await started.clone().text());
    const { url } = (await started.json()) as { url: string };
    const response = await m.backupRoute.GET(at(url, { cookie }));
    assert.equal(response.status, 200);
    return Buffer.from(await response.arrayBuffer()).toString('latin1');
  }

  it('backup: another account’s file is left out; the owner’s and the admin’s own go in', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-b1', 'backup_alice_.png');
    made('admin', 'p-b2', 'backup_admin_.png');
    const bobs = await backupTar(cookie.bob, ['backup_alice_.png', 'backup_admin_.png']);
    assert.doesNotMatch(bobs, /comfy\/output\/backup_alice_/);
    assert.doesNotMatch(bobs, /comfy\/output\/backup_admin_/);
    const alices = await backupTar(cookie.alice, ['backup_alice_.png']);
    assert.match(alices, /comfy\/output\/backup_alice_\.png/);
    const admins = await backupTar(cookie.admin, ['backup_admin_.png', 'backup_alice_.png']);
    assert.match(admins, /comfy\/output\/backup_admin_\.png/);
    assert.doesNotMatch(admins, /comfy\/output\/backup_alice_/);
  });

  it('backup: a withheld file of the owner’s is left out, and counted as held', async () => {
    const cookie = signIn('admin', 'alice');
    const bytes = text('withheld backup');
    made('alice', 'p-w', 'w2_00001_.png', bytes);
    made('alice', 'p-c', 'c2_00001_.png', bytes);
    m.held.recordAdultHeldFile(
      'alice',
      'held-4',
      { file: file('w2_00001_.png'), sha256: m.seal.sha256Hex(bytes) },
      'withheld'
    );
    const tar = await backupTar(cookie.alice, ['c2_00001_.png']);
    assert.doesNotMatch(tar, /comfy\/output\/c2_00001_/);
    assert.match(tar, /"adultHeldLeftOut": 1/);
  });

  it('sign-in off: a file no one could be traced to waits for its picture check, then goes', async () => {
    files['plain.png'] = text('plain');
    let answer = () => {};
    const asked = new Promise<void>(resolve => (answer = resolve));
    m.untraced.setUntracedCheckDepsForTests({
      classify: () => asked.then(() => ({ flag: 'clean', score: 0.01 })),
      ask: async () => ({ available: false, why: 'no vision model', reply: null }),
      askClip: async () => null,
      log: () => {},
    });
    // Read for the backup, its check starts: left out until it lets it go, and counted.
    const first = await backupTar(undefined, ['plain.png']);
    assert.doesNotMatch(first, /comfy\/output\/plain\.png/);
    assert.match(first, /"untracedWaitingLeftOut": 1/);
    answer();
    await m.untraced.untracedChecksIdle();
    m.held.resetAdultHeldRegisterCache();
    const tar = await backupTar(undefined, ['plain.png']);
    assert.match(tar, /comfy\/output\/plain\.png/);
  });
});

describe('the Pictures backup restore', () => {
  /** A backup holding these ComfyUI input files, as an export would write it. */
  async function backupOf(
    content: Record<string, string>,
    type: 'input' | 'output' = 'input'
  ): Promise<Buffer> {
    // Files no one could be traced to wait for their picture check before a backup carries them:
    // the export runs once to start those checks, then again once they let the files go.
    await exportOnce(content, type);
    await m.untraced.untracedChecksIdle();
    m.held.resetAdultHeldRegisterCache();
    return exportOnce(content, type);
  }

  async function exportOnce(
    content: Record<string, string>,
    type: 'input' | 'output'
  ): Promise<Buffer> {
    const source = Object.fromEntries(
      Object.entries(content).map(([name, body]) => [name, text(body)])
    );
    const parts: Uint8Array[] = [];
    for await (const part of m.backup.mediaBackupTar({
      owner: 'exporter',
      reader: { kind: 'operator' },
      comfyUrl: 'http://old:8188',
      comfyFiles: Object.keys(content).map(name => ({ filename: name, subfolder: '', type })),
      fetchImpl: async (url: string) => {
        const name = new URL(url).searchParams.get('filename') ?? '';
        return source[name]
          ? new Response(new Uint8Array(source[name]!), { status: 200 })
          : new Response('missing', { status: 404 });
      },
    })) {
      parts.push(part);
    }
    return Buffer.concat(parts);
  }

  async function restoreAs(owner: string, tar: Buffer) {
    const id = m.backup.startMediaRestoreUpload();
    m.backup.appendMediaRestoreChunk(id, 0, tar);
    return m.backup.runMediaRestore({ uploadId: id, owner, comfyUrl: COMFY });
  }

  it('never writes over a file of that name another account owns; counts it', async () => {
    signIn('admin', 'alice', 'bob');
    // Alice's plate: recorded as hers, gone from ComfyUI for now (a new install, a cleaned folder).
    m.owners.recordComfyFileOwner(file('plate.png', 'input'), 'alice', 'upload');
    const tar = await backupOf({ 'plate.png': 'BOB', 'fresh.png': 'FRESH' });
    const job = await restoreAs('bob', tar);
    assert.equal(job.state, 'done', job.message);
    assert.equal(job.notOwned, 1);
    assert.equal(job.comfyUploaded, 1);
    assert.equal(files['plate.png'], undefined);
    assert.equal(Buffer.from(files['fresh.png']!).toString(), 'FRESH');
    // Hers stays hers alone; the new name is his.
    assert.deepEqual(m.owners.comfyFileOwners(file('plate.png', 'input')).map(r => r.owner), [
      'alice',
    ]);
    assert.deepEqual(m.owners.comfyFileOwners(file('fresh.png', 'input')).map(r => r.owner), [
      'bob',
    ]);
    // Her own backup puts hers back.
    const own = await restoreAs('alice', await backupOf({ 'plate.png': 'ALICE' }));
    assert.equal(own.notOwned ?? 0, 0);
    assert.equal(Buffer.from(files['plate.png']!).toString(), 'ALICE');
  });

  /** Making the backup reads the file here too, which puts it down as untraced: undone. */
  const backupFromElsewhere = async (name: string, type: 'input' | 'output') => {
    const tar = await backupOf({ [name]: 'RESTORED' }, type);
    const db = m.db.getStudioDb();
    db.exec('DELETE FROM comfy_owned_files');
    db.exec('DELETE FROM comfy_file_checks');
    m.access.resetComfyFileAccessMemo();
    assert.deepEqual(m.owners.comfyFileOwners(file(name, type)), []);
    return tar;
  };
  const kept = async (name: string, type: 'input' | 'output') => {
    const { readComfyInputCopy } = await import('./input-store-server');
    const copy = readComfyInputCopy({ filename: name, subfolder: '', type });
    return copy ? Buffer.from(copy).toString() : null;
  };
  const seen = async (name: string, cookie: string | undefined) => {
    const { GET } = await import('../../app/api/comfyui/view/route');
    const answer = await GET(at(`/api/comfyui/view?filename=${name}&type=output`, { cookie }));
    return { status: answer.status, body: Buffer.from(await answer.arrayBuffer()).toString() };
  };

  for (const type of ['input', 'output'] as const) {
    for (const writer of ['bob', 'admin'] as const) {
      it(`a file ComfyUI has and no one is on record for (${type}, restored by ${writer}): left alone, counted, no copy kept`, async () => {
        signIn('admin', 'alice', 'bob');
        const tar = await backupFromElsewhere('here.png', type);
        files['here.png'] = text('HERE');
        const job = await restoreAs(writer, tar);
        assert.equal(job.state, 'done', job.message);
        assert.equal(await kept('here.png', type), null);
        assert.equal(job.notOwned, 1);
        assert.equal(job.skipped, 0);
        assert.equal(Buffer.from(files['here.png']!).toString(), 'HERE');
        assert.deepEqual(m.owners.comfyFileOwners(file('here.png', type)), []);
      });
    }

    it(`the app's own copy, no one on record, gone from ComfyUI (${type}): left alone`, async () => {
      signIn('admin', 'bob');
      const tar = await backupFromElsewhere('copy.png', type);
      const { keepComfyInputCopy } = await import('./input-store-server');
      keepComfyInputCopy({ filename: 'copy.png', subfolder: '', type }, text('COPY'));
      const job = await restoreAs('bob', tar);
      assert.equal(await kept('copy.png', type), 'COPY');
      assert.equal(job.notOwned, 1);
    });
  }

  it('restored before the file is on record as its owner’s: left alone', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const tar = await backupFromElsewhere('late.png', 'output');
    files['late.png'] = text('HERS');
    await restoreAs('bob', tar);
    made('alice', 'p-late', 'late.png', text('HERS'));
    delete files['late.png'];
    const answer = await seen('late.png', cookie.alice);
    assert.equal(answer.body.includes('RESTORED'), false);
    assert.notEqual(answer.status, 200);
  });

  it('no one on record, and the administrator opens it later: left alone', async () => {
    const cookie = signIn('admin', 'bob');
    const tar = await backupFromElsewhere('lost.png', 'output');
    files['lost.png'] = text('HERE');
    await restoreAs('bob', tar);
    delete files['lost.png'];
    await seen('lost.png', cookie.admin);
    await m.untraced.untracedChecksIdle();
    const answer = await seen('lost.png', cookie.admin);
    assert.equal(answer.body.includes('RESTORED'), false);
  });

  it('nothing under that name anywhere: put back, and the restorer’s', async () => {
    signIn('admin', 'bob');
    for (const writer of ['bob', 'admin']) {
      const name = `gone_${writer}.png`;
      const job = await restoreAs(writer, await backupFromElsewhere(name, 'input'));
      assert.equal(job.notOwned ?? 0, 0);
      assert.equal(job.comfyUploaded, 1);
      assert.equal(await kept(name, 'input'), 'RESTORED');
      assert.deepEqual(m.owners.comfyFileOwners(file(name, 'input')).map(r => r.owner), [writer]);
    }
  });

  for (const [who, owners] of [
    ['shared', ['']],
    ['on record for two accounts', ['alice', 'bob']],
    ['on record for the restorer and shared', ['bob', '']],
  ] as const) {
    it(`${who}: here already, so left alone and counted; the app's own copy stays`, async () => {
      signIn('admin', 'alice', 'bob');
      const { keepComfyInputCopy } = await import('./input-store-server');
      const tar = await backupFromElsewhere('ours.png', 'input');
      const record = () => {
        for (const owner of owners) {
          m.owners.recordComfyFileOwner(file('ours.png', 'input'), owner, 'upload');
        }
      };
      record();
      files['ours.png'] = text('HERE');
      let job = await restoreAs('bob', tar);
      assert.equal(await kept('ours.png', 'input'), null);
      assert.equal(job.notOwned, 1);
      // Gone from ComfyUI, with the app's own copy still here.
      delete files['ours.png'];
      keepComfyInputCopy({ filename: 'ours.png', subfolder: '', type: 'input' }, text('COPY'));
      job = await restoreAs('bob', tar);
      assert.equal(await kept('ours.png', 'input'), 'COPY');
      assert.equal(files['ours.png'], undefined);
      assert.equal(job.notOwned, 1);
    });

    it(`${who}: nothing under that name anywhere, so put back`, async () => {
      signIn('admin', 'alice', 'bob');
      const tar = await backupFromElsewhere('ours.png', 'input');
      for (const owner of owners) {
        m.owners.recordComfyFileOwner(file('ours.png', 'input'), owner, 'upload');
      }
      const job = await restoreAs('bob', tar);
      assert.equal(job.notOwned ?? 0, 0);
      assert.equal(job.comfyUploaded, 1);
      assert.equal(await kept('ours.png', 'input'), 'RESTORED');
    });
  }

  it('the administrator, after opening a file no one is on record for: left alone and counted', async () => {
    const cookie = signIn('admin', 'bob');
    const tar = await backupFromElsewhere('opened.png', 'output');
    files['opened.png'] = text('HERE');
    await seen('opened.png', cookie.admin);
    await m.untraced.untracedChecksIdle();
    assert.deepEqual(m.owners.comfyFileOwners(file('opened.png')).map(row => row.origin), [
      'untraced',
    ]);
    const job = await restoreAs('admin', tar);
    assert.equal(await kept('opened.png', 'output'), null);
    assert.equal(job.notOwned, 1);
  });

  const LOOK_UPS: Record<string, () => Promise<Response>> = {
    'error 500': async () => new Response(null, { status: 500 }),
    'error 403': async () => new Response(null, { status: 403 }),
    'a redirect': async () => new Response(null, { status: 302, headers: { location: '/login' } }),
    'no answer': async () => {
      throw new TypeError('fetch failed');
    },
  };
  for (const [answer, look] of Object.entries(LOOK_UPS)) {
    for (const [who, signedIn] of [
      ['sign-in off', false],
      ['sign-in on, the restorer’s own file', true],
    ] as const) {
      it(`ComfyUI can't say whether it has the file (${answer}; ${who}): nothing is written, and it is counted`, async () => {
        if (signedIn) signIn('admin', 'bob');
        const tar = await backupFromElsewhere('own.png', 'input');
        m.owners.recordComfyFileOwner(file('own.png', 'input'), signedIn ? 'bob' : '', 'upload');
        files['own.png'] = text('HERE');
        const comfy = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
          init?.method === 'HEAD' ? look() : comfy(input, init)) as typeof fetch;
        const job = await restoreAs(signedIn ? 'bob' : '_global', tar);
        assert.equal(job.state, 'done', job.message);
        assert.equal(Buffer.from(files['own.png']!).toString(), 'HERE');
        assert.equal(await kept('own.png', 'input'), null);
        assert.equal(job.notChecked, 1);
        assert.equal(job.comfyUploaded, 0);
        assert.equal(job.skipped, 0);
        assert.equal(job.notOwned ?? 0, 0);
      });
    }
  }

  it('the records can’t be read: no one may write, sign-in off too', async t => {
    signIn('admin', 'bob');
    const { comfyFileWriteAccess } = await import('./file-read-server');
    const db = m.db.getStudioDb();
    m.owners.comfyFileOwners(file('any.png', 'input'));
    t.mock.method(db, 'prepare', () => {
      throw new Error('disk I/O error');
    });
    for (const writer of [{ kind: 'user', id: 'bob' }, { kind: 'local' }, null] as const) {
      assert.equal(comfyFileWriteAccess(writer, file('any.png', 'input')), 'taken');
    }
  });

  it('who may write under a name: by its records', async () => {
    signIn('admin', 'alice', 'bob');
    const { comfyFileWriteAccess } = await import('./file-read-server');
    const bob = { kind: 'user', id: 'bob' } as const;
    const admin = { kind: 'user', id: 'admin' } as const;
    const local = { kind: 'local' } as const;
    type Row = readonly [string, 'upload' | 'untraced'];
    const cases: readonly (readonly [readonly Row[], string, string, string, string])[] = [
      // records, then: bob, the administrator, no one, sign-in off
      [[], 'untraced', 'untraced', 'untraced', 'free'],
      [[['bob', 'upload']], 'free', 'taken', 'taken', 'free'],
      [[['alice', 'upload']], 'taken', 'taken', 'taken', 'free'],
      [[['', 'upload']], 'untraced', 'untraced', 'untraced', 'free'],
      [[['@admin', 'untraced']], 'untraced', 'untraced', 'untraced', 'free'],
      [[['@admin', 'upload']], 'taken', 'untraced', 'taken', 'free'],
      [[['alice', 'upload'], ['bob', 'upload']], 'untraced', 'taken', 'taken', 'free'],
      [[['alice', 'upload'], ['', 'upload']], 'taken', 'taken', 'taken', 'free'],
      [[['bob', 'upload'], ['', 'upload']], 'untraced', 'taken', 'taken', 'free'],
    ];
    cases.forEach(([rows, ...expected], index) => {
      const named = file(`case_${index}.png`, 'input');
      for (const [owner, origin] of rows) m.owners.recordComfyFileOwner(named, owner, origin);
      assert.deepEqual(
        [bob, admin, null, local].map(writer => comfyFileWriteAccess(writer, named)),
        expected,
        JSON.stringify(rows)
      );
    });
  });

  for (const [here, says] of [
    ['RESTORED', 'the same file: a copy is kept, as before'],
    ['LOCAL', 'another file: it stays, and is counted'],
  ] as const) {
    it(`sign-in off, a file ComfyUI has and no one is on record for, ${says}`, async () => {
      const tar = await backupFromElsewhere('here.png', 'input');
      files['here.png'] = text(here);
      const job = await restoreAs('_global', tar);
      const same = here === 'RESTORED';
      assert.equal(job.notOwned ?? 0, 0);
      assert.equal(job.skipped, same ? 1 : 0);
      assert.equal(/^1 picture here differs from the backup\./.test(job.leftNote ?? ''), !same);
      assert.equal(await kept('here.png', 'input'), same ? 'RESTORED' : null);
      assert.equal(Buffer.from(files['here.png']!).toString(), here);
    });
  }

  it('sign-in off: unchanged, every file is put back', async () => {
    m.owners.recordComfyFileOwner(file('plate.png', 'input'), 'alice', 'upload');
    const job = await restoreAs('_global', await backupOf({ 'plate.png': 'LOCAL' }));
    assert.equal(job.notOwned ?? 0, 0);
    assert.equal(Buffer.from(files['plate.png']!).toString(), 'LOCAL');
  });
});

describe('a picture sent to ComfyUI is named by the app', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const picture = (mark: string) => new Uint8Array(Buffer.concat([PNG, Buffer.from(mark)]));
  const copyOf = async (name: string) => {
    const { readComfyInputCopy } = await import('./input-store-server');
    const copy = readComfyInputCopy({ filename: name, subfolder: '', type: 'input' });
    return copy ? Buffer.from(copy).toString('latin1') : null;
  };
  const send = async (
    as: 'form' | 'json',
    name: string,
    bytes: Uint8Array,
    cookie: string | undefined,
    who = 'bob'
  ) => {
    const { POST } = await import('../../app/api/comfyui/upload/route');
    let body: FormData | string;
    if (as === 'form') {
      body = new FormData();
      body.append('image', new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
      body.append('comfyUrl', COMFY);
      body.append('keepName', 'true');
    } else {
      body = JSON.stringify({
        image: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`,
        filename: name,
        comfyUrl: COMFY,
        keepName: true,
      });
    }
    const request = new Request('http://castcut.test/api/comfyui/upload', {
      method: 'POST',
      body,
      headers: {
        ...(as === 'json' ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
    });
    const answer = await m.ownerCtx.runAsComfyOwner(cookie ? who : '', () => POST(request));
    assert.equal(answer.status, 200, await answer.clone().text());
    return ((await answer.json()) as { name: string }).name;
  };
  const hers = async () => {
    const { keepComfyInputCopy } = await import('./input-store-server');
    files['plate.png'] = picture('HERS');
    keepComfyInputCopy({ filename: 'plate.png', subfolder: '', type: 'input' }, picture('HERS'));
    m.owners.recordComfyFileOwner(file('plate.png', 'input'), 'alice', 'upload');
  };
  const owners = (name: string) =>
    m.owners.comfyFileOwners(file(name, 'input')).map(row => row.owner);

  for (const as of ['form', 'json'] as const) {
    it(`two accounts, one file name (${as}): each has its own picture`, async () => {
      const cookie = signIn('admin', 'alice', 'bob');
      await hers();
      const name = await send(as, 'plate.png', picture(`SENT BY BOB, ${as}`), cookie.bob);
      const now = {
        file: Buffer.from(files['plate.png']!).toString('latin1').endsWith('HERS'),
        copy: (await copyOf('plate.png'))?.endsWith('HERS'),
        owners: owners('plate.png'),
      };
      assert.deepEqual(now, { file: true, copy: true, owners: ['alice'] });
      assert.notEqual(name, 'plate.png');
      assert.equal(Buffer.from(files[name]!).toString('latin1').endsWith(`SENT BY BOB, ${as}`), true);
      assert.deepEqual(owners(name), ['bob']);
    });
  }

  it('two accounts, one file name and size: each has its own picture', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    await hers();
    await send('form', 'plate.png', picture('HIS.'), cookie.bob);
    delete files['plate.png'];
    const { GET } = await import('../../app/api/comfyui/view/route');
    const answer = await GET(
      at('/api/comfyui/view?filename=plate.png&type=input', { cookie: cookie.bob })
    );
    const body = Buffer.from(await answer.arrayBuffer()).toString('latin1');
    assert.equal(body.includes('HERS'), false);
  });

  it('two accounts, one name the app gave: each has its own picture', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    // ComfyUI says how long a file is when it is asked whether it has it.
    const comfy = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const answer = await comfy(input, init);
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (init?.method !== 'HEAD' || url.pathname !== '/view' || !answer.ok) return answer;
      const size = files[url.searchParams.get('filename') ?? '']!.byteLength;
      return new Response(null, { status: 200, headers: { 'content-length': String(size) } });
    }) as typeof fetch;
    const { forgetKnownComfyInputs } = await import('./comfy-input-upload-server');
    const mine = picture('ALICE SENT THIS');
    const name = await send('form', 'plate.png', mine, cookie.alice, 'alice');
    await send('form', name, picture('BOB SENT THIS, LONGER THAN HERS'), cookie.bob);
    // The app starts again, or the name is no longer remembered.
    forgetKnownComfyInputs(COMFY);
    assert.equal(await send('form', 'plate.png', mine, cookie.alice, 'alice'), name);
    assert.equal(Buffer.from(files[name]!).toString('latin1').endsWith('ALICE SENT THIS'), true);
    const { GET } = await import('../../app/api/comfyui/view/route');
    const view = `/api/comfyui/view?filename=${name}&type=input`;
    const asBob = await GET(at(view, { cookie: cookie.bob }));
    const shown = Buffer.from(await asBob.arrayBuffer()).toString('latin1');
    assert.deepEqual(
      { status: asBob.status, hers: shown.includes('ALICE SENT THIS') },
      { status: 404, hers: false }
    );
    assert.equal((await GET(at(view, { cookie: cookie.alice }))).status, 200);
  });

  it('sign-in off: named by its content too', async () => {
    files['plate.png'] = picture('HERS');
    const name = await send('form', 'plate.png', picture('SENT, SIGN-IN OFF'), undefined);
    assert.notEqual(name, 'plate.png');
    assert.equal(Buffer.from(files['plate.png']!).toString('latin1').endsWith('HERS'), true);
  });
});

describe('job controls: cancel, status, queue delete, interrupt', () => {
  it('another account’s job is not found (404): nothing is sent to ComfyUI', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    m.owners.recordComfyJobOwner('p-hers', 'alice', { comfyUrl: COMFY });
    const answers = {
      cancel: (await m.cancel.POST(post('/api/comfyui/cancel', { promptId: 'p-hers' }, cookie.bob))).status,
      status: (await m.status.GET(at('/api/comfyui/status?promptId=p-hers', { cookie: cookie.bob }))).status,
      queueDelete: (
        await m.queueDelete.POST(post('/api/comfyui/queue/delete', { promptId: 'p-hers' }, cookie.bob))
      ).status,
      interrupt: (
        await m.interrupt.POST(post('/api/comfyui/interrupt', { promptId: 'p-hers' }, cookie.bob))
      ).status,
    };
    assert.deepEqual(answers, { cancel: 404, status: 404, queueDelete: 404, interrupt: 404 });
    assert.deepEqual(
      asked.filter(call => /^POST \/(queue|interrupt|history)/.test(call)),
      []
    );
    // A job the app never queued (made in ComfyUI): the administrator's alone.
    assert.equal(
      (await m.status.GET(at('/api/comfyui/status?promptId=p-elsewhere', { cookie: cookie.bob })))
        .status,
      404
    );
  });

  it('the owner acts on their own job; an administrator on theirs (by id: the owner rule)', async () => {
    const cookie = signIn('admin', 'alice');
    m.owners.recordComfyJobOwner('p-hers', 'alice', { comfyUrl: COMFY });
    m.owners.recordComfyJobOwner('p-admins', 'admin', { comfyUrl: COMFY });
    for (const [who, promptId] of [
      ['alice', 'p-hers'],
      ['admin', 'p-admins'],
    ] as const) {
      const status = await m.status.GET(
        at(`/api/comfyui/status?promptId=${promptId}`, { cookie: cookie[who] })
      );
      assert.notEqual(status.status, 404, who);
      const deleted = await m.queueDelete.POST(
        post('/api/comfyui/queue/delete', { promptId }, cookie[who])
      );
      assert.equal(deleted.status, 200, who);
      const interrupted = await m.interrupt.POST(
        post('/api/comfyui/interrupt', { promptId }, cookie[who])
      );
      assert.equal(interrupted.status, 200, who);
      const cancelled = await m.cancel.POST(post('/api/comfyui/cancel', { promptId }, cookie[who]));
      assert.notEqual(cancelled.status, 404, who);
    }
    // By id, as /api/comfyui/history shows jobs: an administrator doesn't see another account's
    // job either (they clear or stop the whole queue instead, below).
    assert.equal(
      (await m.status.GET(at('/api/comfyui/status?promptId=p-hers', { cookie: cookie.admin })))
        .status,
      404
    );
  });

  it('clearing the queue and an untargeted interrupt: the administrator’s (403 for others)', async () => {
    const cookie = signIn('admin', 'bob');
    const clearAs = (cookieValue?: string, extra: Record<string, string> = {}) =>
      m.queueDelete.POST(post('/api/comfyui/queue/delete', { clear: true }, cookieValue, extra));
    const stopAs = (cookieValue?: string, extra: Record<string, string> = {}) =>
      m.interrupt.POST(post('/api/comfyui/interrupt', {}, cookieValue, extra));
    assert.equal((await clearAs(cookie.bob)).status, 403);
    assert.equal((await stopAs(cookie.bob)).status, 403);
    assert.deepEqual(asked.filter(call => call.startsWith('POST')), []);
    assert.equal((await clearAs(cookie.admin)).status, 200);
    assert.equal((await stopAs(cookie.admin)).status, 200);
    // The operator's token keeps its reach.
    process.env.PROMPT_API_TOKEN = TOKEN;
    assert.equal((await clearAs(undefined, { authorization: `Bearer ${TOKEN}` })).status, 200);
    assert.equal((await stopAs(undefined, { authorization: `Bearer ${TOKEN}` })).status, 200);
  });

  it('the Queue page’s picked job (#369) on an old or unknown ComfyUI: a non-admin’s own job is left running, nothing sent', async () => {
    const cookie = signIn('admin', 'alice');
    m.owners.recordComfyJobOwner('p-hers', 'alice', { comfyUrl: COMFY });
    const stub = globalThis.fetch;
    let version: string | null = null;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/queue' && (init?.method ?? 'GET') === 'GET') {
        asked.push('GET /queue');
        return Response.json({ queue_running: [[0, 'p-hers', {}, {}, []]], queue_pending: [] });
      }
      if (url.pathname === '/system_stats') {
        asked.push('GET /system_stats');
        return Response.json({ system: version ? { comfyui_version: version } : {} });
      }
      return stub(input, init);
    }) as typeof fetch;
    const stopAs = (who: string) =>
      m.interrupt.POST(
        post('/api/comfyui/interrupt', { comfyUrl: COMFY, runningPromptId: 'p-hers' }, cookie[who])
      );
    const interrupts = () => asked.filter(call => call.startsWith('POST /interrupt'));
    // An untargeted /interrupt would stop whatever runs: not hers to send.
    for (const old of ['0.3.40', null]) {
      version = old;
      const answer = await stopAs('alice');
      assert.equal(answer.status, 200, String(old));
      assert.deepEqual(await answer.json(), { ok: true, leftRunning: true });
      assert.deepEqual(interrupts(), [], String(old));
    }
    // A ComfyUI that stops one prompt by its id: stopped, that one only.
    version = '0.3.60';
    assert.equal((await stopAs('alice')).status, 200);
    assert.equal(interrupts().length, 1);
    // The administrator may stop whatever runs: sent, untargeted, on an old one.
    version = null;
    assert.deepEqual(await (await stopAs('admin')).json(), { ok: true });
    assert.equal(interrupts().length, 2);
  });

  it('sign-in off: unchanged', async () => {
    assert.equal((await m.queueDelete.POST(post('/api/comfyui/queue/delete', { clear: true }))).status, 200);
    assert.equal((await m.interrupt.POST(post('/api/comfyui/interrupt', {}))).status, 200);
    assert.equal((await m.interrupt.POST(post('/api/comfyui/interrupt', { promptId: 'p-any' }))).status, 200);
    assert.equal(
      (await m.queueDelete.POST(post('/api/comfyui/queue/delete', { promptId: 'p-any' }))).status,
      200
    );
    assert.notEqual((await m.status.GET(at('/api/comfyui/status?promptId=p-any'))).status, 404);
  });
});

describe('routes that read a shot on the server: clip/extend, still/upscale, film/assemble', () => {
  it('another account’s still or clip is not found (404) before any work starts', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-s', 'still_00001_.png');
    made('alice', 'p-c', 'clip_00002_.mp4');
    const answers = {
      extend: (
        await m.extend.POST(
          post('/api/clip/extend', { clipUrl: viewPath('clip_00002_.mp4'), plan: true }, cookie.bob)
        )
      ).status,
      upscale: (
        await m.upscale.POST(post('/api/still/upscale', { stillUrl: viewPath('still_00001_.png') }, cookie.bob))
      ).status,
      assemble: (
        await m.assemble.POST(
          post(
            '/api/film/assemble',
            { shots: [{ url: viewPath('still_00001_.png'), kind: 'still' }] },
            cookie.bob
          )
        )
      ).status,
    };
    assert.deepEqual(answers, { extend: 404, upscale: 404, assemble: 404 });
  });

  it('clip/extend: a voice by its input name, two accounts: each has its own', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    const names = { alice: 'castcut-voice-anchor-00aa.mp4', bob: 'castcut-voice-anchor-00bb.mp4' };
    for (const who of ['alice', 'bob'] as const) {
      made(who, `p-${who}`, `clip_${who}_.mp4`);
      m.owners.recordComfyFileOwner({ filename: names[who], subfolder: '', type: 'input' }, who, 'upload');
    }
    const asked = (voice: object) =>
      m.extend.POST(post('/api/clip/extend', { clipUrl: viewPath('clip_bob_.mp4'), plan: true, ...voice }, cookie.bob));
    for (const field of ['voiceClip', 'voiceSample', 'partnerVoiceClip']) {
      const answer = await asked({ [field]: names.alice });
      assert.equal(answer.status, 404, field);
      assert.match(await answer.text(), /Not found\./);
      assert.notEqual((await asked({ [field]: names.bob })).status, 404, `their own ${field}`);
    }
  });

  it('the shared reader (fetchFilmShotBytes): someone else’s file is refused; the owner’s is read', async () => {
    signIn('admin', 'alice', 'bob');
    made('alice', 'p-r', 'read_00001_.png');
    await assert.rejects(
      m.shot.fetchFilmShotBytes({ url: viewPath('read_00001_.png'), userId: 'bob' }),
      /Not found/
    );
    const own = await m.shot.fetchFilmShotBytes({ url: viewPath('read_00001_.png'), userId: 'alice' });
    assert.equal(own.buffer.toString(), 'read_00001_.png');
    // No one to read for, with sign-in on: refused.
    await assert.rejects(m.shot.fetchFilmShotBytes({ url: viewPath('read_00001_.png') }), /Not found/);
  });

  it('a server job reads as its recorded owner (a resumed render, a scene run, a clip job)', async () => {
    signIn('admin', 'alice', 'bob');
    made('alice', 'p-j', 'job_00001_.png');
    const asOwner = (owner: string) =>
      m.ownerCtx.runAsComfyOwner(owner, () =>
        m.shot.fetchFilmShotBytes({ url: viewPath('job_00001_.png'), userId: null })
      );
    assert.equal((await asOwner('alice')).buffer.toString(), 'job_00001_.png');
    await assert.rejects(asOwner('bob'), /Not found/);
  });

  it('the picture check’s reader and the engine reader: another account’s file is refused', async () => {
    signIn('admin', 'alice', 'bob');
    made('alice', 'p-p', 'pic_00001_.png');
    assert.deepEqual(await m.pictureRef.readPictureRef(viewPath('pic_00001_.png'), 'bob'), {
      ok: false,
      error: 'refused',
    });
    const own = await m.pictureRef.readPictureRef(viewPath('pic_00001_.png'), 'alice');
    assert.equal(own.ok, true);
    await assert.rejects(
      m.engine.fetchEngineOutputBuffer({
        filename: 'pic_00001_.png',
        subfolder: '',
        type: 'output',
        reader: { kind: 'user', id: 'bob' },
      } as Parameters<typeof m.engine.fetchEngineOutputBuffer>[0]),
      /Not found/
    );
  });

  it('sign-in off: the shared reader is unchanged', async () => {
    files['any_00001_.png'] = text('any');
    const read = await m.shot.fetchFilmShotBytes({ url: viewPath('any_00001_.png') });
    assert.equal(read.buffer.toString(), 'any');
  });
});

describe('more readers: picture loads, pose, line fit, fix an area, reference check', () => {
  it('another account’s file is not found (404) on each route; nothing of it is read', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-m', 'more_00001_.png');
    made('alice', 'p-v', 'clip_00003_.mp4');
    m.owners.recordComfyFileOwner(file('reading.wav', 'input'), 'alice', 'upload');
    files['reading.wav'] = text('reading');
    m.owners.recordComfyFileOwner(file('face.png', 'input'), 'alice', 'upload');
    files['face.png'] = text('face');
    const hers = viewPath('more_00001_.png');
    const answers = {
      arrival: (
        await m.arrival.GET(at(`/api/media/arrival?url=${encodeURIComponent(hers)}`, { cookie: cookie.bob }))
      ).status,
      roomCheck: (
        await m.roomCheck.POST(
          post('/api/room-check', { imageUrl: hers, referenceUrl: hers }, cookie.bob)
        )
      ).status,
      poseDetect: (
        await m.poseDetect.POST(post('/api/pose-detect', { imageUrl: hers, posture: true }, cookie.bob))
      ).status,
      // parseComfyViewRef reads any address with a file name: so does the check here.
      poseDetectLoose: (
        await m.poseDetect.POST(
          post('/api/pose-detect', { imageUrl: '/anything?filename=more_00001_.png' }, cookie.bob)
        )
      ).status,
      lineFitReading: (
        await m.lineFit.POST(
          post(
            '/api/film/line-fit',
            { clipUrl: 'data:video/mp4;base64,AA==', readFile: 'reading.wav' },
            cookie.bob
          )
        )
      ).status,
      lineFitClip: (
        await m.lineFit.POST(
          post(
            '/api/film/line-fit',
            { clipUrl: viewPath('clip_00003_.mp4'), readFile: 'mine.wav' },
            cookie.bob
          )
        )
      ).status,
      fixArea: (
        await m.fixArea.POST(
          post('/api/fix-area', { imageUrl: hers, mask: 'data:image/png;base64,AA==' }, cookie.bob)
        )
      ).status,
      fixAreaFace: (
        await m.fixArea.POST(
          post(
            '/api/fix-area',
            {
              imageUrl: '/x?filename=mine.png',
              mask: 'data:image/png;base64,AA==',
              faceUrl: viewPath('face.png', 'input'),
            },
            cookie.bob
          )
        )
      ).status,
      referenceByName: (
        await m.referenceCheck.POST(
          post('/api/reference-check', { role: 'face', filename: 'face.png' }, cookie.bob)
        )
      ).status,
      referenceByUrl: (
        await m.referenceCheck.POST(
          post('/api/reference-check', { role: 'face', imageUrl: hers }, cookie.bob)
        )
      ).status,
    };
    assert.deepEqual(answers, {
      arrival: 404,
      roomCheck: 404,
      poseDetect: 404,
      poseDetectLoose: 404,
      lineFitReading: 404,
      lineFitClip: 404,
      fixArea: 404,
      fixAreaFace: 404,
      referenceByName: 404,
      referenceByUrl: 404,
    });
    assert.deepEqual(
      asked.filter(call => /more_00001_|clip_00003_|reading\.wav|face\.png/.test(call)),
      []
    );
    // Her own arrival note reads as before.
    const own = await m.arrival.GET(
      at(`/api/media/arrival?url=${encodeURIComponent(hers)}`, { cookie: cookie.alice })
    );
    assert.equal(own.status, 200);
  });

  it('fix an area: another account’s job can’t be read or cancelled', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    m.owners.recordComfyJobOwner('p-fix', 'alice', { comfyUrl: COMFY });
    const read = await m.fixArea.GET(at('/api/fix-area?promptId=p-fix', { cookie: cookie.bob }));
    assert.equal(read.status, 404);
    await m.fixArea.POST(post('/api/fix-area', { cancel: ['p-fix'] }, cookie.bob));
    assert.deepEqual(
      asked.filter(call => call.startsWith('POST') || call.includes('p-fix')),
      []
    );
  });

  it('the picture loader (picture-io-server): someone else’s file is refused; the owner’s and a server job’s are read', async () => {
    signIn('admin', 'alice', 'bob');
    made('alice', 'p-io', 'io_00001_.png');
    await assert.rejects(
      m.pictureIo.loadPictureAsStored(viewPath('io_00001_.png'), { userId: 'bob' }),
      /Not found/
    );
    await assert.rejects(
      m.pictureIo.loadPictureAsStored(`${COMFY}/view?filename=io_00001_.png&type=output`, {
        userId: 'bob',
      }),
      /Not found/
    );
    const own = await m.pictureIo.loadPictureAsStored(viewPath('io_00001_.png'), {
      userId: 'alice',
    });
    assert.equal(Buffer.from(await own!.arrayBuffer()).toString(), 'io_00001_.png');
    const asJob = await m.ownerCtx.runAsComfyOwner('alice', () =>
      m.pictureIo.loadPictureAsStored(viewPath('io_00001_.png'), { userId: null })
    );
    assert.ok(asJob);
  });

  it('sign-in off: the picture loader and the arrival note are unchanged', async () => {
    files['plain_00001_.png'] = text('plain');
    const read = await m.pictureIo.loadPictureAsStored(viewPath('plain_00001_.png'));
    assert.equal(Buffer.from(await read!.arrayBuffer()).toString(), 'plain');
    const note = await m.arrival.GET(
      at(`/api/media/arrival?url=${encodeURIComponent(viewPath('plain_00001_.png'))}`)
    );
    assert.equal(note.status, 200);
  });
});

describe('checks that hand a page’s picture to a graph: face, duo, reframe, LoRA, pose', () => {
  it('another account’s picture is not found (404) on each route; nothing of it reaches ComfyUI', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-g', 'graph_00001_.png');
    m.owners.recordComfyFileOwner(file('cast_face.png', 'input'), 'alice', 'upload');
    files['cast_face.png'] = text('cast face');
    files['mine_00001_.png'] = text('mine');
    m.owners.recordComfyFileOwner(file('mine_00001_.png'), 'bob', 'upload');
    const hers = viewPath('graph_00001_.png');
    const herFace = viewPath('cast_face.png', 'input');
    const mine = viewPath('mine_00001_.png');
    const status = async (response: Promise<Response>) => (await response).status;
    const answers = {
      faceMatchStill: await status(
        m.faceMatch.POST(post('/api/face-match', { referenceUrl: mine, imageUrl: hers }, cookie.bob))
      ),
      faceMatchReference: await status(
        m.faceMatch.POST(
          post('/api/face-match', { referenceUrl: herFace, imageUrl: mine }, cookie.bob)
        )
      ),
      faceFinishPlan: await status(
        m.faceFinish.POST(post('/api/face-finish', { imageUrl: hers, plan: true }, cookie.bob))
      ),
      faceFinishFace: await status(
        m.faceFinish.POST(
          post('/api/face-finish', { imageUrl: mine, faceUrl: herFace }, cookie.bob)
        )
      ),
      duoStill: await status(
        m.duoStill.POST(post('/api/duo-still-check', { imageUrl: hers }, cookie.bob))
      ),
      // parseComfyViewRef reads any address with a file name: so does the check.
      duoStillLoose: await status(
        m.duoStill.POST(
          post('/api/duo-still-check', { imageUrl: '/x?filename=graph_00001_.png' }, cookie.bob)
        )
      ),
      shotReframe: await status(
        m.shotReframe.POST(post('/api/shot-reframe', { imageUrl: hers }, cookie.bob))
      ),
      loraStill: await status(
        m.loraCheck.POST(
          post(
            '/api/comfyui/lora-check',
            { stillUrl: hers, referenceUrl: mine, loraFilename: 'a.safetensors', strength: 1 },
            cookie.bob
          )
        )
      ),
      loraReference: await status(
        m.loraCheck.POST(
          post(
            '/api/comfyui/lora-check',
            { stillUrl: mine, referenceUrl: herFace, loraFilename: 'a.safetensors', strength: 1 },
            cookie.bob
          )
        )
      ),
    };
    assert.deepEqual(answers, {
      faceMatchStill: 404,
      faceMatchReference: 404,
      faceFinishPlan: 404,
      faceFinishFace: 404,
      duoStill: 404,
      duoStillLoose: 404,
      shotReframe: 404,
      loraStill: 404,
      loraReference: 404,
    });
    assert.deepEqual(
      asked.filter(call => /graph_00001_|cast_face/.test(call)),
      []
    );
  });

  it('the pose reader: a still read for someone who may not have it is refused before ComfyUI', async () => {
    signIn('admin', 'alice', 'bob');
    made('alice', 'p-pose', 'pose_00001_.png');
    await assert.rejects(
      m.detect.detectPoseInComfyStill({
        imageUrl: viewPath('pose_00001_.png'),
        reader: { kind: 'user', id: 'bob' },
      }),
      /Not found/
    );
    await assert.rejects(
      m.detect.detectPeopleInComfyStill({
        imageUrl: '/x?filename=pose_00001_.png',
        reader: { kind: 'user', id: 'bob' },
      }),
      /Not found/
    );
    assert.deepEqual(
      asked.filter(call => call.includes('pose_00001_')),
      []
    );
    // Her own still goes on to the pose read (no DWPose on the stand-in: "not installed").
    const own = await m.detect.detectPoseInComfyStill({
      imageUrl: viewPath('pose_00001_.png'),
      reader: { kind: 'user', id: 'alice' },
    });
    assert.equal(own.available, false);
  });

  it('the plate probe (inputExists): someone else’s name is "not there", and ComfyUI is not asked', async () => {
    signIn('admin', 'alice', 'bob');
    m.owners.recordComfyFileOwner(file('plate_00001_.png', 'input'), 'alice', 'upload');
    files['plate_00001_.png'] = text('plate');
    const bob = m.pictureIo.serverPictureIo({ userId: 'bob' });
    assert.equal(await bob.inputExists('plate_00001_.png'), false);
    assert.deepEqual(
      asked.filter(call => call.includes('plate_00001_')),
      []
    );
    const alice = m.pictureIo.serverPictureIo({ userId: 'alice' });
    assert.equal(await alice.inputExists('plate_00001_.png'), true);
    assert.equal(await alice.inputExists('gone_00001_.png'), false);
  });

  it('sign-in off: the plate probe and the pose reader are unchanged', async () => {
    files['plate_00002_.png'] = text('plate');
    const io = m.pictureIo.serverPictureIo();
    assert.equal(await io.inputExists('plate_00002_.png'), true);
    const pose = await m.detect.detectPoseInComfyStill({
      imageUrl: viewPath('plate_00002_.png', 'input'),
      reader: { kind: 'local' },
    });
    assert.equal(pose.available, false);
  });
});

describe('POST /api/gallery/media/persist: the auto-persist and identity kinds', () => {
  const persist = (body: Record<string, unknown>, cookie?: string) =>
    m.persist.POST(post('/api/gallery/media/persist', body, cookie));
  /** Every file written under the data folder's Gallery media (the copies and identity locks). */
  const written = () => {
    const root = path.join(tempDir, 'gallery-media');
    if (!fs.existsSync(root)) return [];
    return (fs.readdirSync(root, { recursive: true }) as string[]).filter(name =>
      fs.statSync(path.join(root, name)).isFile()
    );
  };
  const auto = (name: string, extra: Record<string, unknown> = {}) => ({
    galleryEntryId: `entry-${name}`,
    filename: name,
    subfolder: '',
    type: 'output',
    ...extra,
  });

  it('another account’s ComfyUI file is not found (404): nothing fetched, nothing kept', async () => {
    const cookie = signIn('admin', 'alice', 'bob');
    made('alice', 'p-alice', 'alice_00001_.png');
    for (const kind of [undefined, 'identity']) {
      const refused = await persist({ ...auto('alice_00001_.png'), kind }, cookie.bob);
      assert.equal(refused.status, 404);
      assert.deepEqual(await refused.json(), { error: 'Not found.' });
    }
    assert.equal(asked.filter(call => call.includes('alice_00001_')).length, 0);
    assert.deepEqual(written(), []);
    const own = await persist(auto('alice_00001_.png'), cookie.alice);
    assert.equal(own.status, 200, await own.clone().text());
    assert.ok(written().length > 0);
  });

  it('a ComfyUI file the adult check withheld is kept for nobody, its owner included', async () => {
    const cookie = signIn('admin', 'alice');
    made('alice', 'p-held', 'held_00001_.png');
    m.held.recordAdultHeldFile('alice', 'held-1', { file: file('held_00001_.png') }, 'withheld');
    for (const kind of [undefined, 'identity']) {
      const refused = await persist({ ...auto('held_00001_.png'), kind }, cookie.alice);
      assert.equal(refused.status, 404);
    }
    assert.deepEqual(written(), []);
  });

  it('another engine’s output (Diffusers) the adult check withheld is not kept (404)', async () => {
    const cookie = signIn('admin', 'alice');
    files['d1d1d1d1-0000-4000-8000-000000000001.png'] = text('a diffusers picture');
    // Hers (the owner rule passes; Diffusers names an output `<prompt id>.png`): what refuses them
    // below is the adult check.
    m.owners.recordComfyFileOwner(file('d1d1d1d1-0000-4000-8000-000000000001.png'), 'alice', 'before');
    m.owners.recordComfyFileOwner(file('d2d2d2d2-0000-4000-8000-000000000002.png'), 'alice', 'before');
    m.held.recordAdultHeldFile('alice', 'held-d', { file: file('d1d1d1d1-0000-4000-8000-000000000001.png') }, 'withheld');
    for (const kind of [undefined, 'identity']) {
      const refused = await persist(
        { ...auto('d1d1d1d1-0000-4000-8000-000000000001.png'), engineId: 'diffusers', kind },
        cookie.alice
      );
      assert.equal(refused.status, 404, await refused.clone().text());
      assert.deepEqual(await refused.json(), { error: 'Not found.' });
    }
    // By content under another name too.
    files['d2d2d2d2-0000-4000-8000-000000000002.png'] = text('a diffusers picture');
    m.held.recordAdultHeldFile(
      'alice',
      'held-d2',
      { file: file('d1d1d1d1-0000-4000-8000-000000000001.png'), sha256: m.seal.sha256Hex(text('a diffusers picture')) },
      'withheld'
    );
    const copy = await persist(
      { ...auto('d2d2d2d2-0000-4000-8000-000000000002.png'), engineId: 'diffusers' },
      cookie.alice
    );
    assert.equal(copy.status, 404);
    assert.deepEqual(written(), []);
    // An unmarked output of hers is kept as before; one no one can be traced to is the install
    // administrator's (engine-file-owner-server.ts), not hers.
    files['d3d3d3d3-0000-4000-8000-000000000003.png'] = text('clean');
    const untraced = await persist(
      { ...auto('d3d3d3d3-0000-4000-8000-000000000003.png'), engineId: 'diffusers' },
      cookie.alice
    );
    assert.equal(untraced.status, 404);
    m.owners.recordComfyFileOwner(file('d3d3d3d3-0000-4000-8000-000000000003.png'), 'alice', 'before');
    const clean = await persist(
      { ...auto('d3d3d3d3-0000-4000-8000-000000000003.png'), engineId: 'diffusers' },
      cookie.alice
    );
    assert.equal(clean.status, 200, await clean.clone().text());
  });

  it('sign-in off: unchanged, any file is kept', async () => {
    files['any_00002_.png'] = text('any');
    const response = await persist(auto('any_00002_.png'));
    assert.equal(response.status, 200, await response.clone().text());
    const diffusers = await persist({ ...auto('any_00002_.png'), engineId: 'diffusers' });
    assert.equal(diffusers.status, 200, await diffusers.clone().text());
  });
});
