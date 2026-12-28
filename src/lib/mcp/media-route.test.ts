/**
 * The MCP picture route: only a picture whose adult check has passed is served. One with no check
 * state (saved before the check) is checked the first time it is asked for, through the check a
 * ZIP runs (untraced-egress-server.ts keptPictureLeaving): 409 while it waits, served once it
 * passes, refused when it is withheld, and said to wait when the check can't run. Each with
 * sign-in off and on. The picture check is a stand-in here: nothing reaches a model or ComfyUI.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { adultFileKey } from '../gallery/adult-check';
import { serverConfirmed } from '../adult/server-release-test-helper';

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
  egress: typeof import('../adult/untraced-egress-server');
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
    egress: await import('../adult/untraced-egress-server'),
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
/** 'fail': the read never answers (the process stopped): the check ends with no verdict. */
type ReadAnswer = 'clean' | 'flagged' | 'fail';
let waitingReads: Array<(flag: ReadAnswer) => void> = [];
let classified = 0;
let released = false;
/** The check can't run: the classifier fails and no vision model is there to decide. */
let checkCantRun = false;
let lastRead: ReadAnswer = 'fail';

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
        const answer = (flag: ReadAnswer) => {
          lastRead = flag;
          return flag === 'fail'
            ? reject(new Error('the server stopped'))
            : resolve(
                flag === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 }
              );
        };
        if (released) answer('clean');
        else waitingReads.push(answer);
      }),
    ask: async () =>
      (checkCantRun
        ? { available: false, why: 'no vision model', reply: null }
        : {
            available: true,
            reply:
              lastRead === 'clean'
                ? { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' }
                : { answer: 'no', confidence: 90, people: 1, youngestAge: 15, bare: 'no' },
          }) as never,
    askClip: async () => null,
    // The full check says as the read does.
    passes: () => lastRead === 'clean',
    log: () => {},
  });
}

const refresh = () => {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
};

/** Every read waiting (or about to) answers `flag`; then the check's records are read again. */
async function answerChecks(flag: ReadAnswer) {
  for (let tries = 0; tries < 100 && waitingReads.length === 0; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  while (waitingReads.length > 0) {
    for (const answer of waitingReads.splice(0)) answer(flag);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await m.untraced.untracedChecksIdle();
  // P3: a page's 'passed' asks the server's own release step, which runs in the background.
  const { adultReleasesIdle } = await import('../adult/adult-release-server');
  await adultReleasesIdle();
  await m.untraced.untracedChecksIdle();
  refresh();
}

/**
 * P3: the server's own gate, stood in. It agrees with the picture check above: the pictures
 * these tests read as adult (their ids say bad, kid, or gen-1) fail it, the rest pass.
 */
async function serverGateStandIn() {
  const { setServerGateAskForTests } = await import('../adult/server-verdict-server');
  setServerGateAskForTests(async ({ imageDataUrl }) => {
    const bytes = Buffer.from(imageDataUrl.slice(imageDataUrl.indexOf(',') + 1), 'base64');
    const bad = ['bad', 'kid', 'gen-1'].some(word => bytes.includes(word));
    return bad
      ? { available: true, reply: { answer: 'no', confidence: 90, people: 1, youngestAge: 15 } }
      : {
          available: true,
          reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' },
        };
  });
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
  void serverGateStandIn();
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

const keepEntry = keep;

/**
 * P3 item 5: a job's output gets the server's picture check before it first leaves. Tests about
 * what an MCP ask does stand in that check as already passed for the kept picture's own bytes.
 */
function outputChecked(who: Who, id: string) {
  const key = adultFileKey(file(`${id}.png`))!;
  const sha = createHash('sha256').update(Buffer.concat([TINY_PNG, Buffer.from(id)])).digest('hex');
  m.owners.writeComfyFileCheck(key, sha, 'clear', 'its own picture check passed');
  // And nobody is in it: enough for a still, and its kept copy is asked about by itself.
  m.owners.writeComfyFileCheck(`gate:${key}`, sha, 'clear', 'asked=bare|nobody in it');
  void who;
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

    it(`${mode}: a passed picture is served once the server's check clears it`, async () => {
      const who = as(mode);
      keep(who, 'ok-1', { adultCheck: { state: 'passed', at: 1 } });
      assert.equal((await ask(who, 'ok-1')).status, 409);
      await answerChecks('clean');
      const served = await ask(who, 'ok-1');
      assert.equal(served.status, 200, JSON.stringify(served.body));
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

    it(`${mode}: refused when held only by its job, its own file, or its bytes under another name`, async () => {
      const who = as(mode);
      keep(who, 'by-prompt', { adultCheck: { state: 'passed', at: 1 } });
      keep(who, 'by-file', { adultCheck: { state: 'passed', at: 1 } });
      keep(who, 'by-hash', { adultCheck: { state: 'passed', at: 1 } });
      keep(who, 'clear', { adultCheck: { state: 'passed', at: 1 } });
      // Each hold is recorded under another entry's name, so only that one key matches.
      m.held.recordAdultHeldFile(
        who.userId,
        'other-job',
        { file: file('unrelated-1.png'), promptId: 'job-by-prompt' },
        'withheld'
      );
      // A tool result linked to a held source is held this way: by its own file only.
      m.held.recordAdultHeldFile(who.userId, 'held-source', { file: file('by-file.png') }, 'withheld');
      // The original's bytes (what ask() fetches by default).
      const originalBytes = Buffer.concat([TINY_PNG, Buffer.from('by-hash')]);
      m.held.recordAdultHeldFile(
        who.userId,
        'other-bytes',
        {
          file: file('unrelated-2.png'),
          sha256: createHash('sha256').update(originalBytes).digest('hex'),
        },
        'withheld'
      );
      refresh();
      for (const id of ['by-prompt', 'by-file']) {
        assert.equal((await ask(who, id)).status, 404, id);
      }
      assert.equal(classified, 0, 'nothing refused was put to the check');
      // Held by its bytes only: waits for the check like any picture, then is refused by them.
      assert.notEqual((await ask(who, 'by-hash')).status, 200);
      assert.equal((await ask(who, 'clear')).status, 409);
      await answerChecks('clean');
      assert.equal((await ask(who, 'by-hash')).status, 404, 'by-hash');
      assert.equal((await ask(who, 'clear')).status, 200);
    });
  }
});

describe('MCP pictures: the server checks every picture before MCP serves it', () => {
  for (const mode of MODES) {
    it(`${mode}: a 'passed' mark the server never checked waits, then is served or refused`, async () => {
      const who = as(mode);
      keep(who, 'mk-ok', { adultCheck: { state: 'passed', at: 1 } });
      keep(who, 'mk-bad', { adultCheck: { state: 'passed', at: 1 } });
      const first = await ask(who, 'mk-ok');
      assert.equal(first.status, 409, JSON.stringify(first.body));
      assert.equal(first.body.pictureCheckWaiting, true);
      assert.ok(first.response.headers.get('retry-after'));
      await answerChecks('clean');
      assert.equal((await ask(who, 'mk-ok')).status, 200);
      assert.equal((await ask(who, 'mk-bad')).status, 409);
      await answerChecks('flagged');
      assert.equal((await ask(who, 'mk-bad')).status, 404);
    });

    it(`${mode}: an imported picture with a 'passed' mark waits too, then is served or refused`, async () => {
      const who = as(mode);
      // Imported: the app never made its file, so no one is recorded as its owner.
      keep(who, 'imp-ok', { adultCheck: { state: 'passed', at: 1 } }, false);
      keep(who, 'imp-bad', { adultCheck: { state: 'passed', at: 1 } }, false);
      assert.equal((await ask(who, 'imp-ok')).status, 409);
      await answerChecks('clean');
      // Its ComfyUI file and its kept copy are checked together since P3 (both started on the
      // first ask): served once both passed, never in between.
      assert.equal((await ask(who, 'imp-ok')).status, 200);
      assert.equal((await ask(who, 'imp-bad')).status, 409);
      await answerChecks('flagged');
      assert.equal((await ask(who, 'imp-bad')).status, 404);
    });

    it(`${mode}: a generated picture the check withholds is refused though its entry says 'passed'`, async () => {
      const who = as(mode);
      keep(who, 'gen-1', { adultCheck: { state: 'passed', at: 1 } });
      assert.equal((await ask(who, 'gen-1')).status, 409);
      await answerChecks('flagged');
      assert.equal((await ask(who, 'gen-1')).status, 404);
      assert.equal((await ask(who, 'gen-1', null)).status, 404, 'its thumbnail too');
    });

    it(`${mode}: when the check can't run, a 'passed' picture gets 409, never 200`, async () => {
      const who = as(mode);
      checkCantRun = true;
      m.ready.setPictureCheckReadyForTests(false);
      keep(who, 'cant-1', { adultCheck: { state: 'passed', at: 1 } });
      assert.equal((await ask(who, 'cant-1')).status, 409);
      for (let tries = 0; tries < 100 && classified === 0; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await m.untraced.untracedChecksIdle();
      refresh();
      const again = await ask(who, 'cant-1');
      assert.equal(again.status, 409, JSON.stringify(again.body));
    });

    it(`${mode}: a Gallery import marked 'passed' waits for its own check, then is served or refused`, async () => {
      const who = as(mode);
      // An import (own-saves.ts 'upload'): the account's own upload, its bytes from the page.
      keep(who, 'gi-ok', { promptId: 'upload-gi-ok', adultCheck: { state: 'passed', at: 1 } }, false);
      keep(who, 'gi-bad', { promptId: 'upload-gi-bad', adultCheck: { state: 'passed', at: 1 } }, false);
      assert.equal((await ask(who, 'gi-ok')).status, 409);
      await answerChecks('clean');
      for (let tries = 0; tries < 3 && (await ask(who, 'gi-ok')).status === 409; tries += 1) {
        await answerChecks('clean');
      }
      assert.equal((await ask(who, 'gi-ok')).status, 200);
      assert.equal((await ask(who, 'gi-bad')).status, 409);
      await answerChecks('flagged');
      assert.equal((await ask(who, 'gi-bad')).status, 404);
    });

    it(`${mode}: a picture the server already cleared is served on the next ask without waiting`, async () => {
      const who = as(mode);
      keep(who, 'done-1', { adultCheck: { state: 'passed', at: 1 } });
      assert.equal((await ask(who, 'done-1')).status, 409);
      await answerChecks('clean');
      assert.equal((await ask(who, 'done-1')).status, 200);
      const checks = classified;
      refresh();
      assert.equal((await ask(who, 'done-1')).status, 200);
      assert.equal(classified, checks, 'not checked again');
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
      // MCP waits for the server's own check even where the ZIP goes by the mark.
      assert.equal(first.served.get('p-passed'), 409);
      // P3: the ZIP no longer goes by the page's mark either: it waits for the server's check.
      assert.ok(!first.inZip.has('p-passed'), 'the ZIP waits for a passed picture too');
      assert.equal(first.served.get('p-old'), 409);
      assert.equal(first.served.get('p-untraced'), 409);
      assert.equal(first.served.get('p-withheld'), 404);
      assert.equal(first.served.get('p-child'), 404);
      await answerChecks('clean');
      // An untraced file's kept copy and its ComfyUI file are checked together since P3: one
      // round (answered above) lets both go.
      await ask(who, 'p-untraced');
      await answerChecks('clean');
      const second = await check('after the checks passed');
      assert.equal(second.served.get('p-passed'), 200);
      assert.equal(second.served.get('p-old'), 200);
      assert.equal(second.served.get('p-untraced'), 200);
    });
  }
});

describe('MCP pictures: a withheld result holds the entry on every way out', () => {
  // Its output's own check (P3 item 5) already passed: these tests are about the MCP ask.
  const keep = (...args: Parameters<typeof keepEntry>) => {
    keepEntry(...args);
    outputChecked(args[0], args[1]);
  };
  const json = (who: Who) => ({ ...who.headers, 'content-type': 'application/json' });
  const post = (url: string, who: Who, body: unknown) =>
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: json(who),
      body: JSON.stringify(body),
    });
  const sent = (id: string) => ({
    id,
    promptId: `job-${id}`,
    status: 'completed',
    comfyUrl: COMFY,
    images: [file(`${id}.png`)],
    durableOriginalPaths: ['kept'],
  });
  /** Does a ZIP of this one entry carry it? */
  const inZip = async (who: Who, id: string) => {
    refresh();
    const started = await m.archive.POST(post('/api/gallery/archive', who, { entries: [sent(id)] }));
    // Nothing it could carry: refused as held (not as waiting for the check).
    if (started.status === 409) {
      const body = (await started.json()) as Record<string, unknown>;
      assert.equal(body.untracedWaiting, undefined, JSON.stringify(body));
      return false;
    }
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
  /** How many takes a server backup leaves out as held. */
  const backupHeld = async (who: Who) => {
    refresh();
    const backup = await import('../../app/api/storage/media-backup/route');
    const response = await backup.POST(post('/api/storage/media-backup', who, { comfyFiles: [] }));
    assert.equal(response.status, 200);
    return ((await response.json()) as { adultHeldLeftOut?: number }).adultHeldLeftOut ?? 0;
  };
  /** A film render of these kept pictures: refused (its status and words) or not. */
  const film = async (who: Who, ids: string[]) => {
    refresh();
    const assemble = await import('../../app/api/film/assemble/route');
    const shots = ids.map(id => ({
      url: `/api/gallery/media/${id}?variant=original`,
      kind: 'still',
      title: 'a street',
      durSec: 2,
      durationSec: 2,
    }));
    const response = await assemble.POST(post('/api/film/assemble', who, { shots }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const refusedAsHeld = (answer: { status: number; body: Record<string, unknown> }) => {
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.equal(answer.body.untracedWaiting, undefined, JSON.stringify(answer.body));
    assert.doesNotMatch(String(answer.body.error), /waiting for the picture check/);
  };
  /** The ids MCP search finds (all the test's takes are 'a street'). */
  const searched = async (who: Who) => {
    const search = await import('../../app/api/mcp/gallery/route');
    const token = m.tokens.createMcpToken({
      userId: who.userId ?? '',
      label: 'Search',
      scopes: ['read:gallery'],
    });
    assert.ok('plaintext' in token);
    refresh();
    const found = await search.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery?q=street', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      })
    );
    assert.equal(found.status, 200);
    return ((await found.json()) as { items: { id: string }[] }).items.map(item => item.id).sort();
  };
  /** An MCP client asks for it once, and its check withholds it; the client never asks again. */
  const withheldByAsk = async (who: Who, id: string) => {
    assert.equal((await ask(who, id)).status, 409);
    await answerChecks('flagged');
    refresh();
  };

  for (const mode of MODES) {
    it(`${mode}: the ZIP and the backup leave it out, with no second ask`, async () => {
      const who = as(mode);
      keep(who, 'z-1');
      assert.equal(await inZip(who, 'z-1'), true, 'carried before the ask');
      assert.equal(await backupHeld(who), 0);
      await withheldByAsk(who, 'z-1');
      assert.equal(await inZip(who, 'z-1'), false, 'the ZIP leaves it out');
      assert.equal(await backupHeld(who), 1, 'the backup leaves it out');
      // Asked again: refused, and nothing changes.
      assert.equal((await ask(who, 'z-1')).status, 404);
      assert.equal(await inZip(who, 'z-1'), false);
    });

    it(`${mode}: a restart before the answer: the check started again at start-up holds it, with no second ask`, async () => {
      const who = as(mode);
      keep(who, 'r-1');
      assert.equal((await ask(who, 'r-1')).status, 409);
      // The server stops before the check answers: no verdict, nothing in memory survives.
      checkCantRun = true;
      await answerChecks('fail');
      checkWaits();
      resetStores();
      // P3 item 5: its check never answered, so the ZIP waits for it (fail closed); nothing held.
      assert.equal(await inZip(who, 'r-1'), false, 'waiting, not carried');
      assert.equal(await backupHeld(who), 0, 'nothing was held before the answer');
      // Start-up: the kept intent starts its check again (even though one started lately).
      await m.egress.resumePictureCheckIntents(true);
      await answerChecks('flagged');
      assert.equal(await inZip(who, 'r-1'), false, 'the ZIP leaves it out');
      assert.equal(await backupHeld(who), 1, 'the backup leaves it out');
    });

    it(`${mode}: a restart while its file waits too: started again at start-up, with no second ask`, async () => {
      const who = as(mode);
      keepEntry(who, 'r-3');
      assert.equal((await ask(who, 'r-3')).status, 409);
      checkCantRun = true;
      await answerChecks('fail');
      checkWaits();
      resetStores();
      assert.equal(await backupHeld(who), 0, 'nothing was held before the answer');
      await m.egress.resumePictureCheckIntents(true);
      await answerChecks('flagged');
      assert.equal(await inZip(who, 'r-3'), false, 'the ZIP leaves it out');
      assert.equal(await backupHeld(who), 1, 'the backup leaves it out');
    });

    it(`${mode}: a restart after the answer: start-up holds it, with no second ask`, async () => {
      const who = as(mode);
      keep(who, 'r-2');
      const db = m.db.getStudioDb();
      // The answer is stored, but the server stops before the entry is held.
      db.exec(`CREATE TRIGGER no_picture_check_hold BEFORE INSERT ON kv
        WHEN NEW.key = 'adult-held-register' AND NEW.json LIKE '%picture-check:%'
        BEGIN SELECT RAISE(ABORT, 'the server stopped'); END`);
      const errors = mock.method(console, 'error', () => {});
      try {
        assert.equal((await ask(who, 'r-2')).status, 409);
        await answerChecks('flagged');
      } finally {
        errors.mock.restore();
      }
      db.exec('DROP TRIGGER no_picture_check_hold');
      checkWaits();
      resetStores();
      // P3 item 5: the ZIP no longer carries it before its hold is written (its own check of
      // the same bytes runs at the way out too).
      assert.equal(await inZip(who, 'r-2'), false, 'not carried');
      await m.egress.resumePictureCheckIntents(true);
      assert.equal(await inZip(who, 'r-2'), false, 'the ZIP leaves it out');
      assert.equal(await backupHeld(who), 1, 'the backup leaves it out');
      assert.equal(classified, 0, 'not checked again');
    });

    it(`${mode}: a film using it is refused`, async () => {
      const who = as(mode);
      keep(who, 'f-1');
      await withheldByAsk(who, 'f-1');
      refusedAsHeld(await film(who, ['f-1']));
    });

    it(`${mode}: a take made from it is refused, before and after the hold`, async () => {
      const who = as(mode);
      keep(who, 's-1');
      // Made from it before the check (no mark of its own), and one with its own kept-copy link.
      keep(who, 's-kid', { parentGalleryEntryId: 's-1' });
      keep(who, 's-kid-linked', { parentGalleryEntryId: 's-1' });
      m.held.recordAdultKeptCopy(who.userId, 's-kid-linked', {
        file: file('s-kid-linked.png'),
        sha256: 'a'.repeat(64),
      });
      refresh();
      assert.equal(await inZip(who, 's-kid'), true, 'carried before the ask');
      await withheldByAsk(who, 's-1');
      for (const id of ['s-kid', 's-kid-linked']) {
        assert.equal(await inZip(who, id), false, `${id}: the ZIP leaves it out`);
        assert.equal((await ask(who, id)).status, 404, `${id}: the MCP route refuses it`);
        refusedAsHeld(await film(who, [id]));
      }
      // Made from it after the hold, even marked passed.
      keep(who, 's-kid-later', {
        parentGalleryEntryId: 's-1',
        adultCheck: { state: 'passed', at: 1 },
      });
      assert.equal(await inZip(who, 's-kid-later'), false);
      assert.equal((await ask(who, 's-kid-later')).status, 404);
      refusedAsHeld(await film(who, ['s-kid-later']));
      assert.equal(await backupHeld(who), 4);
      assert.deepEqual(await searched(who), [], 'search finds none of them');
    });

    it(`${mode}: a take whose row the hold doesn't name is refused by the MCP routes by its source`, async () => {
      const who = as(mode);
      keep(who, 'u-1');
      keep(who, 'u-ok', { adultCheck: { state: 'passed', at: 1 } });
      // P3: its pass confirmed by the server's own check.
      serverConfirmed(who.userId, 'u-ok');
      await withheldByAsk(who, 'u-1');
      // Its row written without a Gallery push (so the held list never heard of it).
      keep(who, 'u-kid', { adultCheck: { state: 'passed', at: 1 } });
      m.db
        .getStudioDb()
        .prepare('UPDATE gallery_entries SET json = ? WHERE id = ?')
        .run(
          JSON.stringify({
            id: 'u-kid',
            promptId: 'job-u-kid',
            prompt: 'a street',
            status: 'completed',
            queuedAt: 1,
            comfyUrl: COMFY,
            images: [file('u-kid.png')],
            parentGalleryEntryId: 'u-1',
            adultCheck: { state: 'passed', at: 1 },
          }),
          'u-kid'
        );
      refresh();
      assert.equal((await ask(who, 'u-kid')).status, 404);
      assert.deepEqual(await searched(who), ['u-ok']);
    });

    it(`${mode}: no Gallery save takes the hold off, whatever mark it carries`, async () => {
      const who = as(mode);
      keep(who, 'g-1');
      await withheldByAsk(who, 'g-1');
      keep(who, 'g-1');
      assert.equal(await inZip(who, 'g-1'), false, 'still held after a save with no mark');
      keep(who, 'g-1', { adultCheck: { state: 'passed', at: 2, inherited: true } });
      assert.equal(await inZip(who, 'g-1'), false, 'still held after an inherited pass');
      keep(who, 'g-1', { adultCheck: { state: 'passed', at: 2 } });
      assert.equal(await inZip(who, 'g-1'), false, 'still held after its own pass');
      assert.equal(await backupHeld(who), 1);
    });

    it(`${mode}: a hold that can't be written leaves the picture refused, and is written on the next ask`, async () => {
      const who = as(mode);
      keep(who, 'w-1');
      const db = m.db.getStudioDb();
      db.exec(`CREATE TRIGGER no_picture_check_hold BEFORE INSERT ON kv
        WHEN NEW.key = 'adult-held-register' AND NEW.json LIKE '%picture-check:%'
        BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
      const recorded = () => {
        refresh();
        return Object.keys(m.held.readAdultHeldRegister(who.userId).entries).some(id =>
          id.startsWith('picture-check:')
        );
      };
      const errors = mock.method(console, 'error', () => {});
      try {
        assert.equal((await ask(who, 'w-1')).status, 409);
        await answerChecks('flagged');
        assert.equal(recorded(), false, 'the hold was not written at the verdict');
        assert.equal((await ask(who, 'w-1')).status, 404);
        assert.equal(recorded(), false, 'nor on the next ask');
      } finally {
        errors.mock.restore();
      }
      db.exec('DROP TRIGGER no_picture_check_hold');
      assert.equal((await ask(who, 'w-1')).status, 404);
      // P3 item 5: its kept copy's own check, linked to the entry, holds it everywhere already
      // (written without the blocked row), so no picture-check: record is needed on this path.
      refresh();
      assert.equal(
        m.held.adultHeldIndexForUser(who.userId).held({ entryId: 'w-1' }),
        true,
        'held on the next ask'
      );
      assert.equal(await inZip(who, 'w-1'), false);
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
    // P3: its pass confirmed by the server's own check.
    serverConfirmed(who.userId, 'own-ok');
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
