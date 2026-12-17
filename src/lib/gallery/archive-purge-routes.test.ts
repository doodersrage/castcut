/**
 * Archive & purge, from the page to the server and back: the page's own code against the real start
 * route, job, status route and download route. Only a take whose every picture is in the ZIP is
 * removed; the others stay, and the page says how many and why. With sign-in off and on.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

/** The stand-in engine's files, by `subfolder/filename`. One not here can't be read. */
let engineFiles: Record<string, string> = {};

type Modules = {
  db: typeof import('../sqlite/studio-db');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('./adult-seal-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  media: typeof import('./media-store');
  job: typeof import('./archive-job');
  client: typeof import('./archive-purge');
  describeEntry: typeof import('./archive-job-client');
  start: typeof import('../../app/api/gallery/archive/route');
  status: typeof import('../../app/api/gallery/archive/[jobId]/route');
  download: typeof import('../../app/api/gallery/archive/[jobId]/download/route');
  complete: typeof import('../../app/api/gallery/archive/[jobId]/complete/route');
};
let m: Modules;

before(async () => {
  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  mock.module('../engine/output-fetch', {
    namedExports: {
      fetchEngineOutputBuffer: async (input: { filename: string; subfolder: string }) => {
        const bytes = engineFiles[`${input.subfolder}/${input.filename}`];
        return bytes === undefined ? null : { buffer: Buffer.from(bytes) };
      },
    },
  });
  m = {
    db: await import('../sqlite/studio-db'),
    held: await import('../sqlite/adult-held'),
    seal: await import('./adult-seal-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    media: await import('./media-store'),
    job: await import('./archive-job'),
    client: await import('./archive-purge'),
    describeEntry: await import('./archive-job-client'),
    start: await import('../../app/api/gallery/archive/route'),
    status: await import('../../app/api/gallery/archive/[jobId]/route'),
    download: await import('../../app/api/gallery/archive/[jobId]/download/route'),
    complete: await import('../../app/api/gallery/archive/[jobId]/complete/route'),
  };
});

const ENV_KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'PROMPT_SESSION_SECRET'] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
const realSessionStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
const tabStorage = new Map<string, string>();
let tempDir = '';
let cookies: Record<string, string> = {};
/** Who the page is signed in as. */
let cookie: string | undefined;

function resetStores() {
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  m.auth.invalidateAuthStoreCache();
}

function request(url: string, init: RequestInit = {}, as = cookie): Request {
  const headers = new Headers(init.headers);
  if (as) headers.set('cookie', as);
  return new Request(`http://castcut.test${url}`, { method: init.method, body: init.body, headers });
}

/** The page's fetch, answered by the real routes. */
async function route(url: string, init: RequestInit = {}, as = cookie): Promise<Response> {
  const req = request(url, init, as);
  if (url === '/api/gallery/archive') {
    return req.method === 'POST' ? m.start.POST(req) : m.start.GET(req);
  }
  const [, jobId, action] = /^\/api\/gallery\/archive\/([^/]+)(?:\/(\w+))?$/.exec(url) ?? [];
  assert.ok(jobId, `an archive route: ${url}`);
  const context = { params: Promise.resolve({ jobId }) };
  if (action === 'download') return m.download.GET(req, context);
  if (action === 'complete') return m.complete.POST(req, context);
  return m.status.GET(req, context);
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-archive-routes-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  process.env.PROMPT_AUTH_ENABLED = 'false';
  engineFiles = {};
  cookies = {};
  cookie = undefined;
  tabStorage.clear();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => tabStorage.get(key) ?? null,
      setItem: (key: string, value: string) => void tabStorage.set(key, value),
      removeItem: (key: string) => void tabStorage.delete(key),
    },
  });
  globalThis.fetch = ((url: string, init?: RequestInit) => route(url, init)) as typeof fetch;
  resetStores();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetStores();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  if (realSessionStorage) Object.defineProperty(globalThis, 'sessionStorage', realSessionStorage);
  else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

function signIn(...names: string[]) {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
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
}

const picture = (filename: string, subfolder = '') => ({ filename, subfolder, type: 'output' });

/** A finished take whose pictures the engine has. */
function take(id: string, over: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry {
  const entry: ComfyGalleryEntry = {
    id,
    promptId: `job-${id}`,
    queuedAt: 1,
    prompt: 'a lighthouse at dusk',
    status: 'completed',
    comfyUrl: 'http://127.0.0.1:1',
    images: [picture(`${id}.png`)],
    ...over,
  };
  for (const image of entry.images ?? []) {
    engineFiles[`${image.subfolder}/${image.filename}`] = `bytes of ${image.subfolder}/${image.filename}`;
  }
  return entry;
}

const unreadable = (filename: string) => void delete engineFiles[`/${filename}`];

const ZIPS = () => {
  const root = path.join(tempDir, 'gallery-archive-jobs');
  return fs.readdirSync(root).map(id => fs.readFileSync(path.join(root, id, 'archive.zip'), 'latin1'));
};

/** Saves the ZIP, as the browser does. */
async function saveZip(jobId: string): Promise<void> {
  const response = await route(`/api/gallery/archive/${jobId}/download`);
  assert.equal(response.status, 200);
  await response.arrayBuffer();
}

/** Press Archive & purge with these takes in the Gallery. */
async function press(entries: ComfyGalleryEntry[]) {
  const removed: string[] = [];
  const result = await m.client.archiveThenPurgeGalleryEntries(entries, {
    removeEntries: ids => void removed.push(...ids),
    characters: [],
    downloadArchive: saveZip,
  });
  return { removed, result };
}

async function startJob(entries: ComfyGalleryEntry[]): Promise<string> {
  const response = await route('/api/gallery/archive', {
    method: 'POST',
    body: JSON.stringify({ entries: entries.map(m.describeEntry.toArchiveEntryDescriptor) }),
  });
  assert.equal(response.status, 200);
  return ((await response.json()) as { jobId: string }).jobId;
}

async function settled(jobId: string) {
  for (let i = 0; i < 1000; i += 1) {
    const job = m.job.readGalleryArchiveJob(jobId);
    if (job?.status === 'ready' || job?.status === 'error') return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('the job settled');
}

type Status = { purgeIds?: string[]; leftOutIds?: string[]; leftOutMessage?: string; status: string };
const statusOf = async (jobId: string) =>
  (await (await route(`/api/gallery/archive/${jobId}`)).json()) as Status;

for (const signedIn of [false, true]) {
  describe(`Archive & purge through the routes (sign-in ${signedIn ? 'on' : 'off'})`, () => {
    const owner = signedIn ? 'alice' : null;
    beforeEach(() => {
      if (!signedIn) return;
      signIn('admin', 'alice', 'bob');
      cookie = cookies.alice;
    });

    it('a take with every picture in the ZIP is removed, and the status names it', async () => {
      const { removed, result } = await press([
        take('one'),
        take('two', { images: [picture('two-a.png'), picture('two-b.png')] }),
      ]);
      assert.deepEqual(removed, ['one', 'two']);
      assert.equal(result.purged, 2);
      assert.equal(result.kept, 0);
      assert.doesNotMatch(result.message, /kept in the Gallery|didn’t confirm|favorites/);

      const jobId = await startJob([take('three')]);
      await settled(jobId);
      assert.deepEqual((await statusOf(jobId)).purgeIds, ['three']);
    });

    it('a take with a picture that couldn’t be read stays', async () => {
      const partly = take('partly', { images: [picture('p-a.png'), picture('p-b.png')] });
      unreadable('p-b.png');
      const { removed, result } = await press([take('whole'), partly]);
      assert.deepEqual(removed, ['whole']);
      assert.equal(result.kept, 1);
      assert.match(
        result.message,
        /1 take kept in the Gallery: not all of its pictures are in the ZIP\.$/
      );
    });

    it('a take with no job id stays', async () => {
      const { removed, result } = await press([take('whole'), take('nojob', { promptId: '' })]);
      assert.deepEqual(removed, ['whole']);
      assert.match(
        result.message,
        /1 take kept in the Gallery: the app has no record of the job that made it, so it can’t go in the ZIP\.$/
      );
    });

    it('only takes with no job id: nothing is removed, and it says why', async () => {
      const removed: string[] = [];
      await assert.rejects(
        m.client.archiveThenPurgeGalleryEntries(
          [take('n1', { promptId: '' }), take('n2', { promptId: '' })],
          { removeEntries: ids => void removed.push(...ids), characters: [], downloadArchive: saveZip }
        ),
        /^Error: 2 takes kept in the Gallery: the app has no record of the jobs that made them, so they can’t go in the ZIP\.$/
      );
      assert.deepEqual(removed, []);
    });

    it('a take with a kept picture the page didn’t list stays', async () => {
      m.media.persistGalleryOriginalFile({
        userId: owner,
        entryId: 'more',
        index: 1,
        buffer: Buffer.from('the second picture'),
      });
      const { removed, result } = await press([take('whole'), take('more')]);
      assert.deepEqual(removed, ['whole']);
      assert.match(result.message, /1 take kept in the Gallery: not all of its pictures/);
    });

    it('a take with pictures that isn’t marked completed stays; one with none goes', async () => {
      const { removed, result } = await press([
        take('whole'),
        take('failed', { status: 'error' }),
        take('empty', { status: 'error', images: [] }),
      ]);
      assert.deepEqual(removed, ['whole', 'empty']);
      assert.equal(result.kept, 1);
    });

    it('two pictures with the same name are both in the ZIP', async () => {
      const { removed } = await press([
        take('twins', { images: [picture('same.png', 'day'), picture('same.png', 'night')] }),
      ]);
      const [zip] = ZIPS();
      assert.ok(zip?.includes('bytes of day/same.png'), 'the first');
      assert.ok(zip?.includes('bytes of night/same.png'), 'the second');
      assert.deepEqual(removed, ['twins']);
    });

    it('a kept picture with dots in its name is in the ZIP', async () => {
      const entry = take('dots', {
        images: [picture('a..b.png')],
        durableOriginalPath: 'gallery-media/x/dots/original',
      });
      m.media.persistGalleryOriginalFile({
        userId: owner,
        entryId: 'dots',
        buffer: Buffer.from('the dotted picture'),
      });
      const { removed } = await press([entry]);
      assert.ok(ZIPS()[0]?.includes('the dotted picture'));
      assert.deepEqual(removed, ['dots']);
    });

    it('a take the start route leaves out stays, and is said', async () => {
      const entries = [take('whole'), take('withheld')];
      m.held.recordAdultHeldFile(
        owner,
        'withheld',
        { file: picture('withheld.png'), promptId: 'job-withheld' },
        'withheld'
      );
      m.held.resetAdultHeldRegisterCache();
      m.seal.resetAdultSealCaches();
      const { removed, result } = await press(entries);
      assert.deepEqual(removed, ['whole']);
      assert.equal(result.kept, 1);
      assert.match(result.message, /1 withheld picture left out/);
      assert.doesNotMatch(result.message, /didn’t confirm/);
    });

    it('carried on after a reload: what isn’t all in the ZIP stays', async () => {
      const partly = take('partly', { images: [picture('p-a.png'), picture('p-b.png')] });
      unreadable('p-b.png');
      const entries = [take('whole'), partly, take('nojob', { promptId: '' })];
      const ids = entries.map(entry => entry.id);
      // The page as it was when it was reloaded: the job started, every take on its list.
      const jobId = await startJob(entries);
      m.client.writePendingArchivePurge({
        jobId,
        purgeIds: ids,
        keptCount: 0,
        downloadName: 'zip',
        startedAt: Date.now(),
      });
      const removed: string[] = [];
      const result = await m.client.resumePendingArchivePurge({
        removeEntries: gone => void removed.push(...gone),
        remainingEntryIds: ids,
        downloadArchive: saveZip,
      });
      assert.deepEqual(removed, ['whole']);
      assert.equal(result?.kept, 2);
      assert.match(result?.message ?? '', /no record of the job/);
      assert.match(result?.message ?? '', /not all of its pictures are in the ZIP/);
      assert.equal(m.client.readPendingArchivePurge(), null);
    });

    it('carried on from the server’s latest job (another tab): the same', async () => {
      const partly = take('partly', { images: [picture('p-a.png'), picture('p-b.png')] });
      unreadable('p-b.png');
      await settled(await startJob([take('whole'), partly]));
      const body = (await (await route('/api/gallery/archive')).json()) as {
        pending: { purgeIds: string[] };
      };
      assert.deepEqual(body.pending.purgeIds, ['whole']);
      const removed: string[] = [];
      const result = await m.client.resumePendingArchivePurge({
        removeEntries: gone => void removed.push(...gone),
        remainingEntryIds: ['whole', 'partly'],
        skipDownload: true,
      });
      assert.deepEqual(removed, ['whole']);
      assert.equal(result?.kept, 1);
      assert.match(
        result?.message ?? '',
        /then purged 1; 1 kept\. 1 take kept in the Gallery: not all of its pictures are in the ZIP\.$/
      );
    });

    it('a ZIP an earlier version made, never checked for this: nothing is removed', async () => {
      const id = 'earlier-version-job';
      const dir = path.join(tempDir, 'gallery-archive-jobs', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'archive.zip'), 'zip');
      fs.writeFileSync(
        path.join(dir, 'job.json'),
        JSON.stringify({
          id,
          ownerId: owner ?? '_global',
          status: 'ready',
          phase: 'ready',
          progress: 1,
          processed: 2,
          total: 2,
          imageCount: 2,
          message: 'Ready',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          downloadName: 'zip',
          purgeEntryIds: ['a', 'b'],
        })
      );
      const removed: string[] = [];
      const result = await m.client.resumePendingArchivePurge({
        removeEntries: gone => void removed.push(...gone),
        remainingEntryIds: ['a', 'b'],
        skipDownload: true,
      });
      assert.deepEqual(removed, []);
      assert.match(result?.message ?? '', /2 kept: the server didn’t confirm they are all in the ZIP\.$/);
    });
  });
}

describe('the status route’s list is the owner’s (sign-in on)', () => {
  it('another account gets 404, signed out 401, and neither is told a take', async () => {
    signIn('admin', 'alice', 'bob');
    cookie = cookies.alice;
    const jobId = await startJob([take('hers')]);
    await settled(jobId);
    assert.deepEqual((await statusOf(jobId)).purgeIds, ['hers']);
    for (const [as, code] of [
      [cookies.bob, 404],
      ['', 401],
    ] as const) {
      const response = await route(`/api/gallery/archive/${jobId}`, {}, as);
      assert.equal(response.status, code);
      assert.doesNotMatch(await response.text(), /hers|purgeIds/);
    }
  });
});
