/**
 * A mask upload with `originalRef` (/api/comfyui/upload, kind=mask): ComfyUI copies the original's
 * pixels into a new input file the uploader owns. The original is judged first — the owner rule,
 * then withheld and waiting — and a refusal copies nothing and records nothing. With sign-in off
 * and on.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const COMFY = 'http://127.0.0.1:8188';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  access: typeof import('./file-access-server');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
  upload: typeof import('../../app/api/comfyui/upload/route');
  inputs: typeof import('./comfy-input-upload-server');
};
let m: Mods;
let png: Buffer;
let mask: Buffer;
let tempDir = '';
let files: Map<string, Buffer>;
let maskPosts: string[] = [];

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    access: await import('./file-access-server'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
    upload: await import('../../app/api/comfyui/upload/route'),
    inputs: await import('./comfy-input-upload-server'),
  };
  png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#556677' } })
    .png()
    .toBuffer();
  mask = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  })
    .png()
    .toBuffer();
});

after(() => m.db.closeStudioDb());

/** A stand-in ComfyUI: GET/HEAD /view, POST /upload/mask (which copies the original). */
async function comfy(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input.toString());
  if (url.host !== '127.0.0.1:8188') return new Response('nope', { status: 404 });
  if (url.pathname === '/view') {
    const bytes = files.get(url.searchParams.get('filename') ?? '');
    if (!bytes) return new Response('nope', { status: 404 });
    return init?.method === 'HEAD'
      ? new Response(null, { headers: { 'content-length': String(bytes.length) } })
      : new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } });
  }
  if (url.pathname === '/upload/mask') {
    const form = init?.body as FormData;
    const image = form.get('image') as File;
    const ref = JSON.parse(String(form.get('original_ref'))) as { filename: string };
    maskPosts.push(ref.filename);
    files.set(image.name, files.get(ref.filename) ?? Buffer.alloc(0));
    return Response.json({ name: image.name, subfolder: '', type: 'input' });
  }
  return new Response('nope', { status: 404 });
}

function reset() {
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  m.inputs.forgetKnownComfyInputs();
}

beforeEach(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mask-original-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  files = new Map([
    ['mine.png', png],
    ['theirs.png', png],
  ]);
  maskPosts = [];
  globalThis.fetch = comfy as typeof fetch;
  reset();
  // An own upload gets the picture check (adult/tool-output-check.ts): a stand-in here, so the
  // test never asks a real model. Its owner may paint over it meanwhile.
  (await import('../adult/untraced-file-check-server')).setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ available: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => undefined,
  });
});

afterEach(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  await untraced.untracedChecksIdle();
  untraced.setUntracedCheckDepsForTests(null);
  globalThis.fetch = realFetch;
  reset();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function signIn(id: string): string {
  m.auth.upsertUser({
    id,
    username: id,
    password: `${id}-password-long-enough`,
    role: 'user',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  return `prompt-studio-session=${m.session.createSessionToken({ userId: id, username: id, role: 'user' })}`;
}

async function sendMask(
  original: string,
  cookie?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const form = new FormData();
  form.append('image', new File([new Uint8Array(mask)], 'mask.png', { type: 'image/png' }));
  form.append('kind', 'mask');
  form.append('originalRef', JSON.stringify({ filename: original, type: 'input', subfolder: '' }));
  const response = await m.upload.POST(
    new Request('http://castcut.test/api/comfyui/upload', {
      method: 'POST',
      body: form,
      ...(cookie ? { headers: { cookie } } : {}),
    })
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const input = (filename: string) => ({ filename, subfolder: '', type: 'input' });

function hold(owner: string | null, filename: string, state: 'pending' | 'withheld') {
  m.held.recordAdultHeldFile(owner, 'entry-source', { file: input(filename) }, state);
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

/** Owner rows on files other than the two originals (a copy made, and whose it is). */
function copiesOwned(): string[] {
  return [...files.keys()]
    .filter(name => name !== 'mine.png' && name !== 'theirs.png')
    .flatMap(name => m.owners.comfyFileOwners(input(name)).map(row => `${name}:${row.owner}`));
}

for (const mode of ['sign-in off', 'sign-in on'] as const) {
  describe(`a mask's original is judged before it is copied (${mode})`, () => {
    let me: string | null = null;
    let cookie: string | undefined;
    beforeEach(() => {
      process.env.PROMPT_AUTH_ENABLED = mode === 'sign-in on' ? 'true' : 'false';
      m.auth.invalidateAuthStoreCache();
      me = mode === 'sign-in on' ? 'alice' : null;
      cookie = me ? signIn(me) : undefined;
      if (mode === 'sign-in on') signIn('bob');
      m.owners.recordComfyFileOwner(input('mine.png'), me ?? '', 'upload');
      m.owners.recordComfyFileOwner(input('theirs.png'), 'bob', 'upload');
    });

    it(`${mode}: your own unheld picture is copied`, async () => {
      const answer = await sendMask('mine.png', cookie);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.deepEqual(maskPosts, ['mine.png']);
    });

    it(`${mode}: a withheld picture is refused, and nothing is copied`, async () => {
      hold(me, 'mine.png', 'withheld');
      const answer = await sendMask('mine.png', cookie);
      assert.equal(answer.status, 409, JSON.stringify(answer.body));
      assert.match(String(answer.body.error), /Nothing was copied/);
      assert.deepEqual(maskPosts, []);
      assert.deepEqual(copiesOwned(), []);
    });

    it(`${mode}: a picture waiting for its check is refused, and nothing is copied`, async () => {
      hold(me, 'mine.png', 'pending');
      const answer = await sendMask('mine.png', cookie);
      assert.equal(answer.status, 409, JSON.stringify(answer.body));
      assert.equal(answer.body.maskOriginal, 'waiting');
      assert.deepEqual(maskPosts, []);
      assert.deepEqual(copiesOwned(), []);
    });

    it(`${mode}: a name ComfyUI would read another folder from is refused`, async () => {
      const answer = await sendMask('mine.png [output]', cookie);
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.deepEqual(maskPosts, []);
    });

    if (mode === 'sign-in on') {
      it(`${mode}: another account's picture is not found, and nothing is copied`, async () => {
        const answer = await sendMask('theirs.png', cookie);
        assert.equal(answer.status, 404, JSON.stringify(answer.body));
        assert.deepEqual(maskPosts, []);
        assert.deepEqual(copiesOwned(), []);
      });

      it(`${mode}: the same mask on another account's copy already made is still refused`, async () => {
        // Bob copies his own picture first; ComfyUI then has the content-named result.
        const bob = signIn('bob');
        assert.equal((await sendMask('theirs.png', bob)).status, 200);
        assert.deepEqual(maskPosts, ['theirs.png']);
        const answer = await sendMask('theirs.png', cookie);
        assert.equal(answer.status, 404, JSON.stringify(answer.body));
        // Alice got no owner row on Bob's copy, and nothing was sent again.
        assert.equal(copiesOwned().filter(row => row.endsWith(':alice')).length, 0);
        assert.deepEqual(maskPosts, ['theirs.png']);
      });

      it(`${mode}: no one signed in is refused`, async () => {
        const answer = await sendMask('mine.png');
        assert.notEqual(answer.status, 200);
        assert.deepEqual(maskPosts, []);
      });
    } else {
      // Sign-in off: one local user, who may open every file (the owner rule's table); the held
      // rules still apply to a file once recorded as another account's.
      it(`${mode}: a file recorded as another account's is the local user's (owner rule), but a hold on it still refuses`, async () => {
        hold('bob', 'theirs.png', 'withheld');
        hold(null, 'theirs.png', 'withheld');
        const answer = await sendMask('theirs.png', cookie);
        assert.equal(answer.status, 409, JSON.stringify(answer.body));
        assert.deepEqual(maskPosts, []);
      });
    }
  });
}
