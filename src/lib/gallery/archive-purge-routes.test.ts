/**
 * Archive & purge, from the page to the server and back: the page's own code against the real start
 * route, job, status route and download route. Only a take whose every picture is in the ZIP is
 * removed; the others stay, and the page says how many and why. With sign-in off and on.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { adultFileKey } from './adult-check';
import { stillPassed } from '../adult/clean-stills-harness';

/** The stand-in engine's files, by `subfolder/filename`. One not here can't be read. */
let engineFiles: Record<string, string> = {};
let engineAway = false;

const COMFY = 'http://127.0.0.1:8188';
/** ComfyUI's own answer for one of them, as a finished ZIP's pictures are asked about. */
async function engineView(url: string): Promise<Response> {
  if (engineAway) throw new TypeError('fetch failed');
  const at = new URL(url);
  const name = `${at.searchParams.get('subfolder') ?? ''}/${at.searchParams.get('filename')}`;
  const bytes = at.pathname === '/view' ? engineFiles[name] : undefined;
  return bytes === undefined
    ? new Response('', { status: 404 })
    : new Response(bytes, { headers: { 'content-type': 'image/png' } });
}

type Modules = {
  db: typeof import('../sqlite/studio-db');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('./adult-seal-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  media: typeof import('./media-store');
  owners: typeof import('../sqlite/comfy-file-owners');
  gallery: typeof import('../sqlite/gallery');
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
    owners: await import('../sqlite/comfy-file-owners'),
    gallery: await import('../sqlite/gallery'),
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
async function route(address: string, init: RequestInit = {}, as = cookie): Promise<Response> {
  const req = request(address, init, as);
  const [url = ''] = address.split('?');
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
  engineAway = false;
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
  globalThis.fetch = ((url: string | URL, init?: RequestInit) =>
    String(url).startsWith(COMFY) ? engineView(String(url)) : route(String(url), init)) as typeof fetch;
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

const sha256Of = (bytes: string) => createHash('sha256').update(Buffer.from(bytes)).digest('hex');
const pageOwner = () => (cookie && cookie === cookies.alice ? 'alice' : '');

/** The engine has this picture, of a job on record, and it passed its check. */
function engineHas(image: { filename: string; subfolder: string }, promptId: string, bytes: string) {
  engineFiles[`${image.subfolder}/${image.filename}`] = bytes;
  const file = { ...image, type: 'output' };
  m.owners.recordComfyFileOwner(file, pageOwner(), 'output', { promptId });
  stillPassed(m.owners, adultFileKey(file)!, sha256Of(bytes));
}

/** A finished take in the Gallery whose pictures the engine has. */
function take(id: string, over: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry {
  const entry: ComfyGalleryEntry = {
    id,
    promptId: `job-${id}`,
    queuedAt: 1,
    prompt: 'a lighthouse at dusk',
    status: 'completed',
    comfyUrl: COMFY,
    images: [picture(`${id}.png`)],
    ...over,
  };
  for (const image of entry.images ?? []) {
    const { filename = '', subfolder = '' } = image;
    engineHas({ filename, subfolder }, entry.promptId, `bytes of ${subfolder}/${filename}`);
  }
  if (entry.promptId) m.gallery.upsertGalleryEntries(pageOwner(), [entry]);
  return entry;
}

/** The server's own copy of its first picture, of a render the app knows the maker of. */
function keepPicture(owner: string | null, entry: ComfyGalleryEntry, bytes: string) {
  m.media.persistGalleryOriginalFile({
    userId: owner,
    entryId: entry.id,
    buffer: Buffer.from(bytes),
  });
  m.gallery.upsertGalleryEntries(owner ?? '', [entry]);
  m.owners.recordComfyFileOwner(entry.images![0]!, owner ?? '', 'output');
  // P3 item 5: a job's output gets the server's picture check before it first leaves. These
  // tests are about what the ZIP carries: that check stands in as already passed for the kept
  // copy's own bytes (checked as its source file).
  stillPassed(m.owners, adultFileKey(entry.images![0]!)!,     createHash('sha256').update(Buffer.from(bytes)).digest('hex'), 'its own picture check passed');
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

/** The Gallery unchanged since, and the ZIP saved. */
const unchanged = (entries: ComfyGalleryEntry[]) => ({
  readCurrent: () => ({ entries, characters: [] }),
  confirmSaved: async () => true,
});

/** Press Archive & purge with these takes in the Gallery. */
async function press(entries: ComfyGalleryEntry[]) {
  const removed: string[] = [];
  const result = await m.client.archiveThenPurgeGalleryEntries(entries, {
    ...unchanged(entries),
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
          {
            ...unchanged([]),
            removeEntries: ids => void removed.push(...ids),
            characters: [],
            downloadArchive: saveZip,
          }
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
      // Its own check already passed (else it waits for that, said as waiting).
      const { adultFileKey } = await import('./adult-check');
      const { sha256Hex } = await import('./adult-seal-server');
      const subfolder = `gallery-media/${owner || '_global'}/more`;
      stillPassed(
        m.owners,
        adultFileKey({ filename: 'original-1.png', subfolder, type: 'kept' })!,
        sha256Hex(Buffer.from('the second picture'))
      );
      const more = take('more');
      m.gallery.upsertGalleryEntries(owner ?? '', [more]);
      const { removed, result } = await press([take('whole'), more]);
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
      keepPicture(owner, entry, 'the dotted picture');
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
        ...unchanged(entries),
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
      const entries = [take('whole'), partly];
      await settled(await startJob(entries));
      const body = (await (await route('/api/gallery/archive')).json()) as {
        pending: { purgeIds: string[] };
      };
      assert.deepEqual(body.pending.purgeIds, ['whole']);
      const removed: string[] = [];
      const result = await m.client.resumePendingArchivePurge({
        ...unchanged(entries),
        removeEntries: gone => void removed.push(...gone),
        remainingEntryIds: ['whole', 'partly'],
        downloadArchive: saveZip,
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
          status: 'downloaded',
          phase: 'downloaded',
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
        ...unchanged([take('a'), take('b')]),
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

/** What the browser does with the ZIP when the page clicks its link. */
type Browser = (response: Response) => Promise<void>;
const saves: Browser = async response => void (await response.arrayBuffer());
/** Takes the first part, then gives up. */
const breaksOff: Browser = async response => {
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
};

for (const signedIn of [false, true]) {
describe(`what happens after the ZIP is made: the page’s own download, question and last look (sign-in ${signedIn ? 'on' : 'off'})`, () => {
  const owner = signedIn ? 'alice' : null;
  const realDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let browser: Browser;
  let downloads: Promise<void>[] = [];
  /** The takes in the Gallery now, and what was asked and removed. */
  let gallery: ComfyGalleryEntry[] = [];
  let removed: string[] = [];
  let asked: { title: string; body: string; confirmLabel: string; cancelLabel: string }[] = [];

  beforeEach(() => {
    if (signedIn) {
      signIn('admin', 'alice', 'bob');
      cookie = cookies.alice;
    }
    browser = saves;
    downloads = [];
    removed = [];
    asked = [];
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { appendChild: () => undefined },
        createElement: () => {
          const anchor = {
            href: '',
            style: {},
            remove: () => undefined,
            click: () => void downloads.push(route(anchor.href).then(response => browser(response))),
          };
          return anchor;
        },
      },
    });
  });

  afterEach(async () => {
    // One the page gave up on may never end.
    await Promise.race([Promise.all(downloads), new Promise(resolve => setTimeout(resolve, 500))]);
    if (realDocument) Object.defineProperty(globalThis, 'document', realDocument);
    else delete (globalThis as { document?: unknown }).document;
  });

  const callbacks = (answer: boolean | (() => boolean) = true) => ({
    removeEntries: (ids: string[]) => void removed.push(...ids),
    readCurrent: () => ({ entries: gallery, characters: [] }),
    confirmSaved: async (question: (typeof asked)[number]) => {
      asked.push(question);
      return typeof answer === 'function' ? answer() : answer;
    },
  });
  const run = (over: Partial<ReturnType<typeof callbacks>> = callbacks()) =>
    m.client.archiveThenPurgeGalleryEntries(gallery, {
      ...callbacks(),
      characters: [],
      filename: 'my-takes',
      ...over,
    });
  const resume = (over: Parameters<typeof m.client.resumePendingArchivePurge>[0] = callbacks()) =>
    m.client.resumePendingArchivePurge(over);

  /** Larger than one read of the file, so it can stop partway. */
  function bigTake(id: string) {
    const entry = take(id);
    engineHas(picture(`${id}.png`), entry.promptId, 'x'.repeat(2_000_000));
    return entry;
  }
  const onlyJob = () => {
    const [id] = fs.readdirSync(path.join(tempDir, 'gallery-archive-jobs'));
    return m.job.readGalleryArchiveJob(id!)!;
  };

  const STOPPED =
    'The ZIP download stopped before it finished. Nothing was removed. Use Finish purge to download it again.';

  it('a full download and a yes: the takes are removed', async () => {
    gallery = [take('one'), take('two')];
    const result = await run();
    assert.deepEqual(removed, ['one', 'two']);
    assert.equal(result.purged, 2);
    assert.deepEqual(asked, [
      {
        title: 'Is the ZIP saved?',
        body: 'Check that my-takes.zip is in your downloads and opens. Then remove these 2 takes from the Gallery. Only the newest 200 can be restored from Recently deleted.',
        confirmLabel: 'Remove 2 takes',
        cancelLabel: 'Keep them',
      },
    ]);
    assert.equal(m.client.readPendingArchivePurge(), null);
  });

  it('a cancelled download removes nothing, asks nothing, and can be done again', async () => {
    gallery = [bigTake('big')];
    browser = breaksOff;
    const result = await run();
    assert.deepEqual(removed, []);
    assert.deepEqual(asked, []);
    assert.equal(result.message, STOPPED);
    assert.equal(result.kept, 1);
    assert.equal(onlyJob().status, 'ready');
    const [download] = Object.values(onlyJob().downloads ?? {});
    assert.equal(download?.state, 'stopped');
    assert.ok(download.sent > 0 && download.sent < 2_000_000);

    browser = saves;
    await resume();
    assert.deepEqual(removed, ['big']);
    assert.equal(asked.length, 1);
  });

  it('one that can’t be checked just now: the page says so at once, and it works later', async () => {
    gallery = [take('one')];
    const jobId = await startJob(gallery);
    await settled(jobId);
    m.client.writePendingArchivePurge({
      jobId,
      purgeIds: ['one'],
      keptCount: 0,
      downloadName: 'zip',
      startedAt: Date.now(),
    });
    engineAway = true;
    const result = await resume();
    assert.match(result?.message ?? '', /couldn't be reached.*The ZIP is kept for about an hour\. Nothing more was removed\.$/);
    assert.deepEqual([removed, asked], [[], []]);
    assert.equal(onlyJob().status, 'ready');

    engineAway = false;
    await resume();
    assert.deepEqual(removed, ['one']);
  });

  it('carried on with an old finished download and a new one that breaks: nothing is removed', async () => {
    gallery = [bigTake('big')];
    await run(callbacks(false));
    assert.equal(onlyJob().status, 'downloaded');
    asked = [];
    browser = breaksOff;
    const result = await resume();
    assert.deepEqual(removed, []);
    assert.deepEqual(asked, []);
    assert.equal(result?.message, STOPPED);
  });

  it('Finish purge with the download skipped: not while no download has finished', async () => {
    gallery = [bigTake('big')];
    browser = breaksOff;
    await run();
    const again = await resume({ ...callbacks(), skipDownload: true });
    assert.deepEqual(removed, []);
    assert.deepEqual(asked, []);
    assert.equal(again?.message, STOPPED);
    // It downloads after all, and asks.
    browser = saves;
    await resume({ ...callbacks(), skipDownload: true });
    assert.equal(asked.length, 1);
    assert.deepEqual(removed, ['big']);
  });

  it('“Keep them” removes nothing and isn’t carried on after a reload; Finish purge still works', async () => {
    gallery = [take('one')];
    const result = await run(callbacks(false));
    assert.equal(asked[0]?.confirmLabel, 'Remove 1 take');
    assert.match(asked[0]?.body ?? '', /Then remove this take from the Gallery\./);
    assert.deepEqual(removed, []);
    assert.equal(result.purged, 0);
    assert.equal(result.kept, 1);
    assert.equal(m.client.readPendingArchivePurge(), null);
    // Finish purge, the ZIP said to be saved: that was the question, so it isn't asked again.
    await resume({ ...callbacks(), skipDownload: true });
    assert.deepEqual(removed, ['one']);
    assert.equal(asked.length, 1);
  });

  it('nobody to ask: nothing is removed', async () => {
    gallery = [take('one')];
    await run({ ...callbacks(), confirmSaved: undefined });
    assert.deepEqual(removed, []);
  });

  it('a take favorited, or given another picture, while the question is open stays', async () => {
    gallery = [take('one'), take('two'), take('three')];
    const result = await run(
      callbacks(() => {
        gallery = [
          gallery[0]!,
          { ...gallery[1]!, favorite: true },
          { ...gallery[2]!, images: [picture('three.png'), picture('three-b.png')] },
        ];
        return true;
      })
    );
    assert.deepEqual(removed, ['one']);
    assert.equal(result.kept, 2);
    assert.match(result.message, /2 kept: changed since the ZIP was started\.$/);
  });

  it('every take favorited while the ZIP was made: nothing to remove, so no question', async () => {
    gallery = [take('one')];
    browser = async response => {
      gallery = [{ ...gallery[0]!, favorite: true }];
      await saves(response);
    };
    const result = await run();
    assert.deepEqual(asked, []);
    assert.deepEqual(removed, []);
    assert.match(result.message, /1 kept: changed since the ZIP was started\.$/);
  });

  it('the server’s kept picture is the one in the ZIP, though the page didn’t list it', async () => {
    gallery = [take('one')];
    engineFiles['/one.png'] = 'another picture of that name';
    keepPicture(owner, gallery[0]!, 'the kept picture');
    await run();
    const [zip] = ZIPS();
    assert.ok(zip?.includes('the kept picture'));
    assert.ok(!zip?.includes('another picture of that name'));
    assert.deepEqual(removed, ['one']);
  });

  it('a kept picture that can’t be read: ComfyUI’s isn’t used for it, and the take stays', async () => {
    gallery = [take('whole'), take('one')];
    keepPicture(owner, gallery[1]!, '');
    const result = await run();
    assert.deepEqual(removed, ['whole']);
    assert.match(result.message, /1 take kept in the Gallery: not all of its pictures/);
  });

  /** Withheld since the ZIP was made. */
  function withhold(id: string) {
    m.held.recordAdultHeldFile(owner, id, { file: picture(`${id}.png`), promptId: `job-${id}` }, 'withheld');
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
  }

  for (const ends of ['finishes', 'breaks off'] as const) {
    it(`a ZIP refused while an earlier download of it runs stays refused when that ${ends}`, async () => {
      gallery = [bigTake('big')];
      const jobId = await startJob(gallery);
      await settled(jobId);
      const path_ = `/api/gallery/archive/${jobId}/download`;
      const reader = (await route(`${path_}?download=first-download`)).body!.getReader();
      await reader.read();
      withhold('big');
      assert.equal((await route(`${path_}?download=second-download`)).status, 409);
      if (ends === 'finishes') while (!(await reader.read()).done);
      else await reader.cancel();
      assert.equal(onlyJob().downloads?.['first-download']?.state, ends === 'finishes' ? 'done' : 'stopped');
      assert.equal(onlyJob().status, 'error');
      assert.equal((await statusOf(jobId)).purgeIds, undefined);
      assert.equal((await route(path_)).status, 409);

      // Nor does saying it is saved already, or finishing the purge, bring it back.
      m.client.writePendingArchivePurge({
        jobId,
        purgeIds: ['big'],
        keptCount: 0,
        downloadName: 'zip',
        startedAt: Date.now(),
      });
      await assert.rejects(resume({ ...callbacks(), skipDownload: true }));
      assert.deepEqual(removed, []);
      assert.equal((await route(`/api/gallery/archive/${jobId}/complete`, { method: 'POST' })).status, 200);
      assert.equal(onlyJob().status, 'error');
      assert.equal((await route(path_)).status, 409);
    });
  }

  it('a ZIP downloaded once and refused the next time can’t be finished by skipping the download', async () => {
    gallery = [take('one')];
    await run(callbacks(false));
    assert.equal(onlyJob().status, 'downloaded');
    const { id } = onlyJob();
    withhold('one');
    assert.equal((await route(`/api/gallery/archive/${id}/download`)).status, 409);
    assert.equal(onlyJob().status, 'error');
    assert.equal(await resume({ ...callbacks(), skipDownload: true }), null);
    assert.deepEqual(removed, []);
  });

  /** Runs `work` on a clock that jumps, so minutes pass at once. */
  async function onFastClock<T>(work: () => Promise<T>): Promise<T> {
    const realTimeout = setTimeout;
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    try {
      let over = false;
      const result = work().finally(() => {
        over = true;
      });
      while (!over) {
        // Files are read off this thread: give them real time, then move the clock on.
        await new Promise(resolve => realTimeout(resolve, 2));
        mock.timers.tick(400);
      }
      return await result;
    } finally {
      mock.timers.reset();
    }
  }

  it('a download that goes quiet for two minutes has stopped', async () => {
    gallery = [bigTake('big')];
    let letGo = () => {};
    browser = async response => {
      const reader = response.body!.getReader();
      await reader.read();
      await new Promise<void>(resolve => (letGo = resolve));
      await reader.cancel();
    };
    let waited = 0;
    const result = await onFastClock(async () => {
      const from = Date.now();
      const answer = await run();
      waited = Date.now() - from;
      return answer;
    });
    assert.ok(waited >= 120_000 && waited < 180_000, `${waited} ms`);
    letGo();
    assert.equal(result.message, STOPPED);
    assert.deepEqual(removed, []);
    assert.deepEqual(asked, []);
  });

  it('a slow download that takes longer than that in all is waited for', async () => {
    gallery = [bigTake('big')];
    let minutes = 0;
    browser = async response => {
      const reader = response.body!.getReader();
      while (!(await reader.read()).done) {
        await new Promise(resolve => setTimeout(resolve, 60_000));
        minutes += 1;
      }
    };
    await onFastClock(() => run());
    assert.ok(minutes > 3, `${minutes} minutes`);
    assert.deepEqual(removed, ['big']);
  });
});
}
