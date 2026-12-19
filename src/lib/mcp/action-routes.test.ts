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

describe('mcp/action-routes', async () => {
  const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
  const { writeSceneRun } = await import('@/lib/sqlite/scene-runs');
  const { createFirstAdmin, invalidateAuthStoreCache, upsertUser } =
    await import('@/lib/auth/store');
  const { listAuditLog } = await import('@/lib/auth/audit-log');
  const { createMcpToken } = await import('@/lib/auth/mcp-tokens-server');
  const runActionRoute = await import('@/app/api/mcp/runs/[id]/action/route');
  const { startServerRunFromPage } = await import('@/lib/day/run-service-server');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-actions-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    closeStudioDb();
    invalidateAuthStoreCache();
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

  it('requires confirm: true and application/json on the run action route', async () => {
    const token = createMcpToken({ userId: '', label: 'Act', scopes: ['write:runs'] });
    assert.ok('plaintext' in token);
    const params = { params: Promise.resolve({ id: 'r-1' }) };

    const noConfirm = await runActionRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-1/action', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'pause' }),
      }),
      params
    );
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.headers.get('access-control-allow-origin'), null);

    const badCt = await runActionRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-1/action', {
        method: 'POST',
        headers: { authorization: `Bearer ${token.plaintext}`, 'content-type': 'text/plain' },
        body: JSON.stringify({ confirm: true, action: 'pause' }),
      }),
      { params: Promise.resolve({ id: 'r-1' }) }
    );
    assert.equal(badCt.status, 415);

    const opt = await runActionRoute.OPTIONS();
    assert.equal(opt.status, 405);
    assert.equal(opt.headers.get('allow'), 'POST');
  });

  it('enforces strict own-scope lookup on run action and 409 when not rendering', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const admin = createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' });
    const other = upsertUser({
      username: 'other',
      password: 'StrongPassword123!',
      role: 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    });
    writeSceneRun(`user:${admin.id}`, {
      id: 'r-mine',
      castId: 'c1',
      items: [],
      updatedAt: 100,
    });
    writeSceneRun(`user:${other.id}`, {
      id: 'r-other',
      castId: 'c2',
      items: [],
      updatedAt: 200,
    });

    const token = createMcpToken({ userId: admin.id, label: 'RunCtl', scopes: ['write:runs'] });
    assert.ok('plaintext' in token);

    const otherRes = await runActionRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-other/action', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: true, action: 'pause' }),
      }),
      { params: Promise.resolve({ id: 'r-other' }) }
    );
    assert.equal(otherRes.status, 404);

    const pauseRes = await runActionRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-mine/action', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: true, action: 'pause' }),
      }),
      { params: Promise.resolve({ id: 'r-mine' }) }
    );
    assert.equal(pauseRes.status, 409);

    const logs = listAuditLog(10);
    assert.equal(logs[0]?.action, 'mcp.action.run_pause');
    assert.equal(logs[0]?.details?.includes(token.plaintext), false);
  });

  it('start: same answer as the page for no bundle and for another user run; a blocked account is refused', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const admin = createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' });
    const blocked = upsertUser({
      username: 'blocked',
      password: 'StrongPassword123!',
      role: 'user',
      groupIds: [],
      blockedFeatures: ['play'],
      enabled: true,
    });
    writeSceneRun(`user:${admin.id}`, { id: 'r-mine', castId: 'c1', items: [], updatedAt: 100 });
    writeSceneRun(`user:${blocked.id}`, { id: 'r-b', castId: 'c2', items: [], updatedAt: 100 });

    const start = (plaintext: string, id: string) =>
      runActionRoute.POST(
        new Request(`http://127.0.0.1:47832/api/mcp/runs/${id}/action`, {
          method: 'POST',
          headers: { authorization: `Bearer ${plaintext}`, 'content-type': 'application/json' },
          body: JSON.stringify({ confirm: true, action: 'start' }),
        }),
        { params: Promise.resolve({ id }) }
      );

    const mine = createMcpToken({ userId: admin.id, label: 'Start', scopes: ['write:runs'] });
    assert.ok('plaintext' in mine);
    // No bundle sent for the run: the page's own start answers 404 the same way.
    const noBundle = await start(mine.plaintext, 'r-mine');
    assert.equal(noBundle.status, 404);
    const direct = await startServerRunFromPage(`user:${admin.id}`, 'r-mine', 'http://127.0.0.1');
    assert.equal(direct.ok, false);
    assert.equal(!direct.ok && direct.status, 404);
    // Another user's run is not found.
    assert.equal((await start(mine.plaintext, 'r-b')).status, 404);

    // An account with Play blocked can't start a run through MCP, and it is logged.
    const theirs = createMcpToken({ userId: blocked.id, label: 'B', scopes: ['write:runs'] });
    assert.ok('plaintext' in theirs);
    const refused = await start(theirs.plaintext, 'r-b');
    assert.equal(refused.status, 403);
    const logs = listAuditLog(10);
    assert.equal(logs[0]?.action, 'mcp.action.run_start');
    assert.equal(logs[0]?.details?.includes('blocked:play'), true);
    // Stopping is still allowed (nothing is rendering: 409, not 403).
    const pause = await runActionRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-b/action', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${theirs.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: true, action: 'pause' }),
      }),
      { params: Promise.resolve({ id: 'r-b' }) }
    );
    assert.equal(pause.status, 409);
  });
});
