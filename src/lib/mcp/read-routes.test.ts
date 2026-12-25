import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const SAVED_ENV = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
  COMFYUI_API_URL: process.env.COMFYUI_API_URL,
};

let tempDir = '';
const originalFetch = globalThis.fetch;

function restoreEnv() {
  for (const [key, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('mcp/read-routes and formatters', async () => {
  const { closeStudioDb, encodeJson, getStudioDb } = await import('@/lib/sqlite/studio-db');
  const { writeSceneRun } = await import('@/lib/sqlite/scene-runs');
  const { createFirstAdmin, invalidateAuthStoreCache, upsertUser } =
    await import('@/lib/auth/store');
  const { createMcpToken } = await import('@/lib/auth/mcp-tokens-server');
  const {
    MCP_RUN_LOG_MAX,
    formatMcpRunLog,
    projectMcpGalleryEntry,
    sanitizeMcpLogDetail,
    summarizeMcpRun,
  } = await import('./read-format');
  const runsRoute = await import('@/app/api/mcp/runs/route');
  const runDetailRoute = await import('@/app/api/mcp/runs/[id]/route');
  const galleryRoute = await import('@/app/api/mcp/gallery/route');
  const queueRoute = await import('@/app/api/mcp/queue/route');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-reads-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
    closeStudioDb();
    invalidateAuthStoreCache();
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    closeStudioDb();
    invalidateAuthStoreCache();
    restoreEnv();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = '';
    }
  });

  it('sanitizes run log details by redacting URLs, paths, and capping length', () => {
    const cleaned = sanitizeMcpLogDetail(
      'Failed loading http://10.0.0.5:8188/view?x=1 from /mnt/local-backup/secret/file.png\n    at foo (/app/x.ts:1:1)'
    );
    assert.ok(cleaned);
    assert.equal(cleaned.includes('10.0.0.5'), false);
    assert.equal(cleaned.includes('/mnt/local-backup'), false);
    assert.equal(cleaned.includes('at foo'), false);
    assert.equal(cleaned.includes('[redacted]'), true);
    assert.equal(sanitizeMcpLogDetail('   '), undefined);
  });

  it('summarizes runs and caps What it did logs at MCP_RUN_LOG_MAX', () => {
    const log = Array.from({ length: 250 }, (_, i) => ({
      at: 1000 + i,
      event: 'landed',
      sceneId: `s-${i}`,
      detail: `entry ${i}`,
    }));
    const run = {
      id: 'run-1',
      castId: 'cast-1',
      scriptId: 'script-1',
      label: 'Morning run',
      state: 'done',
      items: [{ sceneId: 's-1', include: true }],
      updatedAt: 5000,
      log,
      hugeBlob: 'should-not-appear',
    };
    const summary = summarizeMcpRun(run);
    assert.deepEqual(summary, {
      id: 'run-1',
      castId: 'cast-1',
      scriptId: 'script-1',
      label: 'Morning run',
      state: 'done',
      itemCount: 1,
      updatedAt: 5000,
    });
    const formatted = formatMcpRunLog(run, { limit: 999 });
    assert.equal(formatted.total, 250);
    assert.equal(formatted.truncated, true);
    assert.equal(formatted.entries.length, MCP_RUN_LOG_MAX);
    assert.equal(formatted.entries[0]!.at, 1050);
  });

  it('excludes pending, classify-pending, unchecked, and withheld gallery entries', () => {
    const base = {
      id: 'g-1',
      prompt: 'a sunlit kitchen',
      status: 'completed',
      queuedAt: 100,
      workflowJson: { secret: true },
    } as unknown as ComfyGalleryEntry;

    assert.equal(projectMcpGalleryEntry(base)?.adultCheckState, 'none');
    assert.equal('workflowJson' in (projectMcpGalleryEntry(base) ?? {}), false);

    assert.equal(
      projectMcpGalleryEntry({
        ...base,
        adultCheck: { state: 'passed', reason: 'should not leak' },
      } as ComfyGalleryEntry)?.adultCheckState,
      'passed'
    );
    assert.equal(
      'adultCheck' in
        (projectMcpGalleryEntry({
          ...base,
          adultCheck: { state: 'passed', reason: 'should not leak' },
        } as ComfyGalleryEntry) ?? {}),
      false
    );

    for (const adultCheck of [
      { state: 'pending' },
      { state: 'pending', classify: { pending: true } },
      { state: 'unchecked' },
      { state: 'withheld' },
    ]) {
      assert.equal(
        projectMcpGalleryEntry({ ...base, adultCheck } as unknown as ComfyGalleryEntry),
        null
      );
    }
  });

  it('serves owner-scoped runs and sanitized detail; rejects missing scope and OPTIONS', async () => {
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
      id: 'r-admin',
      castId: 'c1',
      label: 'Admin run',
      state: 'done',
      items: [],
      updatedAt: 2000,
      log: [{ at: 2000, event: 'failed', detail: 'bad http://internal:8188/x' }],
    });
    writeSceneRun(`user:${other.id}`, {
      id: 'r-other',
      castId: 'c2',
      label: 'Other run',
      state: 'done',
      items: [],
      updatedAt: 3000,
      log: [],
    });

    const token = createMcpToken({ userId: admin.id, label: 'AdminMCP', scopes: ['read:runs'] });
    assert.ok('plaintext' in token);

    // Even admin sees strictly their own runs
    const listRes = await runsRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/runs', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      })
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get('access-control-allow-origin'), null);
    assert.equal(listRes.headers.get('cache-control'), 'private, no-store');
    const listed = (await listRes.json()) as { runs: Array<{ id: string }> };
    assert.deepEqual(
      listed.runs.map(r => r.id),
      ['r-admin']
    );

    // Other user's run is 404
    const otherRes = await runDetailRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-other', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      }),
      { params: Promise.resolve({ id: 'r-other' }) }
    );
    assert.equal(otherRes.status, 404);

    // Detail redacts URL
    const detailRes = await runDetailRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/runs/r-admin', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      }),
      { params: Promise.resolve({ id: 'r-admin' }) }
    );
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      whatItDid: { entries: Array<{ detail?: string }> };
    };
    assert.equal(detail.whatItDid.entries[0]?.detail?.includes('internal:8188'), false);

    // Missing scope -> 403
    const statusOnly = createMcpToken({
      userId: admin.id,
      label: 'StatusOnly',
      scopes: ['read:status'],
    });
    assert.ok('plaintext' in statusOnly);
    const denied = await runsRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/runs', {
        headers: { authorization: `Bearer ${statusOnly.plaintext}` },
      })
    );
    assert.equal(denied.status, 403);

    // OPTIONS -> 405
    const opt = await runsRoute.OPTIONS();
    assert.equal(opt.status, 405);
    assert.equal(opt.headers.get('access-control-allow-origin'), null);
  });

  it('streams gallery search with pagination, filters, and adult-gate exclusion', async () => {
    const db = getStudioDb();
    const insert = db.prepare(
      `INSERT INTO gallery_entries (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?)`
    );
    const put = (owner: string, id: string, completedAt: number, entry: Record<string, unknown>) => {
      insert.run(owner, id, completedAt, completedAt, encodeJson({ id, ...entry }), completedAt);
    };

    put('', 'g1', 100, { prompt: 'red coat in rain', status: 'completed', userTags: ['film'] });
    put('', 'g2', 200, {
      prompt: 'red coat held',
      status: 'completed',
      adultCheck: { state: 'pending', classify: { pending: true } },
    });
    put('', 'g3', 300, {
      prompt: 'red coat portrait',
      status: 'completed',
      favorite: true,
      reviewRating: 5,
      userTags: ['film'],
      adultCheck: { state: 'passed' },
      workflowJson: { nodes: [] },
    });
    put('', 'g4', 400, { prompt: 'red coat rooftop', status: 'completed', userTags: ['film'] });
    put('other-user', 'g5', 500, { prompt: 'red coat private', status: 'completed' });
    // Corrupt JSON row must be skipped safely
    insert.run('', 'g-corrupt', 600, 600, '{not valid json', 600);
    // P3: g3's pass was confirmed by the server's own check.
    const { serverConfirmed } = await import('@/lib/adult/server-release-test-helper');
    serverConfirmed('', 'g3');

    const token = createMcpToken({ userId: '', label: 'Gal', scopes: ['read:gallery'] });
    assert.ok('plaintext' in token);

    const page1Res = await galleryRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery?q=red+coat&limit=2&offset=0', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      })
    );
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()) as {
      items: Array<{ id: string; adultCheckState: string }>;
      hasMore: boolean;
    };
    assert.deepEqual(
      page1.items.map(i => i.id),
      ['g4', 'g3']
    );
    assert.equal(page1.hasMore, true);
    assert.equal(page1.items[1]!.adultCheckState, 'passed');

    const page2Res = await galleryRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery?q=red+coat&limit=2&offset=2', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      })
    );
    const page2 = (await page2Res.json()) as { items: Array<{ id: string }>; hasMore: boolean };
    assert.deepEqual(
      page2.items.map(i => i.id),
      ['g1']
    );
    assert.equal(page2.hasMore, false);
  });

  it('gallery search uses the shared exit rule: held sources, the held list, unreadable list', async () => {
    const { writeKv } = await import('@/lib/sqlite/kv');
    const { resetAdultHeldRegisterCache } = await import('@/lib/sqlite/adult-held');
    const { adultFileKey } = await import('@/lib/gallery/adult-check');
    resetAdultHeldRegisterCache();
    const db = getStudioDb();
    const insert = db.prepare(
      `INSERT INTO gallery_entries (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const put = (id: string, at: number, entry: Record<string, unknown>) => {
      const promptId = typeof entry.promptId === 'string' ? entry.promptId : null;
      insert.run('', id, promptId, at, at, encodeJson({ id, status: 'completed', ...entry }), at);
    };
    // Sources: one withheld, one pending, one passed, one whose row won't decode.
    put('src-withheld', 10, { prompt: 'blue door source', adultCheck: { state: 'withheld' } });
    put('src-pending', 11, { prompt: 'blue door source', adultCheck: { state: 'pending' } });
    put('src-passed', 12, { prompt: 'blue door source', adultCheck: { state: 'passed' } });
    insert.run('', 'src-corrupt', null, 13, 13, '{not json', 13);
    // Made from a held source, with no mark (or a passed mark) of their own.
    put('clip-of-withheld', 100, { prompt: 'blue door clip', parentGalleryEntryId: 'src-withheld' });
    put('upscale-of-pending', 101, {
      prompt: 'blue door upscale',
      parentGalleryEntryId: 'src-pending',
      adultCheck: { state: 'passed' },
    });
    put('grandchild', 102, { prompt: 'blue door grandchild', parentGalleryEntryId: 'clip-of-withheld' });
    put('film-with-held-shot', 103, {
      prompt: 'blue door film',
      cutRecipe: { shots: [{ entryId: 'src-passed' }, { entryId: 'src-pending' }] },
    });
    put('child-of-corrupt', 104, { prompt: 'blue door from unreadable', parentGalleryEntryId: 'src-corrupt' });
    // On the server's held list by promptId, with no mark on the row.
    put('held-by-prompt', 105, { prompt: 'blue door listed', promptId: 'p-held' });
    // Held only by its own file's name (a tool result linked to a held source), marked passed.
    const heldFile = { filename: 'Castcut-fix_00001_.png', subfolder: '', type: 'output' };
    put('held-by-file', 108, {
      prompt: 'blue door tool result',
      images: [heldFile],
      adultCheck: { state: 'passed' },
    });
    // These may leave: passed through a passed source (inherited), and no state at all.
    put('clip-of-passed', 106, { prompt: 'blue door ok clip', parentGalleryEntryId: 'src-passed' });
    put('plain', 107, { prompt: 'blue door plain' });
    writeKv('global', 'adult-held-register', {
      v: 1,
      entries: {
        'held-elsewhere': { k: [], p: 'p-held', s: 'pending', t: 1 },
        'held-source-file': { k: [adultFileKey(heldFile)!], s: 'withheld', t: 1 },
      },
    });
    // P3: the passed source's pass was confirmed by the server's own check.
    const { serverConfirmed } = await import('@/lib/adult/server-release-test-helper');
    serverConfirmed('', 'src-passed');
    resetAdultHeldRegisterCache();

    const token = createMcpToken({ userId: '', label: 'Gal', scopes: ['read:gallery'] });
    assert.ok('plaintext' in token);
    const search = () =>
      galleryRoute.GET(
        new Request('http://127.0.0.1:47832/api/mcp/gallery?q=blue+door&limit=100', {
          headers: { authorization: `Bearer ${token.plaintext}` },
        })
      );
    const res = await search();
    assert.equal(res.status, 200);
    const body = (await res.json()) as { items: Array<{ id: string; adultCheckState: string }> };
    assert.deepEqual(
      body.items.map(i => i.id),
      ['plain', 'clip-of-passed', 'src-passed']
    );
    assert.equal(body.items.find(i => i.id === 'clip-of-passed')?.adultCheckState, 'passed');
    assert.equal(body.items.find(i => i.id === 'plain')?.adultCheckState, 'none');

    // The held list can't be read: nothing is listed, and the reply says why.
    db.prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)').run(
      'global',
      'adult-held-register',
      '{"v":1,"entries":{"x":{"s":"pend',
      1
    );
    resetAdultHeldRegisterCache();
    const broken = await search();
    assert.equal(broken.status, 503);
    const brokenBody = (await broken.json()) as { items?: unknown; adultRegisterUnreadable?: boolean };
    assert.equal(brokenBody.items, undefined);
    assert.equal(brokenBody.adultRegisterUnreadable, true);
    resetAdultHeldRegisterCache();
  });

  it('gallery projection: held list by entryId, promptId or its own file, and an in-flight check', () => {
    const base = { id: 'g-9', promptId: 'p-9', prompt: 'x', status: 'completed' } as ComfyGalleryEntry;
    const index = (match: (ref: { entryId?: string; promptId?: string; url?: string }) => boolean) =>
      ({ size: 1, held: match, heldBy: () => null, state: () => null }) as never;
    assert.equal(projectMcpGalleryEntry(base, { held: index(r => r.entryId === 'g-9') }), null);
    assert.equal(projectMcpGalleryEntry(base, { held: index(r => r.promptId === 'p-9') }), null);
    assert.equal(projectMcpGalleryEntry(base, { held: index(() => false) })?.id, 'g-9');
    const withFile = {
      ...base,
      images: [{ filename: 'Castcut-fix_00002_.png', subfolder: 'a', type: 'output' }],
    } as ComfyGalleryEntry;
    const byFile = index(
      (r: { url?: string }) => !!r.url && r.url.includes('filename=Castcut-fix_00002_.png')
    );
    assert.equal(projectMcpGalleryEntry(withFile, { held: byFile }), null);
    assert.equal(projectMcpGalleryEntry(base, { held: byFile })?.id, 'g-9');
    const rendering = {
      ...base,
      status: 'running',
      adultCheck: { state: 'pending', classify: { pending: true }, at: 1 },
    } as unknown as ComfyGalleryEntry;
    assert.equal(projectMcpGalleryEntry(rendering), null);
  });

  it('queue route ignores ?comfyUrl= and strips internal URL and raw errors', async () => {
    const token = createMcpToken({ userId: '', label: 'Q', scopes: ['read:status'] });
    assert.ok('plaintext' in token);

    let fetchedUrl = '';
    globalThis.fetch = (async (input: URL | RequestInfo) => {
      fetchedUrl = String(input);
      return new Response(
        JSON.stringify({
          jobs: [{ id: 'p-1', status: 'running', outputs_count: 1 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const res = await queueRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/queue?comfyUrl=http://evil.example:9999', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      })
    );
    assert.equal(res.status, 200);
    assert.ok(fetchedUrl.startsWith('http://127.0.0.1:8188/api/jobs'));
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal('comfyUrl' in body, false);
    assert.deepEqual(body.jobs, [{ id: 'p-1', status: 'running', outputsCount: 1 }]);

    // Error path omits raw error message / URL
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8188');
    }) as typeof fetch;
    const errRes = await queueRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/queue', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      })
    );
    assert.equal(errRes.status, 502);
    const errBody = (await errRes.json()) as { error: string };
    assert.equal(errBody.error.includes('8188'), false);
  });
});
