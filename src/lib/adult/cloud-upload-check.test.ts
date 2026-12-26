/**
 * Cloud engine uploads (/api/fal/upload, /api/replicate/upload, /api/runway/upload,
 * /api/luma/upload): the bytes the page sends get the picture check themselves before they go,
 * whatever source the page names (here: none). Clean goes; flagged waits (409, Retry-After), then
 * goes once the background check clears it or stays when that check withholds it; a check that
 * can't run waits; bytes the held list holds by content stay. Each with sign-in off and on. The
 * picture check and the vision model are stand-ins: nothing reaches a model or a cloud engine.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

type Route = { POST: (request: Request) => Promise<Response> };
type Mods = {
  ready: typeof import('./picture-check-ready-server');
  untraced: typeof import('./untraced-file-check-server');
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  access: typeof import('../comfyui/file-access-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
  check: typeof import('../gallery/adult-check');
  cloud: typeof import('./cloud-upload-check-server');
  routes: Record<string, Route>;
};
let m: Mods;

before(async () => {
  m = {
    ready: await import('./picture-check-ready-server'),
    untraced: await import('./untraced-file-check-server'),
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    access: await import('../comfyui/file-access-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
    check: await import('../gallery/adult-check'),
    cloud: await import('./cloud-upload-check-server'),
    routes: {
      fal: await import('../../app/api/fal/upload/route'),
      replicate: await import('../../app/api/replicate/upload/route'),
      runway: await import('../../app/api/runway/upload/route'),
      luma: await import('../../app/api/luma/upload/route'),
      grok: await import('../../app/api/grok/upload/route'),
      gemini: await import('../../app/api/gemini/upload/route'),
      openai: await import('../../app/api/openai/upload/route'),
    },
  };
});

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

/** What the stand-in picture check reads, and what the stand-in vision model answers. */
let readAs: 'clean' | 'flagged' | 'fail' | 'slow' = 'clean';
/** 'slow' reads wait here until released (with a flagged answer). */
const slowReads: Array<() => void> = [];
let gate: 'pass' | 'fail' | 'cannot-run' | 'slow' = 'pass';
/** 'slow' gate answers wait here until released (with a pass). */
const slowGates: Array<() => void> = [];
let classified = 0;
let asked = 0;

function standIns() {
  readAs = 'clean';
  gate = 'pass';
  classified = 0;
  asked = 0;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => {
      classified += 1;
      if (readAs === 'fail') throw new Error('the picture check model is not installed');
      if (readAs === 'slow') await new Promise<void>(resolve => slowReads.push(resolve));
      return readAs === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 };
    },
    ask: async () => {
      asked += 1;
      if (gate === 'slow') {
        await new Promise<void>(resolve => slowGates.push(resolve));
        return { available: true, reply: 'PASS' } as never;
      }
      return (
        gate === 'cannot-run'
          ? { available: false, why: 'no vision model', reply: null }
          : { available: true, reply: gate === 'pass' ? 'PASS' : 'FAIL' }
      ) as never;
    },
    askClip: async () => null,
    passes: reply => (reply as unknown) === 'PASS',
    log: () => {},
  });
}

const refresh = () => {
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-cloud-upload-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
  process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.PROMPT_SERVER_STORAGE = 'true';
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  resetStores();
  standIns();
  m.ready.setPictureCheckReadyForTests(true);
  // Nothing leaves the test.
  globalThis.fetch = (async () => new Response('nope', { status: 404 })) as typeof fetch;
});

afterEach(async () => {
  // Whatever still waits (or is queued behind it) answers at once.
  readAs = 'clean';
  gate = 'pass';
  for (const release of slowReads.splice(0)) release();
  for (const release of slowGates.splice(0)) release();
  m.cloud.setCloudUploadBytesCapForTests(null);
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

/** Who uploads: null with sign-in off; a signed-in user's cookie with it on. */
function as(mode: Mode): { userId: string | null; headers: Record<string, string> } {
  if (mode === 'sign-in off') return { userId: null, headers: {} };
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const user = m.auth.upsertUser({
    id: 'alice',
    username: 'alice',
    password: 'alice-password-long-enough',
    role: 'user',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  const session = m.session.createSessionToken({
    userId: user.id,
    username: user.username,
    role: user.role,
  });
  return { userId: user.id, headers: { cookie: `prompt-studio-session=${session}` } };
}

/** A 1x1 PNG; `tint` changes its bytes so each test has its own content. */
function png(tint: number): Buffer {
  const base = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  // Bytes after the image's end: the same picture, other content.
  return Buffer.concat([base, Buffer.from(` ${tint}`, 'latin1')]);
}

/** The page's upload: bytes only, no source named. */
function upload(route: string, bytes: Buffer, headers: Record<string, string>) {
  return m.routes[route]!.POST(
    new Request(`http://castcut.test/api/${route}/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ image: `data:image/png;base64,${bytes.toString('base64')}` }),
    })
  );
}

async function expectWaiting(response: Response) {
  assert.equal(response.status, 409);
  assert.ok(Number(response.headers.get('Retry-After')) > 0, 'Retry-After');
  const body = (await response.json()) as { error: string; untracedWaiting?: number; name?: string };
  assert.match(body.error, /1 uploaded picture is waiting for the picture check/);
  assert.equal(body.untracedWaiting, 1);
  assert.equal(body.name, undefined, 'nothing stored for the engine');
}

async function expectHeld(response: Response) {
  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: string; name?: string };
  assert.equal(body.error, m.check.adultHeldUploadMessage());
  assert.equal(body.name, undefined, 'nothing stored for the engine');
}

async function expectGoes(response: Response) {
  const body = (await response.json()) as { name?: string; error?: string };
  assert.equal(response.status, 200, body.error);
  assert.ok(body.name, 'stored for the engine');
}

const settled = async () => {
  await m.untraced.untracedChecksIdle();
  refresh();
};

let tint = 0;

const ROUTES = ['fal', 'replicate', 'runway', 'luma', 'grok', 'gemini', 'openai'];

for (const route of ROUTES) {
  for (const mode of MODES) {
    describe(`/api/${route}/upload (${mode}): the bytes get the picture check`, () => {
      it('clean: goes, read once', async () => {
        const who = as(mode);
        const bytes = png((tint += 1));
        await expectGoes(await upload(route, bytes, who.headers));
        assert.equal(classified, 1);
        // The answer is kept by content: the same bytes again go without another read.
        await expectGoes(await upload(route, bytes, who.headers));
        assert.equal(classified, 1);
      });

      it('flagged: waits, then goes once the background check clears it', async () => {
        const who = as(mode);
        readAs = 'flagged';
        gate = 'pass';
        const bytes = png((tint += 1));
        await expectWaiting(await upload(route, bytes, who.headers));
        await settled();
        assert.equal(asked, 1, 'the full check ran in the background');
        assert.equal(classified, 1, 'the read made on upload is not made again');
        await expectGoes(await upload(route, bytes, who.headers));
      });

      it('flagged: waits, then stays once the background check withholds it', async () => {
        const who = as(mode);
        readAs = 'flagged';
        gate = 'fail';
        const bytes = png((tint += 1));
        await expectWaiting(await upload(route, bytes, who.headers));
        await settled();
        await expectHeld(await upload(route, bytes, who.headers));
      });

      it("the check can't run: waits, and still waits when asked again", async () => {
        const who = as(mode);
        readAs = 'fail';
        gate = 'cannot-run';
        const bytes = png((tint += 1));
        await expectWaiting(await upload(route, bytes, who.headers));
        await settled();
        await expectWaiting(await upload(route, bytes, who.headers));
      });

      it("the check's model isn't in place: waits without a read on upload", async () => {
        const who = as(mode);
        m.ready.setPictureCheckReadyForTests(false);
        // A read now would wait on the model: the upload must answer without one.
        readAs = 'slow';
        gate = 'cannot-run';
        const bytes = png((tint += 1));
        const response = await Promise.race([
          upload(route, bytes, who.headers),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 2000)),
        ]);
        assert.ok(response, 'answered without waiting on a read');
        await expectWaiting(response);
        for (const release of slowReads.splice(0)) release();
        await settled();
        await expectWaiting(await upload(route, bytes, who.headers));
      });

      it('Heal & ready counts a waiting upload, for its user and the administrator', async () => {
        const who = as(mode);
        readAs = 'flagged';
        gate = 'slow';
        const bytes = png((tint += 1));
        await expectWaiting(await upload(route, bytes, who.headers));
        refresh();
        assert.equal(m.held.adultPendingCountForUser(who.userId), 1, 'its user');
        assert.equal(m.held.adultPendingCountForUser('root-admin'), 1, 'the administrator');
        assert.equal(m.held.adultPendingCountForUser(null), 1, 'sign-in off');
        for (const release of slowGates.splice(0)) release();
        await settled();
        assert.equal(m.held.adultPendingCountForUser(who.userId), 0, 'cleared');
        assert.equal(m.held.adultPendingCountForUser('root-admin'), 0);
      });

      it('over the memory cap: waits, not queued; a later retry queues it', async () => {
        const who = as(mode);
        readAs = 'flagged';
        gate = 'slow';
        const first = png((tint += 1));
        const second = png((tint += 1));
        // Room for one upload's bytes, not two.
        m.cloud.setCloudUploadBytesCapForTests(first.byteLength + second.byteLength - 1);
        await expectWaiting(await upload(route, first, who.headers));
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(asked, 1, 'the first is being checked');
        assert.equal(m.cloud.cloudUploadBytesHeld(), first.byteLength);
        await expectWaiting(await upload(route, second, who.headers));
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(asked, 1, 'the second is not queued');
        assert.equal(m.cloud.cloudUploadBytesHeld(), first.byteLength, 'its bytes not kept');
        // The first's check passes: its bytes are let go, and there is room again.
        for (const release of slowGates.splice(0)) release();
        await settled();
        assert.equal(m.cloud.cloudUploadBytesHeld(), 0);
        await expectGoes(await upload(route, first, who.headers));
        gate = 'pass';
        await expectWaiting(await upload(route, second, who.headers));
        await settled();
        assert.equal(asked, 2, 'the retry queued it');
        assert.equal(m.cloud.cloudUploadBytesHeld(), 0);
        await expectGoes(await upload(route, second, who.headers));
      });

      it('bytes the held list holds by content: stay, not read', async () => {
        const who = as(mode);
        const bytes = png((tint += 1));
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        m.held.recordAdultHeldFile(
          who.userId ?? '',
          'take-1',
          { file: { filename: 'take-1.png', subfolder: '', type: 'output' }, sha256 },
          'withheld'
        );
        refresh();
        await expectHeld(await upload(route, bytes, who.headers));
        assert.equal(classified, 0);
      });

      // Sent as bytes alone.
      for (const state of ['pending', 'withheld'] as const) {
        const take = (bytes: Buffer, owner: string | null) => {
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          const file = { filename: `take-${sha256.slice(0, 8)}.png`, subfolder: '', type: 'output' };
          m.held.recordAdultHeldFile(owner ?? '', 'take-2', { file, sha256 }, state);
          refresh();
        };
        it(`the bytes of a ${state} take: they stay`, async () => {
          const who = as(mode);
          const bytes = png((tint += 1));
          take(bytes, who.userId);
          await expectHeld(await upload(route, bytes, who.headers));
          assert.equal(classified, 0);
        });

        it(`a smaller picture of a ${state} take: its own check decides`, async () => {
          const who = as(mode);
          take(png((tint += 1)), who.userId);
          readAs = 'flagged';
          gate = 'fail';
          const smaller = png((tint += 1));
          await expectWaiting(await upload(route, smaller, who.headers));
          await settled();
          await expectHeld(await upload(route, smaller, who.headers));
        });
      }
    });
  }
}
