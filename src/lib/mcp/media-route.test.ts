/**
 * The MCP picture route: only a picture whose adult check has passed is served. One with no check
 * state (saved before the check) is checked the first time it is asked for, through the check a
 * ZIP runs (untraced-egress-server.ts keptPictureLeaving): 409 while it waits, served once it
 * passes, refused when it is withheld, and said to wait when the check can't run. Each with
 * sign-in off and on. The picture check is a stand-in here: nothing reaches a model or ComfyUI.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

type Mods = {
  ready: typeof import('../adult/picture-check-ready-server');
  waiting: typeof import('../adult/untraced-waiting');
  untraced: typeof import('../adult/untraced-file-check-server');
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  access: typeof import('../comfyui/file-access-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  tokens: typeof import('../auth/mcp-tokens-server');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
  gallery: typeof import('../sqlite/gallery');
  media: typeof import('../gallery/media-store');
  archiveJob: typeof import('../gallery/archive-job');
  archive: typeof import('../../app/api/gallery/archive/route');
  route: typeof import('../../app/api/mcp/gallery/[id]/media/route');
};
let m: Mods;

before(async () => {
  m = {
    ready: await import('../adult/picture-check-ready-server'),
    waiting: await import('../adult/untraced-waiting'),
    untraced: await import('../adult/untraced-file-check-server'),
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    access: await import('../comfyui/file-access-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    tokens: await import('../auth/mcp-tokens-server'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
    gallery: await import('../sqlite/gallery'),
    media: await import('../gallery/media-store'),
    archiveJob: await import('../gallery/archive-job'),
    archive: await import('../../app/api/gallery/archive/route'),
    route: await import('../../app/api/mcp/gallery/[id]/media/route'),
  };
});

/** A stand-in address only: every request to it is answered by the fake fetch below. */
const COMFY = 'http://127.0.0.1:8188';
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'COMFYUI_API_URL',
  'LLM_API_BASE_URL',
  'PROMPT_SERVER_STORAGE',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let tempDir = '';

/** The picture check's reads: each held open until `answerChecks` answers them all. */
let waitingReads: Array<(flag: 'clean' | 'flagged') => void> = [];
let classified = 0;
let released = false;
/** The check can't run: the classifier fails and no vision model is there to decide. */
let checkCantRun = false;

function checkWaits() {
  released = false;
  waitingReads = [];
  classified = 0;
  checkCantRun = false;
  m.untraced.setUntracedCheckDepsForTests({
    classify: () =>
      new Promise((resolve, reject) => {
        classified += 1;
        if (checkCantRun) {
          reject(new Error('the picture check model is not installed'));
          return;
        }
        const answer = (flag: 'clean' | 'flagged') =>
          resolve(
            flag === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 }
          );
        if (released) answer('clean');
        else waitingReads.push(answer);
      }),
    ask: async () =>
      (checkCantRun
        ? { available: false, why: 'no vision model', reply: null }
        : { available: true, reply: 'FAIL' }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => {},
  });
}

const refresh = () => {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
};

/** Every read waiting (or about to) answers `flag`; then the check's records are read again. */
async function answerChecks(flag: 'clean' | 'flagged') {
  for (let tries = 0; tries < 100 && waitingReads.length === 0; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  while (waitingReads.length > 0) {
    for (const answer of waitingReads.splice(0)) answer(flag);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await m.untraced.untracedChecksIdle();
  refresh();
}

function resetStores() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  refresh();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-media-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.PROMPT_SERVER_STORAGE = 'true';
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  checkWaits();
  m.ready.setPictureCheckReadyForTests(true);
  // Nothing leaves the test: a stand-in ComfyUI with no files, and nothing else.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.host === '127.0.0.1:8188') {
      if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
      if (url.pathname.startsWith('/history')) return Response.json({});
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  released = true;
  for (const answer of waitingReads.splice(0)) answer('clean');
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

type Mode = 'sign-in off' | 'sign-in on';
const MODES: Mode[] = ['sign-in off', 'sign-in on'];
/** Who asks: the Gallery owner (a user id, or null with sign-in off), an MCP token, a cookie. */
type Who = { mode: Mode; userId: string | null; token: string; headers: Record<string, string> };

function as(mode: Mode): Who {
  let userId: string | null = null;
  let headers: Record<string, string> = {};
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
    userId = user.id;
    const session = m.session.createSessionToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });
    headers = { cookie: `prompt-studio-session=${session}` };
  }
  const token = m.tokens.createMcpToken({
    userId: userId ?? '',
    label: 'Pictures',
    scopes: ['read:media'],
  });
  assert.ok('plaintext' in token, JSON.stringify(token));
  return { mode, userId, token: token.plaintext, headers };
}

const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });

/**
 * A Gallery entry with its kept picture. `traced`: the app knows who made its ComfyUI file (so a
 * ZIP sends it without a check of its own); `extra`: its mark, its parent.
 */
function keep(
  who: Who,
  id: string,
  extra: Record<string, unknown> = {},
  traced = true,
  withOriginal = true
) {
  m.owners.ensureComfyOwnerBackfill();
  const name = `${id}.png`;
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      id,
      promptId: `job-${id}`,
      prompt: 'a street',
      status: 'completed',
      queuedAt: 1,
      comfyUrl: COMFY,
      images: [file(name)],
      ...extra,
    } as never,
  ]);
  m.media.persistGalleryThumbFile({
    userId: who.userId,
    entryId: id,
    index: 0,
    buffer: Buffer.concat([TINY_PNG, Buffer.from(`thumb of ${id}`)]),
  });
  if (withOriginal) m.media.persistGalleryOriginalFile({
    userId: who.userId,
    entryId: id,
    index: 0,
    // Bytes of its own, so no two pictures share a content hash.
    buffer: Buffer.concat([TINY_PNG, Buffer.from(id)]),
    contentType: 'image/png',
    filename: name,
  });
  if (traced) m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'output');
  refresh();
}

/** `variant`: unset asks for the default (the tool's: a thumbnail). */
async function ask(who: Who, id: string, variant: 'original' | null = 'original') {
  const query = variant ? `?variant=${variant}` : '';
  const response = await m.route.GET(
    new Request(`http://127.0.0.1:47832/api/mcp/gallery/${id}/media${query}`, {
      headers: { authorization: `Bearer ${who.token}` },
    }),
    { params: Promise.resolve({ id }) }
  );
  const body = response.headers.get('content-type')?.startsWith('application/json')
    ? ((await response.clone().json()) as { error?: string; pictureCheckWaiting?: boolean })
    : {};
  return { response, status: response.status, body };
}

const WAITING = 'This picture is waiting for the picture check. Try again in a few minutes.';

describe('MCP pictures: an older picture is checked the first time it is asked for', () => {
  for (const mode of MODES) {
    it(`${mode}: no check state gets a 409 with Retry-After, and its check starts`, async () => {
      const who = as(mode);
      keep(who, 'old-1');
      const first = await ask(who, 'old-1');
      assert.equal(first.status, 409, JSON.stringify(first.body));
      assert.equal(first.body.error, WAITING);
      assert.equal(first.body.pictureCheckWaiting, true);
      assert.equal(first.response.headers.get('retry-after'), '180');
      assert.equal(first.response.headers.get('cache-control'), 'private, no-store');
      for (let tries = 0; tries < 100 && classified === 0; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.equal(classified, 1, 'the picture check was started');
      // Asked again while it runs: still waiting, and not started twice.
      refresh();
      const again = await ask(who, 'old-1');
      assert.equal(again.status, 409);
      assert.equal(classified, 1);
    });

    it(`${mode}: once its check passes, the picture is served`, async () => {
      const who = as(mode);
      keep(who, 'old-2');
      assert.equal((await ask(who, 'old-2')).status, 409);
      await answerChecks('clean');
      const served = await ask(who, 'old-2');
      assert.equal(served.status, 200, JSON.stringify(served.body));
      assert.equal(served.response.headers.get('content-type'), 'image/png');
      const bytes = Buffer.from(await served.response.arrayBuffer());
      assert.ok(bytes.equals(Buffer.concat([TINY_PNG, Buffer.from('old-2')])));
    });

    it(`${mode}: a picture the check withholds is refused`, async () => {
      const who = as(mode);
      keep(who, 'old-3');
      assert.equal((await ask(who, 'old-3')).status, 409);
      await answerChecks('flagged');
      const refused = await ask(who, 'old-3');
      assert.equal(refused.status, 404, JSON.stringify(refused.body));
      assert.equal(refused.body.error, 'Not found.');
    });

    it(`${mode}: when the check can't run, the 409 says so`, async () => {
      const who = as(mode);
      m.ready.setPictureCheckReadyForTests(false);
      keep(who, 'old-4');
      const waiting = await ask(who, 'old-4');
      assert.equal(waiting.status, 409, JSON.stringify(waiting.body));
      assert.equal(waiting.body.error, `${WAITING} ${m.waiting.PICTURE_CHECK_NOT_READY_NOTE}`);
      assert.equal(waiting.response.headers.get('retry-after'), '600');
      assert.equal(/\.png|old-4|filename/i.test(String(waiting.body.error)), false);
    });

    it(`${mode}: the default thumbnail waits for the same check, and a thumb-only picture too`, async () => {
      const who = as(mode);
      keep(who, 'old-5');
      keep(who, 'thumb-only', {}, true, false);
      refresh();
      assert.equal((await ask(who, 'old-5', null)).status, 409);
      assert.equal((await ask(who, 'thumb-only', null)).status, 409);
      await answerChecks('clean');
      const thumb = await ask(who, 'old-5', null);
      assert.equal(thumb.status, 200, JSON.stringify(thumb.body));
      const bytes = Buffer.from(await thumb.response.arrayBuffer());
      assert.ok(bytes.equals(Buffer.concat([TINY_PNG, Buffer.from('thumb of old-5')])));
      assert.equal((await ask(who, 'thumb-only', null)).status, 200);
    });

    it(`${mode}: a withheld result refuses the default thumbnail too`, async () => {
      const who = as(mode);
      keep(who, 'old-6');
      assert.equal((await ask(who, 'old-6', null)).status, 409);
      await answerChecks('flagged');
      assert.equal((await ask(who, 'old-6', null)).status, 404);
      assert.equal((await ask(who, 'old-6')).status, 404);
    });

    it(`${mode}: a check that really can't run leaves it waiting, never served`, async () => {
      const who = as(mode);
      checkCantRun = true;
      m.ready.setPictureCheckReadyForTests(false);
      keep(who, 'old-7');
      assert.equal((await ask(who, 'old-7')).status, 409);
      for (let tries = 0; tries < 100 && classified === 0; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await m.untraced.untracedChecksIdle();
      refresh();
      const again = await ask(who, 'old-7');
      assert.equal(again.status, 409, JSON.stringify(again.body));
      assert.equal(again.body.error, `${WAITING} ${m.waiting.PICTURE_CHECK_NOT_READY_NOTE}`);
    });

    it(`${mode}: a passed picture is served`, async () => {
      const who = as(mode);
      keep(who, 'ok-1', { adultCheck: { state: 'passed', at: 1 } });
      const served = await ask(who, 'ok-1');
      assert.equal(served.status, 200, JSON.stringify(served.body));
      assert.equal(classified, 0);
    });

    it(`${mode}: still refused: pending, withheld, unchecked, held, from a held source, an unreadable list`, async () => {
      const who = as(mode);
      keep(who, 'pend', { adultCheck: { state: 'pending', at: 1 } });
      keep(who, 'with', { adultCheck: { state: 'withheld', at: 1 } });
      keep(who, 'unch', { adultCheck: { state: 'unchecked', at: 1 } });
      keep(who, 'clip-of-with', {
        parentGalleryEntryId: 'with',
        adultCheck: { state: 'passed', at: 1 },
      });
      keep(who, 'listed', { adultCheck: { state: 'passed', at: 1 } });
      m.held.recordAdultHeldFile(
        who.userId,
        'listed',
        { file: file('listed.png'), promptId: 'job-listed' },
        'withheld'
      );
      refresh();
      for (const id of ['pend', 'with', 'unch', 'clip-of-with', 'listed']) {
        assert.equal((await ask(who, id)).status, 404, id);
      }
      keep(who, 'fine', { adultCheck: { state: 'passed', at: 1 } });
      m.db
        .getStudioDb()
        .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
        .run(who.userId ? `user:${who.userId}` : 'global', 'adult-held-register', '{not json', 1);
      refresh();
      assert.equal((await ask(who, 'fine')).status, 404);
      assert.equal(classified, 0, 'nothing refused was put to the check');
    });
  }
});

describe('MCP pictures and the Gallery ZIP', () => {
  /** The ids a ZIP of these entries carries. */
  async function zipped(who: Who, ids: string[]): Promise<Set<string>> {
    refresh();
    const started = await m.archive.POST(
      new Request('http://castcut.test/api/gallery/archive', {
        method: 'POST',
        headers: { ...who.headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: ids.map(id => ({
            id,
            promptId: `job-${id}`,
            status: 'completed',
            comfyUrl: COMFY,
            images: [file(`${id}.png`)],
            durableOriginalPaths: ['kept'],
          })),
        }),
      })
    );
    if (started.status !== 200) return new Set();
    const jobId = String(((await started.json()) as { jobId?: string }).jobId);
    for (let tries = 0; tries < 300; tries += 1) {
      const job = m.archiveJob.readGalleryArchiveJob(jobId);
      if (job?.status === 'ready' || job?.status === 'error') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const job = m.archiveJob.readGalleryArchiveJob(jobId);
    if (job?.status !== 'ready') return new Set();
    const leftOut = new Set(job.leftOut?.ids ?? []);
    return new Set(
      (job.adultRefs?.entries ?? []).map(e => e.entryId).filter(id => !leftOut.has(id))
    );
  }

  for (const mode of MODES) {
    it(`${mode}: a picture is served only when the ZIP would carry it`, async () => {
      const who = as(mode);
      keep(who, 'p-passed', { adultCheck: { state: 'passed', at: 1 } });
      keep(who, 'p-old', {});
      keep(who, 'p-untraced', { adultCheck: { state: 'passed', at: 1 } }, false);
      keep(who, 'p-withheld', { adultCheck: { state: 'withheld', at: 1 } });
      keep(who, 'p-child', { parentGalleryEntryId: 'p-withheld' });
      const ids = ['p-passed', 'p-old', 'p-untraced', 'p-withheld', 'p-child'];
      const check = async (when: string) => {
        const served = new Map<string, number>();
        for (const id of ids) served.set(id, (await ask(who, id)).status);
        const inZip = await zipped(who, ids);
        for (const id of ids) {
          if (served.get(id) === 200) {
            assert.ok(inZip.has(id), `${when}: ${id} served but not in the ZIP`);
          }
        }
        return { served, inZip };
      };
      const first = await check('before the checks');
      assert.equal(first.served.get('p-passed'), 200);
      assert.ok(first.inZip.has('p-passed'), 'the ZIP carries a passed picture');
      assert.equal(first.served.get('p-old'), 409);
      assert.equal(first.served.get('p-untraced'), 409);
      assert.equal(first.served.get('p-withheld'), 404);
      assert.equal(first.served.get('p-child'), 404);
      await answerChecks('clean');
      const second = await check('after the checks passed');
      assert.equal(second.served.get('p-old'), 200);
      assert.equal(second.served.get('p-untraced'), 200);
    });
  }
});

describe("MCP pictures: what an ask changes for the owner's own exports", () => {
  for (const mode of MODES) {
    it(`${mode}: ZIP and backup carry it before, while it waits and after a withheld result; the in-app reader hides it once withheld`, async () => {
      const who = as(mode);
      keep(who, 'z-1');
      const appRoute = await import('../../app/api/gallery/media/[id]/route');
      const backupRoute = await import('../../app/api/storage/media-backup/route');
      const json = { ...who.headers, 'content-type': 'application/json' };
      const inZip = async () => {
        refresh();
        const started = await m.archive.POST(
          new Request('http://castcut.test/api/gallery/archive', {
            method: 'POST',
            headers: json,
            body: JSON.stringify({
              entries: [
                {
                  id: 'z-1',
                  promptId: 'job-z-1',
                  status: 'completed',
                  comfyUrl: COMFY,
                  images: [file('z-1.png')],
                  durableOriginalPaths: ['kept'],
                },
              ],
            }),
          })
        );
        assert.equal(started.status, 200);
        const jobId = String(((await started.json()) as { jobId?: string }).jobId);
        for (let tries = 0; tries < 300; tries += 1) {
          const job = m.archiveJob.readGalleryArchiveJob(jobId);
          if (job?.status === 'ready' || job?.status === 'error') break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const job = m.archiveJob.readGalleryArchiveJob(jobId)!;
        return job.status === 'ready' && job.imageCount === 1 && !job.leftOut;
      };
      const inApp = async () => {
        refresh();
        const response = await appRoute.GET(
          new Request('http://castcut.test/api/gallery/media/z-1?variant=original', {
            headers: who.headers,
          }),
          { params: Promise.resolve({ id: 'z-1' }) } as never
        );
        return response.status;
      };
      const inBackup = async () => {
        refresh();
        const response = await backupRoute.POST(
          new Request('http://castcut.test/api/storage/media-backup', {
            method: 'POST',
            headers: json,
            body: JSON.stringify({ comfyFiles: [] }),
          })
        );
        const body = (await response.json()) as Record<string, number | undefined>;
        return (
          response.status === 200 &&
          !body.adultHeldLeftOut &&
          !body.untracedWaitingLeftOut
        );
      };
      assert.deepEqual([await inZip(), await inApp(), await inBackup()], [true, 200, true]);
      assert.equal((await ask(who, 'z-1')).status, 409);
      assert.deepEqual([await inZip(), await inApp(), await inBackup()], [true, 200, true]);
      await answerChecks('flagged');
      assert.equal((await ask(who, 'z-1')).status, 404);
      // The withheld result holds its bytes by their hash: the owner's in-app reader refuses
      // them from then on; the ZIP and the backup, which judge a traced take by its marks and
      // links, still carry it, as before the ask.
      assert.deepEqual([await inZip(), await inApp(), await inBackup()], [true, 404, true]);
    });
  }
});

describe('MCP pictures and search: made from a shared take that is held', () => {
  it('sign-in on: refused by the picture route and left out of search', async () => {
    const who = as('sign-in on');
    const search = await import('../../app/api/mcp/gallery/route');
    const both = m.tokens.createMcpToken({
      userId: 'alice',
      label: 'Both',
      scopes: ['read:media', 'read:gallery'],
    });
    assert.ok('plaintext' in both);
    // A take pushed with sign-in off (the shared rows), withheld; alice's clip of it, passed.
    m.gallery.upsertGalleryEntries('', [
      {
        id: 'shared-held',
        promptId: 'job-shared-held',
        prompt: 'a street',
        status: 'completed',
        queuedAt: 1,
        comfyUrl: COMFY,
        images: [file('shared-held.png')],
        adultCheck: { state: 'withheld', at: 1 },
      } as never,
    ]);
    keep(who, 'clip-of-shared', {
      parentGalleryEntryId: 'shared-held',
      adultCheck: { state: 'passed', at: 1 },
    });
    keep(who, 'own-ok', { adultCheck: { state: 'passed', at: 1 } });
    const picture = await m.route.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery/clip-of-shared/media', {
        headers: { authorization: `Bearer ${both.plaintext}` },
      }),
      { params: Promise.resolve({ id: 'clip-of-shared' }) }
    );
    assert.equal(picture.status, 404);
    const found = await search.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery?q=street', {
        headers: { authorization: `Bearer ${both.plaintext}` },
      })
    );
    assert.equal(found.status, 200);
    const ids = ((await found.json()) as { items: { id: string }[] }).items.map(item => item.id);
    assert.deepEqual(ids.sort(), ['own-ok']);
  });
});
