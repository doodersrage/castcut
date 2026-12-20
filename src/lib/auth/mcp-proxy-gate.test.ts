import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { NextRequest } from 'next/server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const SAVED_ENV = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
  PROMPT_API_TOKEN: process.env.PROMPT_API_TOKEN,
  PROMPT_SESSION_SECRET: process.env.PROMPT_SESSION_SECRET,
};

let tempDir = '';

function restoreEnv() {
  for (const [key, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('proxy MCP token gate', async () => {
  const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
  const { createFirstAdmin, invalidateAuthStoreCache, upsertUser } = await import('./store');
  const { createSessionToken } = await import('./session');
  const { SESSION_COOKIE_NAME } = await import('./config');
  const { createMcpToken, resetMcpDeniedLogThrottleForTests } = await import('./mcp-tokens-server');
  const { proxy } = await import('@/proxy');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-proxy-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    delete process.env.PROMPT_API_TOKEN;
    process.env.PROMPT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    closeStudioDb();
    invalidateAuthStoreCache();
    resetMcpDeniedLogThrottleForTests();
  });

  afterEach(() => {
    closeStudioDb();
    invalidateAuthStoreCache();
    restoreEnv();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = '';
    }
  });

  it('allows valid mcp_ token on allowlisted route even when PROMPT_API_TOKEN is set', () => {
    process.env.PROMPT_API_TOKEN = 'operator-secret-token-123456';
    const created = createMcpToken({ userId: '', label: 'Desk', scopes: ['read:status'] });
    assert.ok('plaintext' in created);

    const req = new NextRequest('http://127.0.0.1:47832/api/mcp/status', {
      method: 'GET',
      headers: { authorization: `Bearer ${created.plaintext}` },
    });
    const res = proxy(req);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  it('rejects mcp_ token on non-allowlisted routes with 403 and no wildcard CORS', () => {
    const created = createMcpToken({
      userId: '',
      label: 'Desk',
      scopes: ['read:status', 'read:runs', 'read:gallery'],
    });
    assert.ok('plaintext' in created);

    for (const [method, url] of [
      ['GET', 'http://127.0.0.1:47832/api/storage'],
      ['GET', 'http://127.0.0.1:47832/api/settings/email'],
      ['GET', 'http://127.0.0.1:47832/api/mcp/tokens'],
      ['POST', 'http://127.0.0.1:47832/api/mcp/tokens'],
      ['GET', 'http://127.0.0.1:47832/api/health'],
      ['GET', 'http://127.0.0.1:47832/play'],
    ] as const) {
      const req = new NextRequest(url, {
        method,
        headers: {
          authorization: `Bearer ${created.plaintext}`,
          origin: 'http://127.0.0.1:47832',
        },
      });
      const res = proxy(req);
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(res.headers.get('access-control-allow-origin'), null);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    }
  });

  it('rejects invalid mcp_ token with 401 and never falls back to same-origin or cookies', () => {
    const req = new NextRequest('http://127.0.0.1:47832/api/mcp/status', {
      method: 'GET',
      headers: {
        authorization: 'Bearer mcp_invalid_token_value',
        origin: 'http://127.0.0.1:47832',
        'sec-fetch-site': 'same-origin',
      },
    });
    const res = proxy(req);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  it('cannot escalate when paired with a valid admin session cookie, disabled user, or blocked feature', () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const admin = createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' });
    const sessionToken = createSessionToken({
      sessionId: 'sess-1',
      userId: admin.id,
      username: admin.username,
      role: 'admin',
    });
    const created = createMcpToken({
      userId: admin.id,
      label: 'ReadStatus',
      scopes: ['read:status'],
    });
    assert.ok('plaintext' in created);

    // Paired with valid admin session cookie: still 403 on non-allowlisted /api/storage
    const escalated = proxy(
      new NextRequest('http://127.0.0.1:47832/api/storage', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${created.plaintext}`,
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
      })
    );
    assert.equal(escalated.status, 403);
    assert.equal(escalated.headers.get('access-control-allow-origin'), null);

    // Blocked feature -> 403 on /api/mcp/queue (requires comfyui-api)
    const member = upsertUser({
      username: 'member',
      password: 'StrongPassword123!',
      role: 'user',
      groupIds: [],
      enabled: true,
      blockedFeatures: ['comfyui-api'],
    });
    const memberToken = createMcpToken({
      userId: member.id,
      label: 'Member',
      scopes: ['read:status'],
    });
    assert.ok('plaintext' in memberToken);
    const blockedRes = proxy(
      new NextRequest('http://127.0.0.1:47832/api/mcp/queue', {
        method: 'GET',
        headers: { authorization: `Bearer ${memberToken.plaintext}` },
      })
    );
    assert.equal(blockedRes.status, 403);

    // Disabled user -> 401
    upsertUser({
      id: member.id,
      username: 'member',
      role: 'user',
      groupIds: [],
      blockedFeatures: ['comfyui-api'],
      enabled: false,
    });
    invalidateAuthStoreCache();
    const disabledRes = proxy(
      new NextRequest('http://127.0.0.1:47832/api/mcp/status', {
        method: 'GET',
        headers: { authorization: `Bearer ${memberToken.plaintext}` },
      })
    );
    assert.equal(disabledRes.status, 401);
  });
});
