/**
 * #171: the server resumes its own work in-process, so nothing opens the API for "the server's own
 * calls". A header an earlier design used for them (x-castcut-internal-call), sent from this
 * machine, grants nothing: the request is refused as any other without sign-in or token.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { NextRequest } from 'next/server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'PROMPT_API_TOKEN', 'PROMPT_SESSION_SECRET'];
const SAVED = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
let tempDir = '';

describe('proxy: no header stands in for sign-in', async () => {
  const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
  const { createFirstAdmin, invalidateAuthStoreCache } = await import('./store');
  const { proxy } = await import('@/proxy');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-own-call-header-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    closeStudioDb();
    invalidateAuthStoreCache();
  });

  afterEach(() => {
    closeStudioDb();
    invalidateAuthStoreCache();
    for (const key of KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('a request with the x-castcut-internal-call header, from this machine, is still refused', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    delete process.env.PROMPT_API_TOKEN;
    createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' });
    for (const [method, route] of [
      ['GET', '/api/script-episode/writer?id=x'],
      ['POST', '/api/scene-runs/server'],
      ['POST', '/api/cut/renders'],
      ['POST', '/api/scene-runs/server/resume'],
      ['POST', '/api/script-episode/writer/resume'],
    ] as const) {
      const req = new NextRequest(`http://127.0.0.1:47832${route}`, {
        method,
        headers: {
          'x-castcut-internal-call': 'a'.repeat(64),
          'x-forwarded-for': '127.0.0.1',
        },
      });
      const res = proxy(req);
      assert.equal(res.status, 401, `${method} ${route}`);
    }
  });
});
