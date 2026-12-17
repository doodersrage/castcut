/**
 * Dev scripts never reach the owner's live app or data by default (scripts/lib/app-address.mjs,
 * scripts/lib/data-dir-guard.mjs): the address must be given; the scripts that POST refuse
 * 127.0.0.1:47832 always, the read-only ones unless --allow-live-app; a script that writes into
 * PROMPT_DATA_DIR refuses an unset or protected one; the rollout dry run never opens the data
 * folder's database in place. Each script is also run here, against nothing that answers.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { isLiveAppAddress, resolveAppAddress } from '../../../scripts/lib/app-address.mjs';
import {
  checkScratchDataDir,
  defaultDataDirFor,
  envFileDataDir,
  mainCheckoutOf,
  } from '../../../scripts/lib/data-dir-guard.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const script = (name: string) => path.join(ROOT, 'scripts', name);

/** Run a script with a clean environment (no app address, no data folder) plus `extra`. */
function run(file: string, args: string[], extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of [
    'PROMPT_API_URL',
    'SCREENSHOTS_URL',
    'PROMPT_DATA_DIR',
    'PROMPT_API_TOKEN',
    'CASTCUT_USERNAME',
    'CASTCUT_PASSWORD',
  ]) {
    delete env[key];
  }
  // Nothing answers here, if a script got that far.
  env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
  env.COMFYUI_API_URL = 'http://127.0.0.1:1';
  const viaTsx = /\.mts$/.test(file) ? ['--import', 'tsx'] : [];
  return spawnSync(process.execPath, [...viaTsx, file, ...args], {
    cwd: ROOT,
    env: { ...env, ...extra } as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 90_000,
  });
}

const LIVE = 'http://127.0.0.1:47832';

describe('the app address dev scripts use', () => {
  it('knows the live app, and gives no default', () => {
    for (const url of [LIVE, 'http://localhost:47832/', 'http://[::1]:47832', 'http://127.0.0.2:47832']) {
      assert.equal(isLiveAppAddress(url), true, url);
    }
    for (const url of ['http://127.0.0.1:47956', 'http://192.168.1.5:47832', 'nonsense']) {
      assert.equal(isLiveAppAddress(url), false, url);
    }
    assert.equal(resolveAppAddress({ value: undefined, writes: false, source: '--url' }).ok, false);
    assert.equal(resolveAppAddress({ value: 'ftp://x', writes: false, source: '--url' }).ok, false);
    assert.deepEqual(
      resolveAppAddress({ value: 'http://127.0.0.1:47956/', writes: true, source: '--url' }),
      { ok: true, url: 'http://127.0.0.1:47956' }
    );
  });

  it('a writing script refuses the live app even with --allow-live-app; a reading one only without it', () => {
    assert.equal(resolveAppAddress({ value: LIVE, writes: true, allowLive: true, source: 'x' }).ok, false);
    assert.equal(resolveAppAddress({ value: LIVE, writes: false, source: 'x' }).ok, false);
    assert.equal(resolveAppAddress({ value: LIVE, writes: false, allowLive: true, source: 'x' }).ok, true);
  });

  for (const name of ['qwen-prompt.mjs', 'reference-check-live.mjs']) {
    it(`${name} (it POSTs) needs an address and refuses the live app always`, () => {
      const args = name === 'qwen-prompt.mjs' ? ['lint', '--prompt', 'x'] : ['face:x.png'];
      const none = run(script(name), args);
      assert.equal(none.status, 3, none.stderr);
      assert.match(none.stderr, /refused — no app address/);
      for (const extra of [[], ['--allow-live-app']]) {
        const live = run(script(name), [...args, ...extra], { PROMPT_API_URL: LIVE });
        assert.equal(live.status, 3, live.stderr);
        assert.match(live.stderr, /never runs against it/);
      }
    });
  }

  it('upgrade-check.mjs (read-only) needs --url, and the live app only with --allow-live-app', () => {
    const none = run(script('upgrade-check.mjs'), []);
    assert.equal(none.status, 3, none.stderr);
    assert.match(none.stderr, /refused — no app address: give --url/);
    const live = run(script('upgrade-check.mjs'), ['--url', LIVE]);
    assert.equal(live.status, 3);
    assert.match(live.stderr, /pass --allow-live-app/);
    // Another server: past the guard (nothing listens there, so it stops on the connection).
    const other = run(script('upgrade-check.mjs'), ['--url', 'http://127.0.0.1:1']);
    assert.notEqual(other.status, 3, other.stderr);
    assert.doesNotMatch(other.stderr, /refused/);
  });

  it('upgrade-seed.mjs (writes) needs --url and never runs against the live app', () => {
    const none = run(script('upgrade-seed.mjs'), []);
    assert.equal(none.status, 3, none.stderr);
    assert.match(none.stderr, /refused — no app address: give --url/);
    const live = run(script('upgrade-seed.mjs'), ['--url', LIVE, '--allow-live-app']);
    assert.equal(live.status, 3);
    assert.match(live.stderr, /never runs against it/);
    const other = run(script('upgrade-seed.mjs'), ['--url', 'http://127.0.0.1:1']);
    assert.notEqual(other.status, 3, other.stderr);
    assert.doesNotMatch(other.stderr, /refused/);
  });

  it('screenshots.mts needs an address and refuses the live app without --allow-live-app', () => {
    const none = run(script('screenshots.mts'), []);
    assert.equal(none.status, 3, none.stderr);
    assert.match(none.stderr, /refused — no app address/);
    const live = run(script('screenshots.mts'), ['--url', LIVE]);
    assert.equal(live.status, 3, live.stderr);
    assert.match(live.stderr, /pass --allow-live-app/);
  });
});

describe('the scratch data folder dev scripts write into', () => {
  let scratch = '';
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-dev-guard-'));
  });
  afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('refuses unset, the default folder (or inside / around it), and one an .env.local names — also from a worktree', () => {
    const main = fs.mkdtempSync(path.join(scratch, 'main-'));
    const live = path.join(scratch, 'live');
    fs.writeFileSync(path.join(main, '.env.local'), `PROMPT_DATA_DIR="${live}/" # the app's\n`);
    assert.equal(envFileDataDir(path.join(main, '.env.local')), live);
    const worktree = fs.mkdtempSync(path.join(scratch, 'wt-'));
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'w'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w')}\n`);
    assert.equal(mainCheckoutOf(worktree), main);
    const check = (dir?: string) =>
      checkScratchDataDir({
        env: dir === undefined ? {} : { PROMPT_DATA_DIR: dir },
        cwd: worktree,
        repoRoot: worktree,
      }).ok;
    assert.equal(check(), false);
    assert.equal(check(defaultDataDirFor(worktree)), false);
    assert.equal(check(path.join(defaultDataDirFor(worktree), 'x')), false);
    assert.equal(check(worktree), false);
    assert.equal(check(live), false);
    assert.equal(check(path.join(scratch, 'copy')), true);
  });

  it('judge-vision.mts --ask refuses an unset or default PROMPT_DATA_DIR', () => {
    const gold = fs.mkdtempSync(path.join(scratch, 'gold-'));
    const args = [gold, '--stills', scratch, '--ask'];
    const unset = run(script('pose-bench/judge-vision.mts'), args);
    assert.equal(unset.status, 3, unset.stderr);
    assert.match(unset.stderr, /judge-vision: refused — PROMPT_DATA_DIR must be set/);
    const onDefault = run(script('pose-bench/judge-vision.mts'), args, {
      PROMPT_DATA_DIR: defaultDataDirFor(ROOT),
    });
    assert.equal(onDefault.status, 3, onDefault.stderr);
    assert.match(onDefault.stderr, /overlaps, the app's data folder/);
  });

  it('adult-hash-rollout-dry-run.mts reads a copy: the data folder is left exactly as it was', () => {
    const data = path.join(scratch, 'data');
    fs.mkdirSync(data);
    const db = new DatabaseSync(path.join(data, 'studio.sqlite'));
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('CREATE TABLE gallery_entries (owner TEXT, id TEXT, json TEXT)');
    db.prepare('INSERT INTO gallery_entries VALUES (?, ?, ?)').run(
      '',
      'e1',
      JSON.stringify({ id: 'e1', status: 'completed', images: [] })
    );
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    for (const side of ['-wal', '-shm']) fs.rmSync(path.join(data, `studio.sqlite${side}`), { force: true });
    const before = fs.readdirSync(data).map(name => [name, fs.statSync(path.join(data, name)).mtimeMs]);
    const result = run(script('adult-hash-rollout-dry-run.mts'), [data, path.join(scratch, 'out')]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Nothing was written\./);
    const after = fs.readdirSync(data).map(name => [name, fs.statSync(path.join(data, name)).mtimeMs]);
    assert.deepEqual(after, before, 'no -wal / -shm added, nothing touched');
  });
});
