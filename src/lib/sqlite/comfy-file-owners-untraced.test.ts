/** A file no one could be traced to, and then someone is (recordComfyJobOutputs, recordComfyFileOwner). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

const load = async () => ({
  db: await import('./studio-db'),
  owners: await import('./comfy-file-owners'),
  verdicts: await import('../adult/server-verdict-server'),
  check: await import('../gallery/adult-check'),
});
let m: Awaited<ReturnType<typeof load>>;
let dir = '';
const saved = process.env.PROMPT_DATA_DIR;
const FILE = { filename: 'made_00001_.png', subfolder: '', type: 'output' };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-untraced-owner-'));
  process.env.PROMPT_DATA_DIR = dir;
  m = await load();
  m.db.closeStudioDb();
  m.owners.resetComfyOwnerBackfillMemo();
});
afterEach(() => {
  m.db.closeStudioDb();
  if (saved === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});

const rows = () =>
  m.db
    .getStudioDb()
    .prepare('SELECT owner, origin, prompt_id AS job FROM comfy_owned_files ORDER BY owner')
    .all()
    .map(row => ({ ...(row as object) }));
const untraced = () =>
  m.owners.recordComfyFileOwner(FILE, m.owners.COMFY_OWNER_ADMIN, 'untraced');
/** The next insert of an owner's row fails, as on a full disk. */
const failInserts = () =>
  m.db.getStudioDb().exec(
    `CREATE TRIGGER no_more BEFORE INSERT ON comfy_owned_files
     BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`
  );
const UNTRACED = { owner: '@admin', origin: 'untraced', job: null };

describe('an untraced file whose owner is known now', () => {
  for (const owner of ['@admin', 'alice', '']) {
    it(`the output of a job of ${owner || 'the shared owner'}: one row, naming the job; opened again, no unknown job`, () => {
      untraced();
      m.owners.recordComfyJobOwner('job-1', owner);
      m.owners.recordComfyJobOutputs('job-1', [FILE]);
      assert.deepEqual(rows(), [{ owner, origin: 'output', job: 'job-1' }]);
      // Opened again: only a file with no row at all is put down as untraced.
      if (m.owners.comfyFileOwners(FILE).length === 0) untraced();
      const key = m.check.adultFileKey(FILE)!;
      assert.deepEqual(m.verdicts.readFileJobIds(key), ['job-1']);
      assert.deepEqual(m.owners.furtherComfyFileJobs(key), []);
    });
    it(`recorded for ${owner || 'the shared owner'} directly: one row, no longer untraced`, () => {
      untraced();
      m.owners.recordComfyFileOwner(FILE, owner, 'upload');
      assert.deepEqual(rows(), [{ owner, origin: 'upload', job: null }]);
    });
  }
  it('untraced again: the row stays as it was', () => {
    untraced();
    untraced();
    assert.deepEqual(rows(), [UNTRACED]);
  });
  it('the new row can’t be written: the old one is still there', () => {
    untraced();
    m.owners.recordComfyJobOwner('job-1', 'alice');
    failInserts();
    assert.throws(() => m.owners.recordComfyJobOutputs('job-1', [FILE]), /full/);
    assert.deepEqual(rows(), [UNTRACED]);
    assert.throws(() => m.owners.recordComfyFileOwner(FILE, 'alice', 'upload'), /full/);
    assert.deepEqual(rows(), [UNTRACED]);
  });
});
