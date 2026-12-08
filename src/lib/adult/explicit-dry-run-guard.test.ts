/**
 * The explicit-check dry run refuses to run on the app's own data folder
 * (scripts/explicit-check-dry-run.mts, explicit-dry-run-guard.ts): PROMPT_DATA_DIR and
 * CASTCUT_NUDITY_MODEL_DIR must both be set, to folders that are not — and don't overlap — the
 * default data folder or one an env file names. The script itself is run here too, with no vision
 * model and no picture: it must stop before loading anything.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  checkDryRunFolders,
  defaultDataDirFor,
  envFileDataDir,
  mainCheckoutOf,
  protectedDataDirs,
} from './explicit-dry-run-guard';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'explicit-check-dry-run.mts');

describe('the explicit dry run guard', () => {
  let scratch = '';
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-dry-run-guard-'));
  });
  afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  /** A made-up checkout: its own folder, optionally with an .env.local naming a data folder. */
  const checkout = (envLocal?: string) => {
    const root = fs.mkdtempSync(path.join(scratch, 'repo-'));
    if (envLocal !== undefined) fs.writeFileSync(path.join(root, '.env.local'), envLocal);
    return root;
  };

  it('refuses when either folder is unset', () => {
    const root = checkout();
    const data = path.join(scratch, 'data');
    const model = path.join(scratch, 'model');
    for (const env of [{}, { PROMPT_DATA_DIR: data }, { CASTCUT_NUDITY_MODEL_DIR: model }]) {
      const result = checkDryRunFolders({ env, cwd: root, repoRoot: root });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.reason, /must be set to scratch folders/);
    }
    const blank = checkDryRunFolders({
      env: { PROMPT_DATA_DIR: '  ', CASTCUT_NUDITY_MODEL_DIR: model },
      cwd: root,
      repoRoot: root,
    });
    assert.equal(blank.ok, false);
  });

  it('refuses the default data folder, inside it, or a parent of it — for the data and the model', () => {
    const root = checkout();
    const live = defaultDataDirFor(root);
    const safe = path.join(scratch, 'safe');
    for (const [data, model] of [
      [live, safe],
      [path.join(live, 'sub'), safe],
      [root, safe],
      [safe, path.join(live, 'models')],
    ]) {
      const result = checkDryRunFolders({
        env: { PROMPT_DATA_DIR: data, CASTCUT_NUDITY_MODEL_DIR: model },
        cwd: root,
        repoRoot: root,
      });
      assert.equal(result.ok, false, `${data} / ${model}`);
      if (!result.ok) assert.match(result.reason, /overlaps, the app's data folder/);
    }
  });

  it("refuses the data folder an .env.local names (the live install's), also from a git worktree's main checkout", () => {
    const live = path.join(scratch, 'live-data');
    fs.mkdirSync(live);
    const main = checkout(`# settings\nexport PROMPT_DATA_DIR="${live}/" # the app's\n`);
    assert.equal(envFileDataDir(path.join(main, '.env.local')), live);
    // A worktree of `main`: .git is a file naming main/.git/worktrees/<name>.
    const worktree = checkout();
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt'), { recursive: true });
    fs.writeFileSync(
      path.join(worktree, '.git'),
      `gitdir: ${path.join(main, '.git', 'worktrees', 'wt')}\n`
    );
    assert.equal(mainCheckoutOf(worktree), main);
    assert.ok(protectedDataDirs({ cwd: worktree, repoRoot: worktree }).includes(live));
    const refused = checkDryRunFolders({
      env: { PROMPT_DATA_DIR: live, CASTCUT_NUDITY_MODEL_DIR: path.join(scratch, 'model') },
      cwd: worktree,
      repoRoot: worktree,
    });
    assert.equal(refused.ok, false);
    const allowed = checkDryRunFolders({
      env: {
        PROMPT_DATA_DIR: path.join(scratch, 'copy'),
        CASTCUT_NUDITY_MODEL_DIR: path.join(scratch, 'model'),
      },
      cwd: worktree,
      repoRoot: worktree,
    });
    assert.deepEqual(allowed, { ok: true });
  });

  it('the script refuses to run without both folders, and writes nothing', () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'cwd-'));
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.PROMPT_DATA_DIR;
    delete env.CASTCUT_NUDITY_MODEL_DIR;
    // Nothing to reach even if it got that far.
    env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
    const run = (extra: Record<string, string>) =>
      spawnSync(
        process.execPath,
        ['--import', 'tsx', SCRIPT, path.join(cwd, 'nothing.png')],
        // tsx resolves from the checkout; the default data folder is looked for under cwd too.
        {
          cwd: ROOT,
          env: { ...env, ...extra } as NodeJS.ProcessEnv,
          encoding: 'utf8',
          timeout: 60_000,
        }
      );
    const unset = run({});
    assert.equal(unset.status, 3, unset.stderr);
    assert.match(unset.stderr, /refused — PROMPT_DATA_DIR and CASTCUT_NUDITY_MODEL_DIR must be set/);
    const onlyData = run({ PROMPT_DATA_DIR: path.join(cwd, 'data') });
    assert.equal(onlyData.status, 3);
    assert.match(onlyData.stderr, /CASTCUT_NUDITY_MODEL_DIR must be set/);
    const onDefault = run({
      PROMPT_DATA_DIR: defaultDataDirFor(ROOT),
      CASTCUT_NUDITY_MODEL_DIR: path.join(cwd, 'model'),
    });
    assert.equal(onDefault.status, 3);
    assert.match(onDefault.stderr, /overlaps, the app's data folder/);
    assert.deepEqual(fs.readdirSync(cwd), [], 'nothing written');
    assert.equal(fs.existsSync(path.join(cwd, 'data')), false);
  });
});
