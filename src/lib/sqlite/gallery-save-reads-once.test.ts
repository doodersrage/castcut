/**
 * Saving the whole Gallery reads the stored rows a few times, not once for every picture in it
 * (with a large Gallery that kept the server busy for minutes). Made-up rows only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { StatementSync } from 'node:sqlite';
import { noteGalleryRowsChanged, resetAdultHeldRegisterCache } from './adult-held';
import { recordComfyFileOwner } from './comfy-file-owners';
import { readGalleryEntries, upsertGalleryEntries } from './gallery';
import { closeStudioDb } from './studio-db';

const ROWS = 60;
const entries = (note: string) =>
  Array.from({ length: ROWS }, (_, index) => ({
    id: `take-${index}`,
    promptId: `job-${index}`,
    prompt: 'a garden',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000 + index,
    completedAt: 2000 + index,
    notes: note,
    images: [{ filename: `take-${index}.png`, subfolder: '', type: 'output' }],
  })) as never[];

describe('saving a whole Gallery', () => {
  const before = process.env.PROMPT_DATA_DIR;
  let dir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-gallery-save-'));
    process.env.PROMPT_DATA_DIR = dir;
  });
  afterEach(() => {
    mock.restoreAll();
    closeStudioDb();
    if (before === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** How often all rows of the Gallery are read during `work`. */
  function wholeReads(work: () => void): number {
    let reads = 0;
    const real = StatementSync.prototype.all as (...args: unknown[]) => unknown;
    mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: unknown[]) {
      if (/^SELECT id, prompt_id, json FROM gallery_entries/.test(this.sourceSQL.trim())) reads += 1;
      return Reflect.apply(real, this, args);
    });
    work();
    mock.restoreAll();
    return reads;
  }

  it('the first save after a start, and the next, read the stored rows a few times', () => {
    upsertGalleryEntries('', entries('first'));
    // Files that saved data named before the app kept a list of whose they are.
    for (let index = 0; index < ROWS; index += 1) {
      const file = { filename: `take-${index}.png`, subfolder: '', type: 'output' };
      recordComfyFileOwner(file, '', 'before', { promptId: `job-${index}` });
    }
    // As after a start: nothing of the Gallery has been read yet.
    closeStudioDb();
    resetAdultHeldRegisterCache();
    noteGalleryRowsChanged();
    const after = wholeReads(() => upsertGalleryEntries('', entries('second')));
    const next = wholeReads(() => upsertGalleryEntries('', entries('third')));
    assert.ok(after <= 5, `the first save read all rows ${after} times`);
    assert.ok(next <= 5, `the next save read all rows ${next} times`);
    const saved = readGalleryEntries('') as unknown as { notes: string }[];
    assert.equal(saved.length, ROWS);
    assert.ok(saved.every(({ notes }) => notes === 'third'));
  });
});
