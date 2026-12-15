/**
 * Which files `npm test` runs (scripts/run-unit-tests.mjs), and the check that no test file is left
 * out (issue #338: tests under src/hooks never ran, because the runner only looked in src/lib plus
 * a hand-kept list).
 *
 * Every `*.test.*` and `*.unit.*` file (ts, tsx, mts, cts, js, mjs, cjs) in the repository is a unit
 * test, wherever it sits, except under e2e/: Playwright's testDir is e2e and its default testMatch
 * loads `*.spec.*` and `*.test.*` there, so those are its specs. Unit tests that live in e2e/ are
 * named `*.unit.*` for that reason.
 *
 * The files come from git: tracked files plus new ones not yet added, without anything .gitignore
 * leaves out (node_modules, .next, build output, data folders). Without git (an unpacked tarball),
 * the folders tests live in are walked instead.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SCRIPT_EXT = String.raw`\.[cm]?[jt]sx?$`;
/** A unit test, by name: `x.test.ts`, `x.unit.mjs`, `x.test.tsx` and so on. */
export const UNIT_TEST_NAME = new RegExp(String.raw`\.(test|unit)` + SCRIPT_EXT);
/** Any file named like a test for some runner (unit or Playwright). */
export const TEST_LIKE_NAME = new RegExp(String.raw`\.(test|spec|unit)` + SCRIPT_EXT);
/** Playwright's specs: `*.spec.*` and `*.test.*` under e2e/ (playwright.config.ts, testDir 'e2e'). */
export const PLAYWRIGHT_NAME = new RegExp(String.raw`^e2e/.*\.(test|spec)` + SCRIPT_EXT);

/** Repository-relative paths with forward slashes. */
function toPosix(path) {
  return path.split(sep).join('/');
}

/** Folders walked when git is not there; skipped folder names anywhere below them. */
const FALLBACK_ROOTS = ['src', 'scripts', 'desktop', 'e2e'];
const FALLBACK_SKIP = new Set(['node_modules', '.next', 'dist', 'out', 'build', '.git']);

function walk(root, dir, results) {
  for (const entry of readdirSync(dir)) {
    if (FALLBACK_SKIP.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(root, full, results);
    else results.push(toPosix(relative(root, full)));
  }
}

/**
 * Every file in the repository, repository-relative: from git when it can answer, else a walk of
 * the folders tests live in.
 */
export function listRepoFiles(root) {
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (git.status === 0 && git.stdout) {
    // --cached still lists a tracked file deleted in the working tree; it can't be run.
    return git.stdout
      .split('\0')
      .filter(Boolean)
      .filter(path => existsSync(join(root, path)));
  }
  console.warn(
    `git not available; collected tests by walking ${FALLBACK_ROOTS.join(', ')} (other folders are not searched).`
  );
  const results = [];
  for (const top of FALLBACK_ROOTS) {
    const dir = join(root, top);
    if (existsSync(dir)) walk(root, dir, results);
  }
  return results;
}

/** Whether `npm test` runs this file (a repository-relative path). */
export function isUnitTestFile(path) {
  return UNIT_TEST_NAME.test(path) && !PLAYWRIGHT_NAME.test(path);
}

/** The unit test files `npm test` runs, repository-relative and sorted. */
export function collectUnitTestFiles(root, files = listRepoFiles(root)) {
  return files.filter(isUnitTestFile).sort();
}

/**
 * Files named like tests that neither `npm test` nor Playwright runs: a `*.spec.*` outside e2e/,
 * for example. `npm test` fails while there are any, so a test can't be left out silently.
 */
export function findUncollectedTestFiles(root, files = listRepoFiles(root)) {
  const collected = new Set(collectUnitTestFiles(root, files));
  return files
    .filter(path => TEST_LIKE_NAME.test(path))
    .filter(path => !collected.has(path) && !PLAYWRIGHT_NAME.test(path))
    .sort();
}
