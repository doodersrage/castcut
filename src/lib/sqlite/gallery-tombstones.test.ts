/**
 * The server's Gallery upsert refuses an id it has deleted (gallery_deleted_ids): a device that
 * still holds the entry must not bring it back with its next push (2026-12-15, Gallery A0).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { closeStudioDb } from './studio-db';
import {
  holdGalleryEntryOnServer,
  isGalleryEntryIdHidden,
  readGalleryDeletedIds,
  readGalleryEntries,
  readGalleryEntryById,
  upsertGalleryEntries,
  writeGalleryDeletedIds,
} from './gallery';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

function entry(id: string, prompt = 'a quiet street'): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt,
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [],
  };
}

describe('Gallery upsert and the server tombstones', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  let warn: ReturnType<typeof mock.method>;
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-gallery-tombstones-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    warn = mock.method(console, 'warn', () => undefined);
  });
  afterEach(() => {
    warn.mock.restore();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('a pushed row the server deleted stays deleted, and the count says so', () => {
    upsertGalleryEntries('u1', [entry('gone'), entry('kept')]);
    writeGalleryDeletedIds('u1', ['gone']);
    assert.equal(readGalleryEntryById('u1', 'gone'), null);

    const result = upsertGalleryEntries('u1', [entry('gone'), entry('kept', 'edited')]);

    assert.equal(result.refusedDeleted, 1);
    assert.equal(readGalleryEntryById('u1', 'gone'), null);
    assert.deepEqual(
      readGalleryEntries('u1').map(row => row.id),
      ['kept']
    );
    assert.deepEqual(readGalleryDeletedIds('u1'), ['gone']);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0]!.arguments[0]), /refused 1 pushed entry/);
  });

  it('rows not tombstoned insert and update as before', () => {
    assert.equal(upsertGalleryEntries('u1', [entry('a'), entry('b')]).refusedDeleted, 0);
    assert.equal(readGalleryEntryById('u1', 'a')?.prompt, 'a quiet street');

    assert.equal(upsertGalleryEntries('u1', [entry('a', 'a busy street')]).refusedDeleted, 0);
    assert.equal(readGalleryEntryById('u1', 'a')?.prompt, 'a busy street');
    assert.equal(readGalleryEntryById('u1', 'b')?.prompt, 'a quiet street');
    assert.equal(upsertGalleryEntries('u1', []).refusedDeleted, 0);
    assert.equal(warn.mock.callCount(), 0);
  });

  it("one user's tombstone does not block another user's id, nor the shared Gallery's", () => {
    writeGalleryDeletedIds('userA', ['same-id']);

    assert.equal(upsertGalleryEntries('userB', [entry('same-id')]).refusedDeleted, 0);
    assert.equal(readGalleryEntryById('userB', 'same-id')?.id, 'same-id');
    assert.equal(upsertGalleryEntries('', [entry('same-id')]).refusedDeleted, 0);
    assert.equal(readGalleryEntryById('', 'same-id')?.id, 'same-id');

    assert.equal(upsertGalleryEntries('userA', [entry('same-id')]).refusedDeleted, 1);
    assert.equal(readGalleryEntryById('userA', 'same-id'), null);
  });

  it('a tombstone lifted by a new deleted-ids list lets the id in again', () => {
    writeGalleryDeletedIds('u1', ['x']);
    assert.equal(upsertGalleryEntries('u1', [entry('x')]).refusedDeleted, 1);
    writeGalleryDeletedIds('u1', []);
    assert.equal(upsertGalleryEntries('u1', [entry('x')]).refusedDeleted, 0);
    assert.equal(readGalleryEntryById('u1', 'x')?.id, 'x');
  });

  it('the adult-check hold still writes its pending stub for a tombstoned id', () => {
    writeGalleryDeletedIds('u1', ['held']);
    holdGalleryEntryOnServer('u1', 'held');
    assert.equal(isGalleryEntryIdHidden('u1', 'held'), true);
    // The stub is never read back as an entry.
    assert.equal(readGalleryEntryById('u1', 'held'), null);
  });
  it('the storage route reports how many pushed rows it refused', async () => {
    writeGalleryDeletedIds('', ['gone']);
    const { POST } = await import('../../app/api/storage/route');
    const response = await POST(
      new Request('http://app/api/storage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ namespace: 'comfy-gallery', data: [entry('gone'), entry('new')] }),
      })
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok?: boolean; refusedDeleted?: number };
    assert.equal(body.ok, true);
    assert.equal(body.refusedDeleted, 1);
    assert.equal(readGalleryEntryById('', 'gone'), null);
    assert.equal(readGalleryEntryById('', 'new')?.id, 'new');
  });
});
