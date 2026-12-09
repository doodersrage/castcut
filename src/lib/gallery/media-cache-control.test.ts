/**
 * What a browser may keep of a kept copy (/api/gallery/media/<id>), 2026-12-09: one browser can be
 * shared by several accounts, and its HTTP cache reuses a kept answer for the next one without
 * asking the server. With sign-in on, and for a copy the adult check marked (held, its owner
 * only), nothing is kept: `private, no-store`. Sign-in off and unmarked: a day, as before.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertUser } from '../auth/store';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const KEPT_A_DAY = 'private, max-age=86400, stale-while-revalidate=604800';
const NOT_KEPT = 'private, no-store';

describe('kept copies: Cache-Control by sign-in and adult mark', () => {
  const saved = {
    dataDir: process.env.PROMPT_DATA_DIR,
    auth: process.env.PROMPT_AUTH_ENABLED,
  };
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-media-cache-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
  });
  afterEach(() => {
    closeStudioDb();
    for (const [key, name] of [
      ['dataDir', 'PROMPT_DATA_DIR'],
      ['auth', 'PROMPT_AUTH_ENABLED'],
    ] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** Sign-in on, one user signed in: their session cookie. */
  async function signedIn(): Promise<string> {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const password = 'a-long-test-password-1';
    upsertUser({ username: 'cache-user', password, role: 'user', groupIds: [], blockedFeatures: [], enabled: true });
    const { POST } = await import('../../app/api/auth/login/route');
    const response = await POST(
      new Request('http://app/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'cache-user', password }),
      })
    );
    assert.equal(response.status, 200, await response.clone().text());
    return (response.headers.get('set-cookie') ?? '').split(';')[0]!;
  }

  async function upload(id: string, hold: boolean, cookie?: string) {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: hold ? '#844' : '#488' },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append('kind', 'original');
    form.append('galleryEntryId', id);
    if (hold) form.append('adultHold', 'pending');
    form.append('file', new File([new Uint8Array(png)], `${id}.png`, { type: 'image/png' }));
    const { POST } = await import('../../app/api/gallery/media/persist/route');
    const response = await POST(
      new Request('http://app/api/gallery/media/persist', {
        method: 'POST',
        body: form,
        headers: cookie ? { cookie } : {},
      })
    );
    assert.equal(response.status, 200, await response.clone().text());
  }

  async function cacheControl(id: string, variant: 'original' | 'thumb', cookie?: string) {
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const response = await GET(
      new Request(`http://app/api/gallery/media/${id}?variant=${variant}`, {
        headers: cookie ? { cookie } : {},
      }),
      { params: Promise.resolve({ id }) }
    );
    assert.equal(response.status, 200, `${id} ${variant}`);
    return response.headers.get('cache-control');
  }

  it('sign-in off, unmarked: kept a day, as before', async () => {
    await upload('plain-off', false);
    assert.equal(await cacheControl('plain-off', 'original'), KEPT_A_DAY);
    assert.equal(await cacheControl('plain-off', 'thumb'), KEPT_A_DAY);
  });

  it('sign-in off, held for the adult check (its owner sees it): not kept', async () => {
    await upload('held-off', true);
    assert.equal(await cacheControl('held-off', 'original'), NOT_KEPT);
    assert.equal(await cacheControl('held-off', 'thumb'), NOT_KEPT);
  });

  it('sign-in on, unmarked: not kept (the next account on the browser must ask)', async () => {
    const cookie = await signedIn();
    await upload('plain-on', false, cookie);
    assert.equal(await cacheControl('plain-on', 'original', cookie), NOT_KEPT);
    assert.equal(await cacheControl('plain-on', 'thumb', cookie), NOT_KEPT);
  });

  it('sign-in on, held for the adult check: not kept', async () => {
    const cookie = await signedIn();
    await upload('held-on', true, cookie);
    assert.equal(await cacheControl('held-on', 'original', cookie), NOT_KEPT);
    assert.equal(await cacheControl('held-on', 'thumb', cookie), NOT_KEPT);
  });
});
