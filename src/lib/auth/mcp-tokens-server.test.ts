import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const SAVED_ENV = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
  PROMPT_API_TOKEN: process.env.PROMPT_API_TOKEN,
};

let tempDir = '';

function restoreEnv() {
  for (const [key, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('auth/mcp-tokens-server', async () => {
  const { closeStudioDb, getStudioDb } = await import('@/lib/sqlite/studio-db');
  const { resolveUserIdFromApiKey } = await import('./api-keys');
  const { listAuditLog } = await import('./audit-log');
  const {
    authorizeMcpRequest,
    createMcpToken,
    listMcpTokens,
    logMcpDenied,
    resetMcpDeniedLogThrottleForTests,
    revokeMcpToken,
    verifyMcpToken,
  } = await import('./mcp-tokens-server');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-tokens-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    delete process.env.PROMPT_API_TOKEN;
    closeStudioDb();
    resetMcpDeniedLogThrottleForTests();
  });

  afterEach(() => {
    closeStudioDb();
    restoreEnv();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = '';
    }
  });

  it('creates, hashes, verifies, lists, and revokes tokens; pt_ resolver rejects mcp_', () => {
    const created = createMcpToken({
      userId: '',
      label: '  Claude Desktop  ',
      scopes: ['read:status', 'invalid:scope', 'read:runs'],
    });
    assert.ok('plaintext' in created);
    assert.match(created.plaintext, /^mcp_/);
    assert.equal(created.record.label, 'Claude Desktop');
    assert.equal(created.record.prefix, created.plaintext.slice(0, 12));
    assert.deepEqual(created.record.scopes, ['read:status', 'read:runs']);

    // Stored hash only, never plaintext
    const row = getStudioDb()
      .prepare('SELECT hash FROM mcp_tokens WHERE id = ?')
      .get(created.record.id) as { hash: string };
    assert.equal(row.hash, createHash('sha256').update(created.plaintext).digest('hex'));
    assert.notEqual(row.hash, created.plaintext);

    // Rollback safety: existing pt_ API key resolver ignores mcp_ tokens
    assert.equal(resolveUserIdFromApiKey(created.plaintext), null);

    // Verify succeeds and records lastUsedAt
    const verified = verifyMcpToken(created.plaintext);
    assert.ok(verified);
    assert.equal(verified.id, created.record.id);
    assert.equal(typeof verified.lastUsedAt, 'number');

    // List returns active token only
    assert.equal(listMcpTokens('').length, 1);

    // Revoke immediately invalidates verification and removes from active list
    const revoked = revokeMcpToken('', created.record.id);
    assert.ok(revoked);
    assert.equal(typeof revoked.revokedAt, 'number');
    assert.equal(verifyMcpToken(created.plaintext), null);
    assert.equal(listMcpTokens('').length, 0);
  });

  it('rejects creating a token with no valid scopes', () => {
    const result = createMcpToken({ userId: '', label: 'Empty', scopes: ['nope'] });
    assert.ok('error' in result);
  });

  it('enforces auth-mode symmetry and allowlist/scope checks', () => {
    const localToken = createMcpToken({
      userId: '',
      label: 'Local',
      scopes: ['read:status'],
    });
    assert.ok('plaintext' in localToken);

    // Valid when auth is off on allowlisted route with matching scope
    const ok = authorizeMcpRequest({
      token: localToken.plaintext,
      method: 'GET',
      pathname: '/api/mcp/status',
      authEnabled: false,
    });
    assert.equal(ok.ok, true);

    // Local token rejected when sign-in is turned on
    const modeMismatch = authorizeMcpRequest({
      token: localToken.plaintext,
      method: 'GET',
      pathname: '/api/mcp/status',
      authEnabled: true,
    });
    assert.equal(modeMismatch.ok, false);
    if (!modeMismatch.ok) assert.equal(modeMismatch.status, 401);

    // Missing scope -> 403
    const missingScope = authorizeMcpRequest({
      token: localToken.plaintext,
      method: 'GET',
      pathname: '/api/mcp/runs',
      authEnabled: false,
    });
    assert.equal(missingScope.ok, false);
    if (!missingScope.ok) assert.equal(missingScope.status, 403);

    // Non-allowlisted route -> 403
    const disallowed = authorizeMcpRequest({
      token: localToken.plaintext,
      method: 'GET',
      pathname: '/api/storage',
      authEnabled: false,
    });
    assert.equal(disallowed.ok, false);
    if (!disallowed.ok) assert.equal(disallowed.status, 403);

    // User-bound token rejected when auth is off
    const userToken = createMcpToken({
      userId: 'user-1',
      label: 'SignedIn',
      scopes: ['read:status'],
    });
    assert.ok('plaintext' in userToken);
    const userOff = authorizeMcpRequest({
      token: userToken.plaintext,
      method: 'GET',
      pathname: '/api/mcp/status',
      authEnabled: false,
    });
    assert.equal(userOff.ok, false);
    if (!userOff.ok) assert.equal(userOff.status, 401);
  });

  it('throttles denied-token audit log writes per token, client, and route', () => {
    const created = createMcpToken({ userId: '', label: 'Poller', scopes: ['read:status'] });
    assert.ok('plaintext' in created);

    logMcpDenied({
      token: created.record,
      method: 'GET',
      pathname: '/api/storage',
      reason: 'denied',
      clientKey: '127.0.0.1',
    });
    logMcpDenied({
      token: created.record,
      method: 'GET',
      pathname: '/api/storage',
      reason: 'denied',
      clientKey: '127.0.0.1',
    });
    logMcpDenied({
      token: created.record,
      method: 'GET',
      pathname: '/api/settings/email',
      reason: 'denied',
      clientKey: '127.0.0.1',
    });

    const entries = listAuditLog(50);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]!.action, 'mcp.denied');
    assert.equal(entries[0]!.actorUsername, 'mcp:Poller');
  });
});
