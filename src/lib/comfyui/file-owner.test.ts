/**
 * The owner rule for ComfyUI files (2026-12-08, the user): who each job and file belongs to,
 * recorded where the app queues, uploads or learns it; the reader's decision (owner served,
 * anyone else "not found"); and a file no one could be traced to — the administrator's, held and
 * read by the picture check on its first open, never by listing ComfyUI's folders.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import type { NudityRead } from '../adult/nudity-classifier';
import type { AdultGateVisionResult } from '../adult/adult-appearance-gate-server';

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
  view: typeof import('../../app/api/comfyui/view/route');
  history: typeof import('../../app/api/comfyui/history/route');
  gallery: typeof import('../sqlite/gallery');
  kv: typeof import('../sqlite/kv');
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
    view: await import('../../app/api/comfyui/view/route'),
    history: await import('../../app/api/comfyui/history/route'),
    gallery: await import('../sqlite/gallery'),
    kv: await import('../sqlite/kv'),
  };
});

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
  'PROMPT_NSFW_GENERATOR_ENABLED',
  'CASTCUT_NUDITY_CLASSIFIER',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';

/** What the stand-in ComfyUI has: files by name, history by job id; every URL asked. */
let files: Record<string, string> = {};
let history: Record<string, unknown> = {};
/** ComfyUI's queue: the jobs running or waiting (their ids). */
let running: string[] = [];
let asked: string[] = [];
/** Picture-check reads, by the bytes read. */
let reads: string[] = [];
let readAs: (text: string) => NudityRead['flag'] = () => 'clean';
let gateReply: AdultGateVisionResult = { available: false, why: 'no vision model', reply: null };
let gateAsks = 0;

function resetStores() {
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-file-owner-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  // The adult gate off (the default): the owner rule and the picture check apply all the same.
  delete process.env.PROMPT_NSFW_GENERATOR_ENABLED;
  delete process.env.CASTCUT_NUDITY_CLASSIFIER;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  files = {};
  history = {};
  running = [];
  asked = [];
  reads = [];
  readAs = () => 'clean';
  gateAsks = 0;
  gateReply = { available: false, why: 'no vision model', reply: null };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes => {
      const text = Buffer.from(bytes).toString();
      reads.push(text);
      const flag = readAs(text);
      return {
        flag,
        ...(flag === 'unknown' ? { why: 'no model' } : { score: flag === 'adult' ? 0.9 : 0.01 }),
      };
    },
    ask: async () => {
      gateAsks += 1;
      return gateReply;
    },
    askClip: async () => null,
    log: () => {},
  });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (url.pathname === '/view') {
      const body = files[url.searchParams.get('filename') ?? ''];
      if (body === undefined) return new Response('nope', { status: 404 });
      return new Response(init?.method === 'HEAD' ? null : body, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }
    const job = url.pathname.match(/^\/history\/(.+)$/)?.[1];
    if (job) {
      const entry = history[decodeURIComponent(job)];
      return Response.json(entry ? { [decodeURIComponent(job)]: entry } : {});
    }
    if (url.pathname === '/history') return Response.json(history);
    if (url.pathname === '/queue') {
      return Response.json({ queue_running: running.map(id => [0, id]), queue_pending: [] });
    }
    if (url.pathname === '/api/jobs') return new Response('no jobs api', { status: 404 });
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

async function view(name: string, headers: Record<string, string> = {}, type = 'output') {
  return m.view.GET(new Request(`http://castcut.test${viewPath(name, type)}`, { headers }));
}

const heldState = (name: string, sha?: string) =>
  m.held.adultHeldIndexForUser('').state({ url: viewPath(name), ...(sha ? { sha256: sha } : {}) });

/** These Gallery rows were saved before the index: saving one now runs its one pass first. */
function savedBeforeTheIndex(owner: string, rows: unknown[]) {
  m.gallery.upsertGalleryEntries(owner, rows);
  m.db.getStudioDb().prepare("DELETE FROM schema_meta WHERE key LIKE 'comfy-owner-backfill%'").run();
  m.owners.resetComfyOwnerBackfillMemo();
}

describe('the index: who a job and its files belong to', () => {
  it('a job queued as a user is theirs; its outputs, once known, are theirs too', () => {
    m.owners.recordComfyJobOwner('p-a', 'alice', { comfyUrl: COMFY });
    assert.deepEqual(m.owners.comfyJobOwners('p-a'), ['alice']);
    m.owners.recordComfyJobOutputs('p-a', [file('a_00001_.png')]);
    assert.deepEqual(
      m.owners.comfyFileOwners(file('a_00001_.png')).map(row => [row.owner, row.origin]),
      [['alice', 'output']]
    );
    // A job the app never queued: its outputs stay untraced.
    assert.equal(m.owners.recordComfyJobOutputs('p-elsewhere', [file('x.png')]), 0);
    assert.deepEqual(m.owners.comfyFileOwners(file('x.png')), []);
  });

  it('traced later: the untraced record of the same file goes', () => {
    m.owners.recordComfyFileOwner(file('late.png'), m.owners.COMFY_OWNER_ADMIN, 'untraced');
    m.owners.recordComfyJobOwner('p-late', 'bob');
    m.owners.recordComfyJobOutputs('p-late', [file('late.png')]);
    assert.deepEqual(
      m.owners.comfyFileOwners(file('late.png')).map(row => row.owner),
      ['bob']
    );
  });

  it('files from before the index: what each user’s saved data and Gallery named, once', () => {
    savedBeforeTheIndex('alice', [
      {
        id: 'g1',
        promptId: 'p-gallery-1',
        prompt: 'x',
        comfyUrl: COMFY,
        status: 'completed',
        queuedAt: 1,
        completedAt: 2,
        images: [file('gallery_00001_.png')],
      },
    ]);
    m.kv.writeKv('user:bob', 'settings-cache', {
      tools: { day: { plateImageUrl: viewPath('plate.png', 'input') } },
    });
    m.kv.writeKv('global', 'settings-cache', { voice: { filename: 'shared.wav', type: 'output' } });
    m.kv.writeKv('user:carol', 'adult-held-register', {
      v: 1,
      entries: { held1: { k: [], p: 'p-held-1', s: 'pending', t: 1 } },
    });
    m.owners.ensureComfyOwnerBackfill();
    assert.deepEqual(m.owners.comfyFileOwners(file('gallery_00001_.png')).map(r => r.owner), [
      'alice',
    ]);
    assert.deepEqual(m.owners.comfyJobOwners('p-gallery-1'), ['alice']);
    assert.deepEqual(m.owners.comfyFileOwners(file('plate.png', 'input')).map(r => r.owner), [
      'bob',
    ]);
    assert.deepEqual(m.owners.comfyFileOwners(file('shared.wav')).map(r => r.owner), ['']);
    assert.deepEqual(m.owners.comfyJobOwners('p-held-1'), ['carol']);
    // A save after the index exists never claims a file.
    m.kv.writeKv('user:mallory', 'settings-cache', { stolen: viewPath('gallery_00001_.png') });
    m.owners.resetComfyOwnerBackfillMemo();
    m.owners.ensureComfyOwnerBackfill();
    assert.deepEqual(m.owners.comfyFileOwners(file('gallery_00001_.png')).map(r => r.owner), [
      'alice',
    ]);
  });

  it('files from before the index: the adult check’s own records name no owner', () => {
    m.kv.writeKv('user:bob', 'adult-derived-links', {
      v: 1,
      links: {
        'made:poster': {
          k: ['e:poster'],
          src: ['f:0123456789abcdef'],
          t: 1,
          from: [{ a: viewPath('source.png') }, { e: 'old' }],
        },
        'file:f:0123456789abcdef': { k: [], src: [], t: 1, from: [{ a: viewPath('cut.png') }] },
      },
    });
    m.kv.writeKv('global', 'adult-derived-links', {
      v: 1,
      links: { 'made:shared': { k: ['e:shared'], src: [], t: 1, from: [{ a: viewPath('loose.png') }] } },
    });
    m.kv.writeKv('global', 'adult-seals', {
      v: 1,
      entries: {},
      missing: { 'f:0123456789abcdef': { id: 'g', m: 1, filename: 'sealed.png' } },
    });
    m.kv.writeKv('user:bob', 'settings-cache', { plate: viewPath('plate.png') });
    m.owners.ensureComfyOwnerBackfill();
    for (const name of ['source.png', 'cut.png', 'loose.png', 'sealed.png']) {
      assert.deepEqual(m.owners.comfyFileOwners(file(name)), [], name);
    }
    assert.deepEqual(m.owners.comfyFileOwners(file('plate.png')).map(r => r.owner), ['bob']);
  });

  it('a back-fill that fails is not marked done: the next start tries again', () => {
    savedBeforeTheIndex('alice', [
      { id: 'g1', promptId: 'p-retry-1', queuedAt: 1, images: [file('retry_00001_.png')] },
    ]);
    const db = m.db.getStudioDb();
    // The pass fails part-way (a full disk, a locked database).
    db.exec(`CREATE TEMP TRIGGER owner_write_fails BEFORE INSERT ON comfy_owned_files
      BEGIN SELECT RAISE(ABORT, 'disk I/O error (test)'); END;`);
    m.owners.ensureComfyOwnerBackfill(10);
    assert.deepEqual(m.owners.comfyFileOwners(file('retry_00001_.png')), []);
    const failed = m.owners.comfyOwnerBackfillReport();
    assert.equal(failed?.state, 'failed');
    assert.match(failed?.reason ?? '', /disk I\/O error/);
    // Nothing half-written, nothing marked done.
    assert.equal(
      (db.prepare('SELECT count(*) AS n FROM comfy_owned_jobs').get() as { n: number }).n,
      0
    );
    // The next start: tried again, and done.
    db.exec('DROP TRIGGER owner_write_fails');
    m.owners.resetComfyOwnerBackfillMemo();
    m.owners.ensureComfyOwnerBackfill(20);
    assert.deepEqual(m.owners.comfyFileOwners(file('retry_00001_.png')).map(r => r.owner), [
      'alice',
    ]);
    assert.equal(m.owners.comfyOwnerBackfillReport()?.state, 'done');
  });

  it('rows that can’t be read are counted, and the administrator is told', async () => {
    const cookie = signIn('admin', 'bob');
    savedBeforeTheIndex('bob', [
      { id: 'g1', promptId: 'p-read-1', queuedAt: 1, images: [file('read_00001_.png')] },
    ]);
    const db = m.db.getStudioDb();
    db.prepare('INSERT INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)').run(
      'user:bob',
      'broken',
      '{not json',
      1
    );
    db.prepare('INSERT INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)').run(
      'user:bob',
      'broken-too',
      '[1, 2',
      1
    );
    // The first file opened runs the back-fill and reads its report.
    files['read_00001_.png'] = 'bob picture';
    assert.equal((await view('read_00001_.png', { cookie: cookie.bob! })).status, 200);
    const report = m.owners.comfyOwnerBackfillReport();
    assert.equal(report?.state, 'partial');
    assert.equal(report?.unreadable, 2);
    const { readServerNotices } = await import('../sqlite/server-notices');
    const told = readServerNotices({ owner: 'admin' }).notices;
    assert.equal(told.length, 1);
    assert.match(told[0]!.title, /couldn’t be read|couldn't be read/);
    assert.match(told[0]!.body ?? '', /^2 saved items/);
    // Only the administrator: another user isn't told.
    assert.equal(readServerNotices({ owner: 'bob' }).notices.length, 0);
  });
});

describe('each queue path records its owner', () => {
  const WORKFLOW = JSON.stringify({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['1', 1] } },
    '3': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'castcut' } },
  });

  it('the queue route’s take (queuePromptToComfyUi) and its status', async () => {
    const base = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const href = String(input);
      if (href.endsWith('/prompt') && init?.method === 'POST') {
        return Response.json({ prompt_id: 'p-take', number: 1, node_errors: {} });
      }
      return base(input, init);
    }) as typeof fetch;
    const { queueTakeToComfyUi } = await import('./queue-take-server');
    const result = await m.ownerCtx.runAsComfyOwner('alice', () =>
      queueTakeToComfyUi(
        { model: 'qwen-image-edit-2511', comfy: { apiUrl: COMFY, workflowJson: WORKFLOW } },
        'She reads.'
      )
    );
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(m.owners.comfyJobOwners('p-take'), ['alice']);
    history['p-take'] = {
      status: { status_str: 'success', completed: true },
      outputs: { '3': { images: [file('take_00001_.png')] } },
    };
    const { getComfyUiPromptStatus } = await import('./status');
    const status = await getComfyUiPromptStatus('p-take', { apiUrl: COMFY });
    assert.equal(status.status, 'completed');
    assert.deepEqual(m.owners.comfyFileOwners(file('take_00001_.png')).map(r => r.owner), [
      'alice',
    ]);
  });

  it('a server utility graph (runComfyUtilityGraph): its job and outputs', async () => {
    const base = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const href = String(input);
      if (href.endsWith('/prompt') && init?.method === 'POST') {
        history['p-util'] = {
          status: { status_str: 'success', completed: true },
          outputs: { '9': { images: [file('master_00001_.png')] } },
        };
        return Response.json({ prompt_id: 'p-util' });
      }
      return base(input, init);
    }) as typeof fetch;
    const { runComfyUtilityGraph } = await import('./comfy-utility-graph-server');
    const run = await m.ownerCtx.runAsComfyOwner('bob', () =>
      runComfyUtilityGraph({
        baseUrl: COMFY,
        prompt: {},
        label: 'test',
        read: entry => (entry.outputs ? 'done' : undefined),
      })
    );
    assert.equal(run.result, 'done');
    assert.deepEqual(m.owners.comfyJobOwners('p-util'), ['bob']);
    assert.deepEqual(m.owners.comfyFileOwners(file('master_00001_.png')).map(r => r.owner), [
      'bob',
    ]);
  });

  it('an upload to ComfyUI’s input folder', async () => {
    const base = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const href = String(input);
      if (href.endsWith('/upload/image')) return Response.json({ name: 'plate_abc.png' });
      if (href.includes('/view') && init?.method === 'HEAD') return new Response(null, { status: 404 });
      return base(input, init);
    }) as typeof fetch;
    const { uploadComfyInputContent } = await import('./comfy-input-upload-server');
    const uploaded = await m.ownerCtx.runAsComfyOwner('carol', () =>
      uploadComfyInputContent({ madeFrom: "the user's own upload", 
        baseUrl: COMFY,
        bytes: new Uint8Array([1, 2, 3]),
        filename: 'plate.png',
        kind: 'arrived',
        keepName: true,
        storeRoot: path.join(tempDir, 'input-store'),
      })
    );
    assert.equal(uploaded.name, 'plate_abc.png');
    assert.deepEqual(
      m.owners.comfyFileOwners(file('plate_abc.png', 'input')).map(r => [r.owner, r.origin]),
      [['carol', 'upload']]
    );
  });

  it('a lost job queued again by the server’s watch: the same owners', async () => {
    const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
    const { markJobSeen } = await import('../sqlite/run-watch-jobs');
    const { requeueLostJob } = await import('../server/run-watcher-server');
    m.owners.recordComfyJobOwner('p-lost', 'dave');
    recordSubmittedGraph({ promptId: 'p-lost', comfyUrl: COMFY, model: 'm', graph: {}, now: 1 });
    markJobSeen('p-lost', { runId: 'r', sceneId: 's', comfyUrl: COMFY }, 1);
    const next = await requeueLostJob('p-lost', { runId: 'r', sceneId: 's', scope: 'global' }, {
      submit: async () => 'p-again',
    });
    assert.equal(next, 'p-again');
    assert.deepEqual(m.owners.comfyJobOwners('p-again'), ['dave']);
  });

  it('a server job’s owner, checked after queueing: written again when missing; false when it can’t be', async () => {
    assert.equal(m.ownerCtx.ensureComfyJobOwner('p-check', 'bob', COMFY), true, 'missing: written');
    assert.deepEqual(m.owners.comfyJobOwners('p-check'), ['bob']);
    assert.equal(m.ownerCtx.ensureComfyJobOwner('p-check', 'bob'), true, 'already there');
    const errors = console.error;
    console.error = () => {};
    // The store can't be opened (its folder is a file).
    const blocked = path.join(tempDir, 'not-a-folder');
    fs.writeFileSync(blocked, 'x');
    resetStores();
    process.env.PROMPT_DATA_DIR = blocked;
    try {
      assert.equal(m.ownerCtx.ensureComfyJobOwner('p-other', 'bob'), false);
    } finally {
      console.error = errors;
      resetStores();
      process.env.PROMPT_DATA_DIR = tempDir;
    }
  });

  it('a server run is its user’s work, also with no request (runAsComfyOwner)', async () => {
    await m.ownerCtx.runAsComfyOwner('erin', () => m.ownerCtx.noteQueuedComfyJob('p-run', COMFY));
    assert.deepEqual(m.owners.comfyJobOwners('p-run'), ['erin']);
    // Nothing says whose (a unit test, a timer): nothing is recorded — never a guess.
    await m.ownerCtx.noteQueuedComfyJob('p-nobody', COMFY);
    assert.deepEqual(m.owners.comfyJobOwners('p-nobody'), []);
  });
});

describe('a clip job (startClipJob) queues after its request has ended', () => {
  /** A clip route's request, read as the route reads it while the request is live. */
  const clipRequest = (headers: Record<string, string> = {}) =>
    new Request('http://castcut.test/api/clip/finish', { method: 'POST', headers });

  /** Starts `work` as a clip job; resolves when the job has ended. */
  async function runClipJob(comfyOwner: string | null, work: () => Promise<void>) {
    const jobs = await import('../clip/clip-jobs-server');
    jobs.resetClipJobsForTest();
    let release!: () => void;
    const answered = new Promise<void>(resolve => (release = resolve));
    const job = jobs.startClipJob(
      'finish',
      async () => {
        // The route has answered: what follows runs with no request to read.
        await answered;
        await work();
        return '/api/media/clip.mp4';
      },
      { owner: comfyOwner, comfyOwner }
    );
    assert.ok(job);
    release();
    for (let tries = 0; jobs.getClipJob(job.id)?.status === 'running' && tries < 200; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(jobs.getClipJob(job.id)?.status, 'completed');
    jobs.resetClipJobsForTest();
  }

  it('the job’s ComfyUI work is the user whose request started it', async () => {
    const cookies = signIn('admin', 'bob');
    const owner = m.ownerCtx.comfyOwnerOfRequest(clipRequest({ cookie: cookies.bob! }));
    assert.equal(owner, 'bob');
    await runClipJob(owner, async () => {
      await m.ownerCtx.noteQueuedComfyJob('p-clip-late', COMFY);
      await m.ownerCtx.noteComfyUpload(file('clip-late-in.png', 'input'));
    });
    assert.deepEqual(m.owners.comfyJobOwners('p-clip-late'), ['bob']);
    assert.deepEqual(
      m.owners.comfyFileOwners(file('clip-late-in.png', 'input')).map(r => r.owner),
      ['bob']
    );
  });

  it('sign-in on and no user: nothing is recorded — untraced, never shared', async () => {
    signIn('admin');
    const owner = m.ownerCtx.comfyOwnerOfRequest(clipRequest());
    assert.equal(owner, null);
    await runClipJob(owner, async () => {
      await m.ownerCtx.noteQueuedComfyJob('p-clip-nobody', COMFY);
      await m.ownerCtx.noteComfyUpload(file('clip-nobody-in.png', 'input'));
    });
    assert.deepEqual(m.owners.comfyJobOwners('p-clip-nobody'), []);
    assert.deepEqual(m.owners.comfyFileOwners(file('clip-nobody-in.png', 'input')), []);
  });

  it('every route that starts a clip job passes the request’s owner', () => {
    const apiDir = path.join(process.cwd(), 'src', 'app', 'api');
    const routes = (fs.readdirSync(apiDir, { recursive: true }) as string[])
      .filter(name => name.endsWith('route.ts'))
      .map(name => path.join(apiDir, name))
      .filter(name => fs.readFileSync(name, 'utf8').includes('startClipJob('));
    assert.ok(routes.length >= 11, `clip job routes found: ${routes.length}`);
    for (const route of routes) {
      assert.match(
        fs.readFileSync(route, 'utf8'),
        /comfyOwner: comfyOwnerOfRequest\(request\)/,
        path.relative(process.cwd(), route)
      );
    }
  });
});

describe('the reader: /api/comfyui/view', () => {
  it('sign-in on: the owner is served; another signed-in user gets 404 (GET and HEAD)', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-b', 'bob');
    m.owners.recordComfyJobOutputs('p-b', [file('bob_00001_.png')]);
    files['bob_00001_.png'] = 'bob picture';
    assert.equal((await view('bob_00001_.png', { cookie: cookie.bob! })).status, 200);
    const refused = await view('bob_00001_.png', { cookie: cookie.alice! });
    assert.equal(refused.status, 404, 'the admin too: someone else’s file');
    assert.deepEqual(await refused.json(), { error: 'Not found.' });
    const head = await m.view.HEAD(
      new Request(`http://castcut.test${viewPath('bob_00001_.png')}`, {
        method: 'HEAD',
        headers: { cookie: cookie.alice! },
      })
    );
    assert.equal(head.status, 404);
    // A missing file answers the same 404 as a refused one.
    assert.equal(
      (await m.view.HEAD(
        new Request(`http://castcut.test${viewPath('nothing.png')}`, {
          method: 'HEAD',
          headers: { cookie: cookie.bob! },
        })
      )).status,
      404
    );
    // Sign-in on: no shared cache keeps one user's file.
    const served = await view('bob_00001_.png', { cookie: cookie.bob! });
    assert.match(served.headers.get('cache-control') ?? '', /^private/);
  });

  it('work no one owns (sign-in off before, a scheduled batch) is every user’s', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-shared', '');
    m.owners.recordComfyJobOutputs('p-shared', [file('shared_00001_.png')]);
    files['shared_00001_.png'] = 'shared picture';
    assert.equal((await view('shared_00001_.png', { cookie: cookie.bob! })).status, 200);
  });

  it('untraced: the admin sees it pending; the picture check reads it once; clean clears it', async () => {
    const cookie = signIn('alice', 'bob');
    files['made_in_comfy.png'] = 'an old picture made in ComfyUI';
    assert.equal((await view('made_in_comfy.png', { cookie: cookie.bob! })).status, 404);
    const first = await view('made_in_comfy.png', { cookie: cookie.alice! });
    assert.equal(first.status, 200, 'the administrator owns it');
    assert.equal(first.headers.get('cache-control'), 'private, no-store', 'held: never cached');
    assert.equal(heldState('made_in_comfy.png'), 'pending', 'held from the first open');
    await m.untraced.untracedChecksIdle();
    assert.deepEqual(reads, ['an old picture made in ComfyUI'], 'one read');
    assert.equal(heldState('made_in_comfy.png'), null, 'clean: the hold is off');
    // Opened again: served, not read again, still the admin's only.
    assert.equal((await view('made_in_comfy.png', { cookie: cookie.alice! })).status, 200);
    await m.untraced.untracedChecksIdle();
    assert.equal(reads.length, 1);
    assert.equal((await view('made_in_comfy.png', { cookie: cookie.bob! })).status, 404);
    assert.deepEqual(
      m.owners.comfyFileOwners(file('made_in_comfy.png')).map(r => [r.owner, r.origin]),
      [['@admin', 'untraced']]
    );
  });

  it('untraced and flagged: the gate; a fail withholds it from everyone, the admin too', async () => {
    const cookie = signIn('alice');
    files['flagged.png'] = 'flagged picture';
    readAs = () => 'adult';
    gateReply = { available: true, reply: { answer: 'no', confidence: 90, people: 1 } };
    assert.equal((await view('flagged.png', { cookie: cookie.alice! })).status, 200, 'pending');
    await m.untraced.untracedChecksIdle();
    assert.equal(gateAsks, 1);
    assert.equal(heldState('flagged.png'), 'withheld');
    assert.equal((await view('flagged.png', { cookie: cookie.alice! })).status, 404);
  });

  it('untraced and flagged with no vision model: held (pending) until the gate can run', async () => {
    const cookie = signIn('alice');
    files['flagged2.png'] = 'flagged picture two';
    readAs = () => 'adult';
    await view('flagged2.png', { cookie: cookie.alice! });
    await m.untraced.untracedChecksIdle();
    assert.equal(heldState('flagged2.png'), 'pending');
    assert.equal((await view('flagged2.png', { cookie: cookie.alice! })).status, 200);
  });

  it('the picture check unavailable: stays held, not read again on every open', async () => {
    const cookie = signIn('alice');
    files['unknown.png'] = 'no model here';
    readAs = () => 'unknown';
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await view('unknown.png', { cookie: cookie.alice! })).status, 200);
      await m.untraced.untracedChecksIdle();
    }
    assert.equal(reads.length, 1, 'one read per file and content');
    assert.equal(heldState('unknown.png'), 'pending', 'held from routes out');
    // The held list refuses it on the way out (films, exports): every user's routes.
    assert.equal(m.held.adultHeldIndexForUser('alice').state({ url: viewPath('unknown.png') }), 'pending');
  });

  it('a one-account install: that account is the administrator, whatever its role', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    m.auth.upsertUser({
      id: 'solo',
      username: 'solo',
      password: 'solo-password-long-enough',
      role: 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    const token = m.session.createSessionToken({ userId: 'solo', username: 'solo', role: 'user' });
    files['old.png'] = 'old output';
    assert.equal(
      (await view('old.png', { cookie: `prompt-studio-session=${token}` })).status,
      200
    );
  });

  it('PROMPT_API_TOKEN set: the token (the operator) is served; a signed-in user is still refused', async () => {
    const cookie = signIn('alice', 'bob');
    process.env.PROMPT_API_TOKEN = 'operator-token-0123456789';
    m.owners.recordComfyJobOwner('p-a2', 'alice');
    m.owners.recordComfyJobOutputs('p-a2', [file('alice_00002_.png')]);
    files['alice_00002_.png'] = 'alice picture';
    assert.equal(
      (await view('alice_00002_.png', { authorization: 'Bearer operator-token-0123456789' }))
        .status,
      200
    );
    assert.equal((await view('alice_00002_.png', { cookie: cookie.bob! })).status, 404);
    assert.equal((await view('alice_00002_.png', { cookie: cookie.alice! })).status, 200);
  });

  it('sign-in off: the local user is served everything; an untraced file is still checked', async () => {
    files['local.png'] = 'a local picture';
    const response = await view('local.png');
    assert.equal(response.status, 200);
    assert.equal(heldState('local.png'), 'pending');
    await m.untraced.untracedChecksIdle();
    assert.deepEqual(reads, ['a local picture']);
    assert.equal(heldState('local.png'), null);
  });

  it('the owner record can’t be read: the file is treated as untraced — held and checked', async () => {
    files['no_owner_table.png'] = 'a picture whose owner can’t be looked up';
    m.db.getStudioDb().exec('DROP TABLE comfy_owned_files');
    const errors = console.warn;
    console.warn = () => {};
    try {
      // Sign-in off: the one local user is still served it, but held from the first open.
      assert.equal((await view('no_owner_table.png')).status, 200);
    } finally {
      console.warn = errors;
    }
    assert.equal(heldState('no_owner_table.png'), 'pending', 'held from the first open');
    await m.untraced.untracedChecksIdle();
    assert.deepEqual(reads, ['a picture whose owner can’t be looked up'], 'and read');
  });

  it('an untraced file whose hold can’t be written is not served (503), and the failure is counted', async () => {
    files['unholdable.png'] = 'a picture whose hold fails';
    const db = m.db.getStudioDb();
    db.exec(`CREATE TRIGGER no_hold_insert BEFORE INSERT ON kv WHEN NEW.key = 'adult-held-register'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;
      CREATE TRIGGER no_hold_update BEFORE UPDATE ON kv WHEN NEW.key = 'adult-held-register'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    const before = m.untraced.untracedHoldFailureCount();
    const errors = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
    try {
      const response = await view('unholdable.png');
      assert.equal(response.status, 503);
      assert.match(((await response.json()) as { error: string }).error, /could not be started or recorded/);
    } finally {
      console.error = errors;
    }
    assert.equal(m.untraced.untracedHoldFailureCount(), before + 1);
    assert.ok(logged.some(line => /could not be recorded/.test(line)), 'logged');
    assert.deepEqual(reads, [], 'nothing queued on a hold that isn’t there');
    // Once the hold can be written, it is served (held) as usual.
    db.exec('DROP TRIGGER no_hold_insert; DROP TRIGGER no_hold_update;');
    m.held.resetAdultHeldRegisterCache();
    assert.equal((await view('unholdable.png')).status, 200);
    assert.equal(heldState('unholdable.png'), 'pending');
  });

  it('the picture model switched off (CASTCUT_NUDITY_CLASSIFIER=off): every read unknown, so the gate decides; the owner rule stays', async () => {
    process.env.CASTCUT_NUDITY_CLASSIFIER = 'off';
    // What the classifier answers with its model off (nudity-classifier.ts): no read.
    readAs = () => 'unknown';
    const cookie = signIn('alice', 'bob');
    files['off.png'] = 'unchecked';
    // No vision model: held for the administrator, never cleared on a read that didn't happen.
    assert.equal((await view('off.png', { cookie: cookie.alice! })).status, 200);
    await m.untraced.untracedChecksIdle();
    assert.equal(heldState('off.png'), 'pending');
    assert.equal(gateAsks, 1);
    assert.equal((await view('off.png', { cookie: cookie.bob! })).status, 404);
    // The gate can run and passes it (everyone in it clearly an adult): the hold comes off;
    // still the administrator's only.
    gateReply = { available: true, reply: { answer: 'yes', confidence: 90, people: 1 } };
    files['off2.png'] = 'unchecked too';
    assert.equal((await view('off2.png', { cookie: cookie.alice! })).status, 200);
    await m.untraced.untracedChecksIdle();
    assert.equal(heldState('off2.png'), null);
    assert.equal((await view('off2.png', { cookie: cookie.bob! })).status, 404);
  });

  it('another user’s job still in flight: a file it may have written is no one else’s to open, the admin’s neither (2026-12-14)', async () => {
    const cookie = signIn('alice', 'bob');
    // Bob's job is rendering: its picture is on disk, its history not written yet.
    m.owners.recordComfyJobOwner('p-run', 'bob', { comfyUrl: COMFY });
    running = ['p-run'];
    files['Castcut_00007_.png'] = 'a take before its check';
    const early = await view('Castcut_00007_.png', { cookie: cookie.alice! });
    assert.equal(early.status, 404, 'the administrator: not the untraced default');
    assert.deepEqual(
      m.owners.comfyFileOwners(file('Castcut_00007_.png')),
      [],
      'not recorded as untraced'
    );
    // Its history now lists it: traced to Bob — still not the administrator's.
    history['p-run'] = {
      status: { status_str: 'success', completed: true },
      outputs: { '9': { images: [file('Castcut_00007_.png')] } },
    };
    m.access.resetComfyFileAccessMemo();
    assert.equal((await view('Castcut_00007_.png', { cookie: cookie.alice! })).status, 404);
    assert.deepEqual(
      m.owners.comfyFileOwners(file('Castcut_00007_.png')).map(row => row.owner),
      ['bob']
    );
    assert.equal((await view('Castcut_00007_.png', { cookie: cookie.bob! })).status, 200);
  });

  it('an input no one is recorded for (a voice kept earlier) is the administrator’s while a job renders too: jobs write no inputs', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-run', 'alice', { comfyUrl: COMFY });
    running = ['p-run'];
    const voice = { filename: 'castcut-voice-kept.wav', subfolder: '', type: 'input' };
    const may = (id: string, ref: typeof voice) =>
      m.access.comfyFileReadableBy({ kind: 'user', id }, ref, { comfyUrl: COMFY });
    assert.equal(await may('bob', voice), false, 'another account: still refused');
    assert.equal(await may('alice', voice), true);
    // An output or a temp file may be the running job's: no one's yet, as before.
    assert.equal(await may('alice', { ...voice, filename: 'new.png', type: 'output' }), false);
    assert.equal(await may('alice', { ...voice, filename: 'new.png', type: 'temp' }), false);
    // And no name that leads out of the inputs folder.
    assert.equal(await may('alice', { ...voice, filename: 'new.png [output]' }), false);
    assert.ok(cookie.alice);
  });

  it('a job that failed in ComfyUI stops counting as in flight; an engine address the server isn’t set up with is never asked', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-failed', 'bob', { comfyUrl: COMFY });
    history['p-failed'] = { status: { status_str: 'error', completed: false }, outputs: {} };
    m.owners.recordComfyJobOwner('p-elsewhere', 'bob', { comfyUrl: 'http://10.9.9.9:8188' });
    files['made_in_comfy_2.png'] = 'an old picture made in ComfyUI';
    // The failed job settles on this look-up; the other is never asked.
    await view('made_in_comfy_2.png', { cookie: cookie.alice! });
    assert.ok(!asked.some(call => call.includes('p-elsewhere')), 'not asked');
    assert.deepEqual(
      m.owners.comfyJobsInFlight().map(job => job.promptId),
      ['p-elsewhere']
    );
  });

  it('only a job on the same ComfyUI counts; one ComfyUI no longer has (lost, never run) settles', async () => {
    const cookie = signIn('alice', 'bob');
    // Rendering on another ComfyUI: can't have written this one's file.
    m.owners.recordComfyJobOwner('p-there', 'bob', { comfyUrl: 'http://127.0.0.1:8189' });
    // On this one, but neither in its history nor its queue: gone.
    m.owners.recordComfyJobOwner('p-lost', 'bob', { comfyUrl: COMFY });
    files['made_in_comfy_3.png'] = 'an old picture made in ComfyUI';
    assert.equal((await view('made_in_comfy_3.png', { cookie: cookie.alice! })).status, 200);
    assert.deepEqual(
      m.owners.comfyJobsInFlight().map(job => job.promptId),
      ['p-there'],
      'the lost one settled; the other ComfyUI’s left alone'
    );
  });

  it('the same ComfyUI under another name (localhost, upper case) still counts; a job with no address is never called gone', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-alias', 'bob', { comfyUrl: 'http://LOCALHOST:8188/' });
    running = ['p-alias'];
    files['Castcut_00011_.png'] = 'a take before its check';
    assert.equal((await view('Castcut_00011_.png', { cookie: cookie.alice! })).status, 404);
    // Gone from the queue but recorded with no address: it may be on another engine — kept.
    resetStores();
    signIn('alice', 'bob');
    running = [];
    m.owners.recordComfyJobOwner('p-nowhere', 'bob');
    m.access.resetComfyFileAccessMemo();
    assert.equal((await view('Castcut_00011_.png', { cookie: cookie.alice! })).status, 404);
    assert.deepEqual(
      m.owners.comfyJobsInFlight().map(job => job.promptId),
      ['p-nowhere']
    );
  });

  it('the administrator’s own lost job doesn’t keep them from an untraced file', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-mine-lost', 'alice', { comfyUrl: COMFY });
    files['made_in_comfy_4.png'] = 'an old picture made in ComfyUI';
    assert.equal((await view('made_in_comfy_4.png', { cookie: cookie.alice! })).status, 200);
  });

  it('a server run’s job whose owner record is missing: still no one else’s while it renders', async () => {
    const cookie = signIn('alice', 'bob');
    const watch = await import('../sqlite/run-watch-jobs');
    watch.markJobSeen('p-ownerless', { runId: 'run-1', sceneId: 's1', comfyUrl: COMFY });
    running = ['p-ownerless'];
    files['Castcut_00008_.png'] = 'a take before its check';
    assert.equal((await view('Castcut_00008_.png', { cookie: cookie.alice! })).status, 404);
    // Landed: a file still no one can be traced to is the administrator's, held and checked.
    watch.markJobLanded('p-ownerless', { status: 'completed' });
    assert.equal((await view('Castcut_00008_.png', { cookie: cookie.alice! })).status, 200);
    assert.equal(heldState('Castcut_00008_.png'), 'pending');
  });

  it('a run’s take held under its owner: the administrator is refused it, its owner record missing or not', async () => {
    const cookie = signIn('alice', 'bob');
    const { serverTakeHold } = await import('../day/run-clip-adult-server');
    // No owner record, landed: untraced (the administrator's) — but held under Bob until its check.
    files['Castcut_00009_.png'] = 'a take at its check';
    serverTakeHold('bob', { promptId: 'p-9', imageUrl: viewPath('Castcut_00009_.png') }, 'pending');
    assert.equal((await view('Castcut_00009_.png', { cookie: cookie.alice! })).status, 404);
    // Traced to Bob: Bob sees his own pending take; the administrator still not.
    m.owners.recordComfyJobOwner('p-10', 'bob');
    m.owners.recordComfyJobOutputs('p-10', [file('Castcut_00010_.png')]);
    files['Castcut_00010_.png'] = 'another take at its check';
    serverTakeHold('bob', { promptId: 'p-10', imageUrl: viewPath('Castcut_00010_.png') }, 'pending');
    assert.equal((await view('Castcut_00010_.png', { cookie: cookie.alice! })).status, 404);
    assert.equal((await view('Castcut_00010_.png', { cookie: cookie.bob! })).status, 200);
    // Passed: let go — its owner's as any take.
    serverTakeHold('bob', { promptId: 'p-10', imageUrl: viewPath('Castcut_00010_.png') }, null);
    assert.equal((await view('Castcut_00010_.png', { cookie: cookie.bob! })).status, 200);
  });

  it('a preview opened before its job’s status was read: traced through the asker’s own job', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-fresh', 'bob', { comfyUrl: COMFY });
    history['p-fresh'] = {
      status: { status_str: 'success', completed: true },
      outputs: { '3': { images: [file('fresh_00001_.png')] } },
    };
    files['fresh_00001_.png'] = 'fresh';
    assert.equal((await view('fresh_00001_.png', { cookie: cookie.bob! })).status, 200);
    assert.deepEqual(m.owners.comfyFileOwners(file('fresh_00001_.png')).map(r => r.owner), [
      'bob',
    ]);
    assert.equal(heldState('fresh_00001_.png'), null, 'traced: not an unknown source');
    assert.equal((await view('fresh_00001_.png', { cookie: cookie.alice! })).status, 404);
  });

  it('never lists ComfyUI’s folders: only the file asked for, and the asker’s own jobs', async () => {
    const cookie = signIn('alice', 'bob');
    const readdirs: string[] = [];
    const realSync = fs.readdirSync.bind(fs) as (...args: unknown[]) => unknown;
    const realAsync = fs.promises.readdir.bind(fs.promises) as (...args: unknown[]) => unknown;
    const sync = mock.method(fs, 'readdirSync', ((dir: fs.PathLike, ...rest: unknown[]) => {
      readdirs.push(String(dir));
      return realSync(dir, ...rest);
    }) as never);
    const promised = mock.method(fs.promises, 'readdir', (async (
      dir: fs.PathLike,
      ...rest: unknown[]
    ) => {
      readdirs.push(String(dir));
      return realAsync(dir, ...rest);
    }) as never);
    try {
      files['a.png'] = 'a';
      files['b.png'] = 'b';
      await view('a.png', { cookie: cookie.alice! });
      await view('b.png', { cookie: cookie.bob! });
      await m.untraced.untracedChecksIdle();
    } finally {
      sync.mock.restore();
      promised.mock.restore();
    }
    assert.deepEqual(
      readdirs.filter(dir => /input|output|comfy/i.test(dir)),
      [],
      'no folder of ComfyUI’s is listed'
    );
    for (const call of asked) {
      assert.match(call, /^(GET|HEAD) \/(view|history\/[^/]+)$/, `asked ComfyUI only for files: ${call}`);
    }
  });
});

describe('job history (the Gallery’s import of ComfyUI jobs)', () => {
  it('each user sees their jobs; the administrator also the ones no one could be traced to', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-bob', 'bob');
    m.owners.recordComfyJobOwner('p-alice', 'alice');
    const done = (name: string) => ({
      status: { status_str: 'success', completed: true },
      outputs: { '3': { images: [file(name)] } },
      prompt: [1, 'x', {}],
    });
    history['p-bob'] = done('bob.png');
    history['p-alice'] = done('alice.png');
    history['p-comfy'] = done('comfy.png');
    const list = async (who: string) => {
      const response = await m.history.GET(
        new Request(`http://castcut.test/api/comfyui/history?limit=40`, {
          headers: { cookie: cookie[who]! },
        })
      );
      const body = (await response.json()) as { items: Array<{ promptId: string }> };
      return body.items.map(item => item.promptId).sort();
    };
    assert.deepEqual(await list('bob'), ['p-bob']);
    assert.deepEqual(await list('alice'), ['p-alice', 'p-comfy']);
  });

  it('pruning history: a user deletes only the jobs they may see', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-bob', 'bob');
    m.owners.recordComfyJobOwner('p-alice', 'alice');
    const base = globalThis.fetch;
    const deleted: unknown[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === '/history' && init?.method === 'POST') {
        deleted.push(JSON.parse(String(init.body)));
        return Response.json({});
      }
      return base(input, init);
    }) as typeof fetch;
    const prune = (who: string, ids: string[]) =>
      m.history.POST(
        new Request('http://castcut.test/api/comfyui/history', {
          method: 'POST',
          headers: { cookie: cookie[who]!, 'content-type': 'application/json' },
          body: JSON.stringify({ promptIds: ids }),
        })
      );
    // Bob names Alice's job and one no one could be traced to: nothing of theirs goes.
    assert.equal((await prune('bob', ['p-alice', 'p-comfy'])).status, 400);
    assert.deepEqual(deleted, []);
    // His own, among them: only his.
    await prune('bob', ['p-alice', 'p-bob']);
    assert.deepEqual(deleted, [{ delete: ['p-bob'] }]);
  });

  it('a job’s workflow: someone else’s is "not found"; the owner’s is answered', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-alice-graph', 'alice');
    const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
    recordSubmittedGraph({
      promptId: 'p-alice-graph',
      comfyUrl: COMFY,
      model: 'm',
      graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'alice words' } } },
      now: 1,
    });
    const { GET } = await import('../../app/api/comfyui/history/workflow/route');
    const ask = (who: string) =>
      GET(
        new Request('http://castcut.test/api/comfyui/history/workflow?promptId=p-alice-graph', {
          headers: { cookie: cookie[who]! },
        })
      );
    assert.equal((await ask('bob')).status, 404);
    const own = await ask('alice');
    assert.equal(own.status, 200);
    assert.match(await own.text(), /alice words/);
  });

  it('one job by id (/api/comfyui/jobs?promptId): someone else’s is "not found"', async () => {
    const cookie = signIn('alice', 'bob');
    m.owners.recordComfyJobOwner('p-alice-job', 'alice');
    history['p-alice-job'] = {
      status: { status_str: 'success', completed: true },
      outputs: { '3': { images: [file('alice-job.png')] } },
      prompt: [1, 'x', {}],
    };
    const { GET } = await import('../../app/api/comfyui/jobs/route');
    const ask = (who: string) =>
      GET(
        new Request('http://castcut.test/api/comfyui/jobs?promptId=p-alice-job', {
          headers: { cookie: cookie[who]! },
        })
      );
    assert.equal((await ask('bob')).status, 404);
    const own = await ask('alice');
    assert.equal(own.status, 200);
    assert.equal(((await own.json()) as { found?: boolean }).found, true);
  });
});
