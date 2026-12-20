import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const SAVED_ENV = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
};

let tempDir = '';

function restoreEnv() {
  for (const [key, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('/api/mcp/tokens route', async () => {
  const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
  const { listAuditLog } = await import('./audit-log');
  const { GET, POST, DELETE, OPTIONS } = await import('@/app/api/mcp/tokens/route');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-route-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    closeStudioDb();
  });

  afterEach(() => {
    closeStudioDb();
    restoreEnv();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = '';
    }
  });

  it('returns 405 on OPTIONS with no wildcard CORS', async () => {
    const res = await OPTIONS();
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('allow'), 'GET, POST, DELETE');
  });

  it('rejects requests carrying mcp_, pt_, or X-Prompt-Api-Token with 403', async () => {
    const cases: Array<Record<string, string>> = [
      { authorization: 'Bearer mcp_abc' },
      { authorization: 'Bearer pt_abc' },
      { 'x-prompt-api-token': 'secret' },
    ];
    for (const headers of cases) {
      const res = await GET(
        new Request('http://127.0.0.1:47832/api/mcp/tokens', {
          headers: { origin: 'http://127.0.0.1:47832', ...headers },
        })
      );
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('access-control-allow-origin'), null);
    }
  });

  it('enforces same-origin and rejects sec-fetch-site: none when auth is off', async () => {
    const noneRes = await POST(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'none',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'Bad', scopes: ['read:status'] }),
      })
    );
    assert.equal(noneRes.status, 403);

    const crossRes = await GET(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        headers: { origin: 'https://evil.example' },
      })
    );
    assert.equal(crossRes.status, 403);

    const badContentType = await POST(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:47832',
          'content-type': 'text/plain',
        },
        body: JSON.stringify({ label: 'Bad', scopes: ['read:status'] }),
      })
    );
    assert.equal(badContentType.status, 415);
  });

  it('creates, lists, and revokes a local token and logs to audit_log', async () => {
    const createRes = await POST(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:47832',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'Claude Code', scopes: ['read:status', 'read:gallery'] }),
      })
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get('access-control-allow-origin'), null);
    assert.equal(createRes.headers.get('cache-control'), 'private, no-store');
    const created = (await createRes.json()) as {
      token: { id: string; label: string; scopes: string[] };
      plaintext: string;
    };
    assert.match(created.plaintext, /^mcp_/);
    assert.equal(created.token.label, 'Claude Code');

    const listRes = await GET(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        headers: { origin: 'http://127.0.0.1:47832' },
      })
    );
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as { tokens: Array<{ id: string }>; authEnabled: boolean };
    assert.equal(listed.authEnabled, false);
    assert.equal(listed.tokens.length, 1);

    const delRes = await DELETE(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        method: 'DELETE',
        headers: {
          origin: 'http://127.0.0.1:47832',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ id: created.token.id }),
      })
    );
    assert.equal(delRes.status, 200);

    const actions = listAuditLog(10).map(entry => entry.action);
    assert.deepEqual(actions, ['mcp.token.revoke', 'mcp.token.create']);
  });

  it('returns 503 when server storage is disabled', async () => {
    delete process.env.PROMPT_DATA_DIR;
    const res = await GET(
      new Request('http://127.0.0.1:47832/api/mcp/tokens', {
        headers: { origin: 'http://127.0.0.1:47832' },
      })
    );
    assert.equal(res.status, 503);
  });
});
