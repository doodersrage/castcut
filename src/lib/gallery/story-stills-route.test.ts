import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb, getStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { resetAdultHeldRegisterCache } from '../sqlite/adult-held';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let persistGalleryOriginalFile: typeof import('./media-store').persistGalleryOriginalFile;
let POST: typeof import('../../app/api/gallery/story-stills/route').POST;

// The server half of Story stills (Story brief item 1, the owner's option 1): what each picture
// is, read on the server; and Check and keep, which holds the new entry before its copy exists.

const OLD = '11111111-2222-4333-8444-555555555555';
const LIVE = '22222222-3333-4444-8555-666666666666';
const GONE = '33333333-4444-4555-8666-777777777777';
const kept = (id: string) => `/api/gallery/media/${id}?variant=original`;
const comfy = '/api/comfyui/view?filename=s9.png&subfolder=&type=output';

const call = async (body: unknown) => {
  const response = await POST(
    new Request('http://localhost/api/gallery/story-stills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

const rows = () =>
  getStudioDb().prepare('SELECT id, prompt_id, json FROM gallery_entries').all() as Array<{
    id: string;
    prompt_id: string | null;
    json: string;
  }>;

describe('/api/gallery/story-stills', () => {
  before(async () => {
    ({ persistGalleryOriginalFile } = await import('./media-store'));
    ({ POST } = await import('../../app/api/gallery/story-stills/route'));
  });
  const previous = process.env.PROMPT_DATA_DIR;
  let dir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-story-stills-'));
    process.env.PROMPT_DATA_DIR = dir;
    // A removed entry's kept copy (no row), and a live entry with its copy.
    persistGalleryOriginalFile({ entryId: OLD, buffer: Buffer.from('old'), filename: 'a.png' });
    persistGalleryOriginalFile({ entryId: LIVE, buffer: Buffer.from('live'), filename: 'b.png' });
    upsertGalleryEntries('', [
      { id: LIVE, promptId: 'p-live', prompt: 'x', comfyUrl: '', status: 'completed', queuedAt: 1, images: [] },
      { id: 'e-comfy', promptId: 'p-comfy', prompt: 'x', comfyUrl: '', status: 'completed', queuedAt: 1, images: [] },
    ]);
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previous === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('each badge from the server: removed, in the Gallery, missing, not in the Gallery', async () => {
    const { body } = await call({
      action: 'status',
      stills: [
        { url: kept(OLD) },
        { url: kept(LIVE) },
        { url: kept(GONE) },
        { url: comfy, promptId: 'p-none' },
        { url: `${comfy}&x=1`, promptId: 'p-comfy' },
      ],
    });
    assert.deepEqual(body.statuses, {
      [kept(OLD)]: { status: 'removed' },
      [kept(LIVE)]: { status: 'in-gallery', promptId: 'p-live' },
      [kept(GONE)]: { status: 'missing' },
      [comfy]: { status: 'not-in-gallery' },
      [`${comfy}&x=1`]: { status: 'in-gallery', promptId: 'p-comfy' },
    });
  });

  it('keep: a new id, held pending on the server, then the copy — never the old id', async () => {
    const { body } = await call({ action: 'keep', url: kept(OLD) });
    assert.equal(body.status, 'copied');
    const id = body.id as string;
    assert.notEqual(id, OLD);
    assert.match(String(body.originalUrl), new RegExp(`/api/gallery/media/${id}`));
    const row = rows().find(entry => entry.id === id);
    assert.ok(row, 'held before anything else');
    assert.equal(JSON.parse(row.json).adultCheck?.state, 'pending');
    assert.ok(fs.existsSync(path.join(dir, 'gallery-media', '_global', id, 'original')));
    // The removed entry stays removed: no row comes back for it.
    assert.equal(rows().some(entry => entry.id === OLD), false);
  });

  it('keep, an entry already there: waits on it as it is', async () => {
    const { body } = await call({ action: 'keep', url: kept(LIVE) });
    assert.deepEqual(body, { status: 'in-gallery', promptId: 'p-live' });
  });

  it('keep, no copy left: nothing added', async () => {
    const before = rows().length;
    const { body } = await call({ action: 'keep', url: kept(GONE) });
    assert.deepEqual(body, { status: 'missing' });
    assert.equal(rows().length, before);
  });

  it('keep, a ComfyUI file with no entry: the page adds one on the file', async () => {
    const { body } = await call({ action: 'keep', url: comfy, promptId: 'p-none' });
    assert.deepEqual(body, { status: 'comfy' });
  });

  it('refuses what is not a Story still', async () => {
    assert.equal((await call({ action: 'keep', url: 'https://example.com/a.png' })).status, 400);
    assert.equal((await call({ action: 'other' })).status, 400);
  });
});
