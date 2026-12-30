/** The unit tests' guard on what a kept answer was read from (unit-test-need-guard.mjs). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const RUNNER = fileURLToPath(new URL('./run-unit-tests.mjs', import.meta.url));
const SRC = new URL('../src/lib/sqlite/', import.meta.url).href;
const dir = mkdtempSync(join(tmpdir(), 'castcut-need-guard-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Runs a passing test file that works something out with this read. */
function run(name, sql, args = []) {
  const file = join(dir, `${name}.test.ts`);
  const read = `getStudioDb().prepare(${JSON.stringify(sql)}).all(...${JSON.stringify(args)})`;
  writeFileSync(
    file,
    `import { it } from 'node:test';
    it('passes', async () => {
      process.env.PROMPT_DATA_DIR = ${JSON.stringify(dir)};
      const { getStudioDb } = await import('${SRC}studio-db.ts');
      const { rememberNeed } = await import('${SRC}db-changes.ts');
      rememberNeed('it', () => { try { return ${read}; } catch { return null; } });
    });`
  );
  const { status, stdout, stderr } = spawnSync(process.execPath, [RUNNER, file], {
    encoding: 'utf8',
    // Not inherited from the run this test is part of.
    env: { ...process.env, NODE_OPTIONS: '', NODE_TEST_CONTEXT: undefined },
  });
  return { status, output: stdout + stderr };
}

describe('the unit tests’ guard on what a kept answer was read from', () => {
  for (const [name, sql, args, says] of [
    ['unwatched', 'SELECT owner FROM server_notices', [], 'server_notices'],
    ['checks', 'SELECT state FROM comfy_file_checks', [], 'comfy_file_checks'],
    ['setting', 'SELECT json FROM kv WHERE key = ?', ['tool-settings'], 'kv tool-settings'],
  ])
    it(`the run fails and says what was read: ${name}`, () => {
      const { status, output } = run(name, sql, args);
      assert.equal(status, 1, output);
      assert.equal(output.includes(`${name}.test.ts (need) → ${says}`), true, output);
    });

  it('a watched table and key: it passes', () => {
    assert.equal(run('table', 'SELECT id FROM gallery_entries').status, 0);
    const { status, output } = run('key', 'SELECT json FROM kv WHERE key = ?', ['adult-job-rating:a']);
    assert.equal(status, 0, output);
  });
});
