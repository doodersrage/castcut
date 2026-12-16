#!/usr/bin/env node
/**
 * Runs every unit test in the repository through Node's built-in test runner (via tsx for TS
 * support): every `*.test.*` and `*.unit.*` file, wherever it sits, except Playwright's specs under
 * e2e/. scripts/unit-test-files.mjs says which files those are.
 *
 * Two hand-kept lists came before this and both stopped growing: the one in package.json's `test`
 * script (51 files never ran, 2026-08-31), then this script's src/lib-only collection plus a fixed
 * list, which left the tests under src/hooks out (issue #338). So the runner now collects from the
 * whole repository, and it fails before running anything if a file named like a test would still
 * be left out (a `*.spec.ts` outside e2e/, say).
 *
 * Any extra CLI args (e.g. --test-name-pattern=foo) are forwarded to `node --test`.
 */

import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  collectUnitTestFiles,
  findUncollectedTestFiles,
  listRepoFiles,
} from './unit-test-files.mjs';

const ROOT = new URL('..', import.meta.url).pathname;

const repoFiles = listRepoFiles(ROOT);
const uncollected = findUncollectedTestFiles(ROOT, repoFiles);
if (uncollected.length > 0) {
  console.error(
    `${uncollected.length} file(s) are named like tests but neither npm test nor Playwright runs them:\n` +
      uncollected.map(path => `  ${path}`).join('\n') +
      '\nName a unit test *.test.ts (or *.unit.ts under e2e/); Playwright specs go in e2e/.'
  );
  process.exit(1);
}
const allTestFiles = collectUnitTestFiles(ROOT, repoFiles);
const inLib = allTestFiles.filter(path => path.startsWith('src/lib/')).length;

console.log(
  `Running ${allTestFiles.length} test files (${inLib} under src/lib + ${allTestFiles.length - inLib} elsewhere).`
);

const extraArgs = process.argv.slice(2);
// Every test's temp folders (mkdtemp under os.tmpdir()) go in one folder for this run, removed
// when it ends: tests that never cleaned up filled the shared /tmp (2,000 folders, 2026-12-15).
const systemTmp = tmpdir();
const runTmp = mkdtempSync(join(systemTmp, 'castcut-unit-run-'));
// tsx keeps its compile cache in tmpdir()/tsx-<uid>: the real one is linked in, so a run keeps it
// (removing runTmp removes the link, never the cache).
const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
if (uid !== undefined && existsSync(join(systemTmp, `tsx-${uid}`))) {
  symlinkSync(join(systemTmp, `tsx-${uid}`), join(runTmp, `tsx-${uid}`));
}
// Secrets the server generates on first start (auth/generated-secrets.ts) go to a throwaway
// folder, not the checkout's .prompt-studio-data.
const secretsDir = mkdtempSync(join(runTmp, 'castcut-test-secrets-'));
// Same for the app's copies of ComfyUI input pictures (comfyui/input-store-server.ts).
const inputStoreDir = mkdtempSync(join(runTmp, 'castcut-test-inputs-'));
const cleanUp = () => rmSync(runTmp, { recursive: true, force: true });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanUp();
    process.exit(130);
  });
}
const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--experimental-test-module-mocks', '--test', ...extraArgs, ...allTestFiles],
  {
    stdio: 'inherit',
    cwd: ROOT,
    env: {
      ...process.env,
      TMPDIR: runTmp,
      TMP: runTmp,
      TEMP: runTmp,
      CASTCUT_SECRETS_DIR: secretsDir,
      CASTCUT_INPUT_STORE_DIR: inputStoreDir,
    },
  }
);
cleanUp();

process.exit(result.status ?? 1);
