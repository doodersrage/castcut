import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

// Story stills with sign-in on (Story brief item 1): each user's own stills only — another
// user's kept copy is "missing" to them and is never copied — and nobody signed out gets in.

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let POST: typeof import('../../app/api/gallery/story-stills/route').POST;
let persistGalleryOriginalFile: typeof import('./media-store').persistGalleryOriginalFile;
let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
let getStudioDb: typeof import('../sqlite/studio-db').getStudioDb;

before(async () => {
  const store = await import('../auth/store');
  const access = await import('../auth/access');
  mock.module('../auth/store', { namedExports: { ...store, isAuthEnabled: () => true } });
  mock.module('../auth/access', {
    namedExports: {
      ...access,
      resolveRequestUser: (request: Request) => {
        const id = request.headers.get('x-test-user');
        return id ? { id, enabled: true } : null;
      },
    },
  });
  ({ POST } = await import('../../app/api/gallery/story-stills/route'));
  ({ persistGalleryOriginalFile } = await import('./media-store'));
  ({ closeStudioDb, getStudioDb } = await import('../sqlite/studio-db'));
});
after(() => mock.reset());

const OLD = '11111111-2222-4333-8444-555555555555';
const kept = `/api/gallery/media/${OLD}?variant=original`;

const call = async (body: unknown, user?: string) => {
  const response = await POST(
    new Request('http://localhost/api/gallery/story-stills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': user } : {}) },
      body: JSON.stringify(body),
    })
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

describe('/api/gallery/story-stills with sign-in on', () => {
  const previous = process.env.PROMPT_DATA_DIR;
  let dir = '';
  beforeEach(() => {
    closeStudioDb();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-story-stills-auth-'));
    process.env.PROMPT_DATA_DIR = dir;
    // User A's removed kept copy.
    persistGalleryOriginalFile({ userId: 'user-a', entryId: OLD, buffer: Buffer.from('a') });
  });
  afterEach(() => {
    closeStudioDb();
    if (previous === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('signed out: refused', async () => {
    assert.equal((await call({ action: 'status', stills: [{ url: kept }] })).status, 401);
    assert.equal((await call({ action: 'keep', url: kept })).status, 401);
  });

  it("its owner sees it removed; another user sees nothing, and can't copy it", async () => {
    const mine = await call({ action: 'status', stills: [{ url: kept }] }, 'user-a');
    assert.deepEqual(mine.body.statuses, { [kept]: { status: 'removed' } });
    const theirs = await call({ action: 'status', stills: [{ url: kept }] }, 'user-b');
    assert.deepEqual(theirs.body.statuses, { [kept]: { status: 'missing' } });
    const keep = await call({ action: 'keep', url: kept }, 'user-b');
    assert.deepEqual(keep.body, { status: 'missing' });
    assert.equal(fs.existsSync(path.join(dir, 'gallery-media', 'user-b')), false);
    const rows = getStudioDb().prepare('SELECT owner FROM gallery_entries').all();
    assert.equal(rows.length, 0);
  });

  it('its owner keeps it: held under their own name', async () => {
    const keep = await call({ action: 'keep', url: kept }, 'user-a');
    assert.equal(keep.body.status, 'copied');
    const rows = getStudioDb()
      .prepare('SELECT owner, id FROM gallery_entries')
      .all() as Array<{ owner: string; id: string }>;
    assert.deepEqual(
      rows.map(row => ({ owner: row.owner, id: row.id })),
      [{ owner: 'user-a', id: keep.body.id }]
    );
  });
});
