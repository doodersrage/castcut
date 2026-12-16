/** Release builds must not carry the e2e flag (check-release-env.mjs). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { readEnvText, releaseEnvProblems } from './check-release-env.mjs';

const CHECK = fileURLToPath(new URL('./check-release-env.mjs', import.meta.url));

describe('release builds must not carry the e2e flag', () => {
  it('a clean environment and .env files pass', () => {
    assert.deepEqual(releaseEnvProblems({ NODE_ENV: 'production' }, { '.env': 'PORT=47832\n' }), []);
    // Empty counts as unset.
    assert.deepEqual(releaseEnvProblems({ NEXT_PUBLIC_PLAYWRIGHT: '' }), []);
  });

  it('the flag in the environment, with any value, fails', () => {
    for (const value of ['1', 'true', '0']) {
      assert.deepEqual(releaseEnvProblems({ NEXT_PUBLIC_PLAYWRIGHT: value }), [
        'NEXT_PUBLIC_PLAYWRIGHT is set in the environment',
      ]);
    }
  });

  it('the flag in a production .env file fails, quoted or exported', () => {
    assert.deepEqual(
      releaseEnvProblems(
        {},
        {
          '.env.production': '# test\nexport NEXT_PUBLIC_PLAYWRIGHT="1"\n',
          '.env.local': 'NEXT_PUBLIC_PLAYWRIGHT=1',
        }
      ),
      [
        'NEXT_PUBLIC_PLAYWRIGHT is set in .env.production',
        'NEXT_PUBLIC_PLAYWRIGHT is set in .env.local',
      ]
    );
    // A commented line is not set.
    assert.deepEqual(releaseEnvProblems({}, { '.env': '# NEXT_PUBLIC_PLAYWRIGHT=1' }), []);
    assert.deepEqual(readEnvText("A='x'\n B = y \nbad line"), { A: 'x', B: 'y' });
  });

  it('the CLI exits 1 with the reason, 0 when clean', () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-env-'));
    try {
      const env = { ...process.env };
      delete env.NEXT_PUBLIC_PLAYWRIGHT;
      const clean = spawnSync(process.execPath, [CHECK], { cwd: dir, env, encoding: 'utf8' });
      assert.equal(clean.status, 0, clean.stderr);

      const flagged = spawnSync(process.execPath, [CHECK], {
        cwd: dir,
        env: { ...env, NEXT_PUBLIC_PLAYWRIGHT: '1' },
        encoding: 'utf8',
      });
      assert.equal(flagged.status, 1);
      assert.match(flagged.stderr, /Release builds must not carry the e2e flag/);

      writeFileSync(join(dir, '.env.production'), 'NEXT_PUBLIC_PLAYWRIGHT=1\n');
      const fromFile = spawnSync(process.execPath, [CHECK], { cwd: dir, env, encoding: 'utf8' });
      assert.equal(fromFile.status, 1);
      assert.match(fromFile.stderr, /in \.env\.production/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
