/**
 * The operator's token (PROMPT_API_TOKEN) is compared in constant time everywhere the server reads
 * it (server-admin-server.ts isOperatorToken): the ComfyUI reader (file-access-server.ts
 * comfyRequester) and the job owner (file-owner-server.ts comfyOwnerOfRequest) answer as before,
 * and no server module compares the token with `===`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('./store');
  admin: typeof import('./server-admin-server');
  access: typeof import('../comfyui/file-access-server');
  owner: typeof import('../comfyui/file-owner-server');
  owners: typeof import('../sqlite/comfy-file-owners');
};
let m: Mods;

before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    auth: await import('./store'),
    admin: await import('./server-admin-server'),
    access: await import('../comfyui/file-access-server'),
    owner: await import('../comfyui/file-owner-server'),
    owners: await import('../sqlite/comfy-file-owners'),
  };
});

const TOKEN = 'operator-token-0123456789abcdef';
const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let tempDir = '';

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-operator-token-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  process.env.PROMPT_AUTH_ENABLED = 'true';
  process.env.PROMPT_API_TOKEN = TOKEN;
  m.db.closeStudioDb();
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

after(() => {
  m.db.closeStudioDb();
});

const request = (headers: Record<string, string>) =>
  new Request('http://castcut.test/api/comfyui/view', { headers });

describe('the operator token: compared in constant time, same answers', () => {
  it('isOperatorToken: only the token itself; empty or unset is never a match', () => {
    assert.equal(m.admin.isOperatorToken(TOKEN), true);
    assert.equal(m.admin.isOperatorToken(` ${TOKEN} `), true);
    assert.equal(m.admin.isOperatorToken(`${TOKEN.slice(0, -1)}x`), false);
    assert.equal(m.admin.isOperatorToken(`${TOKEN}0`), false);
    assert.equal(m.admin.isOperatorToken(''), false);
    assert.equal(m.admin.isOperatorToken(undefined), false);
    delete process.env.PROMPT_API_TOKEN;
    assert.equal(m.admin.isOperatorToken(''), false);
    assert.equal(m.admin.isOperatorToken(TOKEN), false);
  });

  it('the ComfyUI reader: the token by either header is the operator; a near miss is no one', () => {
    assert.deepEqual(m.access.comfyRequester(request({ authorization: `Bearer ${TOKEN}` })), {
      kind: 'operator',
    });
    assert.deepEqual(m.access.comfyRequester(request({ 'x-prompt-api-token': TOKEN })), {
      kind: 'operator',
    });
    assert.equal(
      m.access.comfyRequester(request({ authorization: `Bearer ${TOKEN.slice(0, -1)}x` })),
      null
    );
    assert.equal(m.access.comfyRequester(request({})), null);
  });

  it('the job owner: the token (Bearer) is the administrator; a near miss is no one', () => {
    assert.equal(
      m.owner.comfyOwnerOfRequest(request({ authorization: `Bearer ${TOKEN}` })),
      m.owners.COMFY_OWNER_ADMIN
    );
    assert.equal(
      m.owner.comfyOwnerOfRequest(request({ authorization: `Bearer ${TOKEN.slice(0, -1)}x` })),
      null
    );
    assert.equal(m.owner.comfyOwnerOfRequest(request({})), null);
  });

  it('no server module compares the token with === or !==', () => {
    const root = path.resolve(__dirname, '..', '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(full);
      }
    };
    walk(root);
    const plain =
      /(?:\bexpected|\bprovided|\btoken|bearerToken\([^)]*\))\s*[!=]==\s*(?:expected|provided)\b/;
    const offenders = files.filter(file => {
      const text = fs.readFileSync(file, 'utf8');
      return text.includes('PROMPT_API_TOKEN') && plain.test(text);
    });
    assert.deepEqual(
      offenders.map(file => path.relative(root, file)),
      []
    );
  });
});
