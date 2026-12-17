import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let lastQueueCall: { body: unknown; prompt: string; access: unknown } | null = null;
const queueTakeToComfyUi = mock.fn(async (body: unknown, prompt: string, access: unknown) => {
  lastQueueCall = { body, prompt, access };
  return { ok: true, promptId: 'prompt-mcp-1', comfyUrl: 'http://127.0.0.1:8188' };
});

mock.module('@/lib/comfyui/queue-take-server', {
  namedExports: { queueTakeToComfyUi },
});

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
  const { comfyJobOwners } = await import('@/lib/sqlite/comfy-file-owners');
  const { createFirstAdmin, invalidateAuthStoreCache, upsertUser } =
    await import('@/lib/auth/store');
  const { listAuditLog } = await import('@/lib/auth/audit-log');
  const { createMcpToken } = await import('@/lib/auth/mcp-tokens-server');
  const queueStillRoute = await import('@/app/api/mcp/queue/still/route');
  const runActionRoute = await import('@/app/api/mcp/runs/[id]/action/route');
  const recheckRoute = await import('@/app/api/mcp/gallery/recheck/route');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-actions-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    closeStudioDb();
    invalidateAuthStoreCache();
    lastQueueCall = null;
    queueTakeToComfyUi.mock.resetCalls();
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

  it('requires confirm: true and application/json on POST action routes', async () => {
    const token = createMcpToken({ userId: '', label: 'Act', scopes: ['write:queue'] });
    assert.ok('plaintext' in token);

    const noConfirm = await queueStillRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/queue/still', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ prompt: 'a cat' }),
      })
    );
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.headers.get('access-control-allow-origin'), null);

    const badCt = await queueStillRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/queue/still', {
        method: 'POST',
        headers: { authorization: `Bearer ${token.plaintext}`, 'content-type': 'text/plain' },
        body: JSON.stringify({ confirm: true, prompt: 'a cat' }),
      })
    );
    assert.equal(badCt.status, 415);

    const opt = await queueStillRoute.OPTIONS();
    assert.equal(opt.status, 405);
    assert.equal(opt.headers.get('allow'), 'POST');
  });

  it('queues a still stripping untrusted fields, records owner, and logs audit without prompt text', async () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const user = createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' });
    const token = createMcpToken({ userId: user.id, label: 'QStill', scopes: ['write:queue'] });
    assert.ok('plaintext' in token);

    const res = await queueStillRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/queue/still', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          confirm: true,
          prompt: 'secret sunflower garden',
          seed: 42,
          comfy: { apiUrl: 'http://evil.example:9999' },
          engineUrl: 'http://evil.example:9999',
          workflowJson: '{"evil":true}',
        }),
      })
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.promptId, 'prompt-mcp-1');
    assert.equal('comfyUrl' in body, false);
    assert.equal('engineUrl' in body, false);

    assert.ok(lastQueueCall);
    assert.equal(lastQueueCall.prompt, 'secret sunflower garden');
    const forwardedBody = lastQueueCall.body as Record<string, unknown>;
    assert.equal('comfy' in forwardedBody, false);
    assert.equal('engineUrl' in forwardedBody, false);
    assert.equal('workflowJson' in forwardedBody, false);
    assert.deepEqual(comfyJobOwners('prompt-mcp-1'), [user.id]);

    const logs = listAuditLog(10);
    assert.equal(logs[0]?.action, 'mcp.action.queue_still');
    assert.equal(logs[0]?.details?.includes('sunflower'), false);
    assert.equal(logs[0]?.details?.includes(token.plaintext), false);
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
  });

  it('recheck returns 404 when entry has no kept durable copy and rejects wrong scope', async () => {
    const readOnly = createMcpToken({ userId: '', label: 'RO', scopes: ['read:gallery'] });
    const writer = createMcpToken({ userId: '', label: 'RW', scopes: ['write:recheck'] });
    assert.ok('plaintext' in readOnly && 'plaintext' in writer);

    const denied = await recheckRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/gallery/recheck', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${readOnly.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: true, entryId: 'missing-id' }),
      })
    );
    assert.equal(denied.status, 403);

    const missing = await recheckRoute.POST(
      new Request('http://127.0.0.1:47832/api/mcp/gallery/recheck', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${writer.plaintext}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: true, entryId: 'missing-id' }),
      })
    );
    assert.equal(missing.status, 404);
  });
});
