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
 * Name test files to run only those: `node scripts/run-unit-tests.mjs src/lib/day/scenes.test.ts`.
 * Any other CLI args (e.g. --test-name-pattern=foo) are forwarded to `node --test`.
 *
 * No test reaches a real service (ComfyUI, the LLM, the app, the internet):
 * scripts/unit-test-network-guard.mjs is loaded into every test process and refuses it, and the
 * run fails when one tried. scripts/unit-test-need-guard.mjs does the same for a table read, but not
 * watched, while what a file needs is worked out.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  collectUnitTestFiles,
  findUncollectedTestFiles,
  isUnitTestFile,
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
const args = process.argv.slice(2);
const repoPath = arg => relative(ROOT, resolve(arg));
const isFileArg = arg => !arg.startsWith('-') && isUnitTestFile(repoPath(arg));
const namedFiles = args.filter(isFileArg).map(repoPath);
const extraArgs = args.filter(arg => !isFileArg(arg));
const missing = namedFiles.filter(path => !existsSync(join(ROOT, path)));
if (missing.length > 0) {
  console.error(`No such test file: ${missing.join(', ')}`);
  process.exit(1);
}
const allTestFiles = namedFiles.length ? namedFiles : collectUnitTestFiles(ROOT, repoFiles);
const inLib = allTestFiles.filter(path => path.startsWith('src/lib/')).length;

console.log(
  `Running ${allTestFiles.length} test files (${inLib} under src/lib + ${allTestFiles.length - inLib} elsewhere).`
);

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
// The network guard, in every test process and the Node children it starts; what it refused is
// written here, as code under test often swallows the error.
const guard = new URL('./unit-test-network-guard.mjs', import.meta.url).href;
const refusedLog = join(runTmp, 'refused-connections.jsonl');
const needGuard = new URL('./unit-test-need-guard.mjs', import.meta.url).href;
const unwatchedLog = join(runTmp, 'unwatched-reads.jsonl');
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
      NODE_OPTIONS:
        `${process.env.NODE_OPTIONS ?? ''} --import=${guard} --import=${needGuard}`.trim(),
      CASTCUT_UNIT_NETWORK_LOG: refusedLog,
      CASTCUT_UNIT_NEED_LOG: unwatchedLog,
    },
  }
);
const linesOf = log =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
    : [];
const refused = linesOf(refusedLog);
const unwatched = linesOf(unwatchedLog);
cleanUp();

if (refused.length > 0) {
  console.error(
    `\n${refused.length} connection(s) to a real service refused (scripts/unit-test-network-guard.mjs):\n` +
      refused.map(({ file, address }) => `  ${file} → ${address}`).join('\n')
  );
}
if (unwatched.length > 0) {
  console.error(
    `\n${unwatched.length} read(s) of what isn't watched (src/lib/sqlite/db-changes.ts NEED_TABLES, NEED_KV_KEYS):\n` +
      unwatched.map(({ file, table, what }) => `  ${file} (${what}) → ${table}`).join('\n')
  );
}
process.exit(refused.length + unwatched.length > 0 ? result.status || 1 : (result.status ?? 1));
