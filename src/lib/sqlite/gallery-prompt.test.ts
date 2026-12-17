/**
 * The still's words a run's clip reads from the server's Gallery (settings-parity A6b): as the
 * page's merged Gallery finds them, failing closed on a held entry.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { closeStudioDb, getStudioDb } from './studio-db';
import { readGalleryPromptByPromptId, upsertGalleryEntries } from './gallery';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

function entry(
  id: string,
  prompt: string,
  extra: Partial<ComfyGalleryEntry> = {}
): ComfyGalleryEntry {
  return {
    id,
    promptId: 'job-1',
    prompt,
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [],
    ...extra,
  };
}

describe('the still’s words from the server Gallery (readGalleryPromptByPromptId)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-gallery-prompt-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('the owner’s row of an id wins over the shared row of the same id', () => {
    upsertGalleryEntries('', [entry('e1', 'shared words', { completedAt: 9 })]);
    upsertGalleryEntries('u1', [entry('e1', 'her own words', { completedAt: 3 })]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { prompt: 'her own words' });
  });

  it('a shared-only row is found', () => {
    upsertGalleryEntries('', [entry('e1', 'shared words')]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { prompt: 'shared words' });
  });

  it('of two entries with the prompt id, the newest (completed, else queued)', () => {
    upsertGalleryEntries('u1', [
      entry('old', 'older words', { completedAt: 5 }),
      entry('new', 'newer words', { completedAt: undefined, queuedAt: 7 }),
    ]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { prompt: 'newer words' });
  });

  it('an unknown prompt id: missing', () => {
    upsertGalleryEntries('u1', [entry('e1', 'her words')]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-2'), { why: 'missing' });
  });

  it('another owner’s row is never read', () => {
    upsertGalleryEntries('u2', [entry('e1', 'someone else’s words')]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { why: 'missing' });
  });

  it('sign-in off (owner ""): the shared rows only', () => {
    upsertGalleryEntries('u2', [entry('e2', 'a user’s words', { completedAt: 9 })]);
    assert.deepEqual(readGalleryPromptByPromptId('', 'job-1'), { why: 'missing' });
    upsertGalleryEntries('', [entry('e1', 'shared words')]);
    assert.deepEqual(readGalleryPromptByPromptId('', 'job-1'), { prompt: 'shared words' });
  });

  it('fails closed: a row that can’t be read beside a clear row gives none, and why', () => {
    upsertGalleryEntries('u1', [entry('clear', 'clear words', { completedAt: 9 })]);
    const insert = getStudioDb().prepare(
      `INSERT INTO gallery_entries (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
       VALUES (?, ?, 'job-1', 1, 2, ?, 1)`
    );
    insert.run('u1', 'corrupt', '{not json');
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { why: 'unreadable' });
    // A row with no id in its JSON is not read past either.
    getStudioDb().prepare(`DELETE FROM gallery_entries WHERE id = 'corrupt'`).run();
    insert.run('', 'no-id', JSON.stringify({ prompt: 'words with no entry id' }));
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { why: 'unreadable' });
  });

  it('fails closed: a held row beside a clear row of the same prompt id gives none', () => {
    upsertGalleryEntries('u1', [
      entry('clear', 'clear words', { completedAt: 9 }),
      entry('held', 'held words', {
        completedAt: 3,
        adultCheck: { state: 'withheld', reason: 'test' },
      } as Partial<ComfyGalleryEntry>),
    ]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-1'), { why: 'held' });
    // A held shared row closes it too.
    upsertGalleryEntries('', [
      entry('shared-held', 'held words', {
        promptId: 'job-3',
        adultCheck: { state: 'pending', reason: 'test' },
      } as Partial<ComfyGalleryEntry>),
    ]);
    upsertGalleryEntries('u1', [entry('mine', 'clear words', { promptId: 'job-3' })]);
    assert.deepEqual(readGalleryPromptByPromptId('u1', 'job-3'), { why: 'held' });
  });
});
