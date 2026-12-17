import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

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

describe('mcp/gallery/[id]/media route', async () => {
  const { closeStudioDb, encodeJson, getStudioDb } = await import('@/lib/sqlite/studio-db');
  const { createMcpToken } = await import('@/lib/auth/mcp-tokens-server');
  const { persistGalleryOriginalFile } = await import('@/lib/gallery/media-store');
  const mediaRoute = await import('@/app/api/mcp/gallery/[id]/media/route');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-mcp-media-'));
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

  function insertEntry(id: string, extra: Record<string, unknown> = {}) {
    getStudioDb()
      .prepare(
        `INSERT INTO gallery_entries (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
         VALUES ('', ?, NULL, 100, 100, ?, 100)`
      )
      .run(id, encodeJson({ id, prompt: 'test', status: 'completed', ...extra }));
  }

  it('serves a passed or unmarked image and rejects missing scope and OPTIONS', async () => {
    insertEntry('g-ok', { adultCheck: { state: 'passed' } });
    persistGalleryOriginalFile({
      userId: null,
      entryId: 'g-ok',
      buffer: TINY_PNG,
      contentType: 'image/png',
      filename: 'ok.png',
    });

    const token = createMcpToken({ userId: '', label: 'Media', scopes: ['read:media'] });
    const noMedia = createMcpToken({ userId: '', label: 'NoMedia', scopes: ['read:gallery'] });
    assert.ok('plaintext' in token && 'plaintext' in noMedia);

    const denied = await mediaRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery/g-ok/media', {
        headers: { authorization: `Bearer ${noMedia.plaintext}` },
      }),
      { params: Promise.resolve({ id: 'g-ok' }) }
    );
    assert.equal(denied.status, 403);

    const okRes = await mediaRoute.GET(
      new Request('http://127.0.0.1:47832/api/mcp/gallery/g-ok/media?variant=original', {
        headers: { authorization: `Bearer ${token.plaintext}` },
      }),
      { params: Promise.resolve({ id: 'g-ok' }) }
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('content-type'), 'image/png');
    assert.equal(okRes.headers.get('access-control-allow-origin'), null);
    assert.equal(okRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');

    const opt = await mediaRoute.OPTIONS();
    assert.equal(opt.status, 405);
    assert.equal(opt.headers.get('allow'), 'GET');
  });

  it('refuses pending, classify-pending, unchecked, and withheld entries even for the owner', async () => {
    const token = createMcpToken({ userId: '', label: 'Media', scopes: ['read:media'] });
    assert.ok('plaintext' in token);

    const states = [
      { id: 'g-pend', adultCheck: { state: 'pending' } },
      { id: 'g-cls', adultCheck: { state: 'pending', classify: { pending: true } } },
      { id: 'g-unch', adultCheck: { state: 'unchecked' } },
      { id: 'g-with', adultCheck: { state: 'withheld' } },
    ];
    for (const item of states) {
      insertEntry(item.id, { adultCheck: item.adultCheck });
      persistGalleryOriginalFile({
        userId: null,
        entryId: item.id,
        buffer: TINY_PNG,
        contentType: 'image/png',
        filename: `${item.id}.png`,
      });
      const res = await mediaRoute.GET(
        new Request(`http://127.0.0.1:47832/api/mcp/gallery/${item.id}/media?variant=original`, {
          headers: { authorization: `Bearer ${token.plaintext}` },
        }),
        { params: Promise.resolve({ id: item.id }) }
      );
      assert.equal(res.status, 404, `expected 404 for ${item.id}`);
      assert.equal(res.headers.get('access-control-allow-origin'), null);
    }
  });
});
