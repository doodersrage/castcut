/**
 * Who a ComfyUI file read is for (file-read-server.ts): the request's requester, a server job's
 * recorded owner, and nobody (refused) when neither can be told with sign-in on.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  owners: typeof import('../sqlite/comfy-file-owners');
  auth: typeof import('../auth/store');
  ownerCtx: typeof import('./file-owner-server');
  access: typeof import('./file-access-server');
  read: typeof import('./file-read-server');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    owners: await import('../sqlite/comfy-file-owners'),
    auth: await import('../auth/store'),
    ownerCtx: await import('./file-owner-server'),
    access: await import('./file-access-server'),
    read: await import('./file-read-server'),
  };
});

const ENV_KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'COMFYUI_API_URL'] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let tempDir = '';

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-file-reader-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
  delete process.env.PROMPT_AUTH_ENABLED;
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
  m.access.resetComfyFileAccessMemo();
  m.auth.invalidateAuthStoreCache();
});

afterEach(() => {
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => m.db.closeStudioDb());

function signIn(...names: string[]) {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  names.forEach((name, index) =>
    m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: index === 0 ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    })
  );
}

describe('comfyReaderFor / comfyReaderForOwner', () => {
  it('sign-in off: always the local user', () => {
    assert.deepEqual(m.read.comfyReaderFor({}), { kind: 'local' });
    assert.deepEqual(m.read.comfyReaderFor({ userId: 'x' }), { kind: 'local' });
    assert.deepEqual(m.read.comfyReaderForOwner('alice'), { kind: 'local' });
  });

  it('sign-in on: the user named, an explicit reader, or nobody', () => {
    signIn('admin', 'bob');
    assert.deepEqual(m.read.comfyReaderFor({ userId: 'bob' }), { kind: 'user', id: 'bob' });
    assert.equal(m.read.comfyReaderFor({}), null);
    assert.equal(m.read.comfyReaderFor({ userId: null }), null);
    assert.deepEqual(m.read.comfyReaderFor({ reader: { kind: 'operator' }, userId: 'bob' }), {
      kind: 'operator',
    });
    assert.equal(m.read.comfyReaderFor({ reader: null, userId: 'bob' }), null);
  });

  it('inside a server job: its recorded owner', () => {
    signIn('admin', 'alice');
    assert.deepEqual(
      m.ownerCtx.runAsComfyOwner('alice', () => m.read.comfyReaderFor({})),
      { kind: 'user', id: 'alice' }
    );
    // No owner recorded (work from sign-in off): the administrators'.
    assert.deepEqual(
      m.ownerCtx.runAsComfyOwner('', () => m.read.comfyReaderFor({})),
      { kind: 'user', id: 'admin' }
    );
    // Queued with the service token: the operator's reach.
    assert.deepEqual(m.read.comfyReaderForOwner(m.owners.COMFY_OWNER_ADMIN), { kind: 'operator' });
  });
});

describe('refuseUnreadableComfyUrls', () => {
  it('a ComfyUI file someone else owns: 404; data, public and own addresses: on', async () => {
    signIn('admin', 'alice', 'bob');
    m.owners.recordComfyJobOwner('p1', 'alice');
    m.owners.recordComfyJobOutputs('p1', [{ filename: 'a.png', subfolder: '', type: 'output' }]);
    const bob = { kind: 'user', id: 'bob' } as const;
    const alice = { kind: 'user', id: 'alice' } as const;
    const hers = '/api/comfyui/view?filename=a.png&subfolder=&type=output';
    assert.equal((await m.read.refuseUnreadableComfyUrls(bob, [hers]))?.status, 404);
    assert.equal(
      (await m.read.refuseUnreadableComfyUrls(bob, ['http://127.0.0.1:8188/view?filename=a.png']))
        ?.status,
      404
    );
    assert.equal(await m.read.refuseUnreadableComfyUrls(alice, [hers]), null);
    assert.equal(
      await m.read.refuseUnreadableComfyUrls(bob, [
        'data:image/png;base64,AA==',
        'https://example.com/view?filename=a.png',
        undefined,
      ]),
      null
    );
    assert.equal((await m.read.refuseUnreadableComfyUrls(null, [hers]))?.status, 404);
  });
});
