/**
 * scripts/owner-index-dry-run.mts: migration 10's dry run runs only on a copy (the folder given
 * is copied again, never opened), prints counts only, and refuses the app's data folder.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const SCRIPT = path.join(process.cwd(), 'scripts', 'owner-index-dry-run.mts');
const runDryRun = (args: string[], env: Record<string, string | undefined> = {}) =>
  spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, PROMPT_DATA_DIR: undefined, ...env },
    encoding: 'utf8',
    timeout: 120_000,
  });

let copyDir = '';
const savedDataDir = process.env.PROMPT_DATA_DIR;

before(async () => {
  // An install's database as it was before migration 10 (version 9): made at today's version,
  // then taken back the documented way (release notes: drop the three tables, the backfill mark,
  // user_version 9).
  copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-owner-dry-run-test-'));
  process.env.PROMPT_DATA_DIR = copyDir;
  const studio = await import('./studio-db');
  const gallery = await import('./gallery');
  const kv = await import('./kv');
  studio.getStudioDb();
  gallery.upsertGalleryEntries('alice', [
    {
      id: 'g1',
      promptId: 'p-alice-1',
      queuedAt: 1,
      images: [{ filename: 'alice_00001_.png', subfolder: '', type: 'output' }],
    },
  ]);
  kv.writeKv('user:bob', 'tool-settings', {
    day: { stills: [{ promptId: 'p-bob-1', imageUrl: '/api/comfyui/view?filename=bob.png' }] },
    refs: [{ filename: 'bob_00001_.png', subfolder: '', type: 'output' }],
  });
  const db = studio.getStudioDb();
  db.exec(`DROP TABLE comfy_owned_jobs; DROP TABLE comfy_owned_files; DROP TABLE comfy_file_checks;
    DELETE FROM schema_meta WHERE key = 'comfy-owner-backfill'; PRAGMA user_version = 9;`);
  studio.closeStudioDb();
});

after(() => {
  if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedDataDir;
  fs.rmSync(copyDir, { recursive: true, force: true });
});

describe('owner-index-dry-run.mts', () => {
  it('on a copy: migrates its own second copy, prints counts only, leaves the copy as it was', () => {
    const file = path.join(copyDir, 'studio.sqlite');
    const bytesBefore = fs.readFileSync(file);
    const result = runDryRun(['--copy', copyDir]);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /RESULT: good/);
    const report = JSON.parse(result.stdout.slice(0, result.stdout.lastIndexOf('}') + 1)) as {
      schemaVersion: { before: number; after: number };
      backfill: string;
      traced: { distinctJobs: number; distinctFiles: number; jobs: Array<{ owner: string }> };
      existingTablesThatLostRows: unknown[];
    };
    assert.equal(report.schemaVersion.before, 9);
    assert.equal(report.schemaVersion.after, 10);
    assert.equal(report.backfill, 'done');
    assert.ok(report.traced.distinctJobs >= 1, JSON.stringify(report.traced));
    assert.ok(report.traced.distinctFiles >= 2, JSON.stringify(report.traced));
    // Both users' data traced, each under a label of its own.
    assert.deepEqual(
      [...new Set((report.traced as unknown as { files: Array<{ owner: string }> }).files.map(r => r.owner))].sort(),
      ['user #1', 'user #2']
    );
    assert.deepEqual(report.existingTablesThatLostRows, []);
    // Counts only: no user id, file name or prompt id is printed.
    for (const secret of ['alice', 'bob', 'p-alice-1', 'p-bob-1']) {
      assert.doesNotMatch(result.stdout, new RegExp(secret), secret);
    }
    // The folder given was copied, not opened: still version 9, the same bytes, no side files.
    assert.ok(fs.readFileSync(file).equals(bytesBefore));
    const check = new DatabaseSync(file, { readOnly: true });
    assert.equal((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 9);
    check.close();
  });

  it('refuses the app’s default data folder and the Docker image’s /data (exit 3)', () => {
    const own = runDryRun(['--copy', path.join(process.cwd(), '.prompt-studio-data')]);
    assert.equal(own.status, 3, own.stderr);
    assert.match(own.stderr, /refused/);
    const docker = runDryRun(['--copy', '/data']);
    assert.equal(docker.status, 3, docker.stderr);
  });

  it('refuses this shell’s PROMPT_DATA_DIR, and asks for --copy', () => {
    const live = runDryRun(['--copy', copyDir], { PROMPT_DATA_DIR: copyDir });
    assert.equal(live.status, 3, live.stderr);
    assert.equal(runDryRun([]).status, 2);
  });
});
