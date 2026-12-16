#!/usr/bin/env node
/**
 * Release builds must not carry the e2e flag. NEXT_PUBLIC_PLAYWRIGHT is set only for the e2e test
 * server's build (playwright.config.ts, ci.yml); Next.js inlines NEXT_PUBLIC_* at `next build`,
 * so a release built with it would keep test behaviour (no update check, #438). release.yml and
 * the Dockerfile run this right before their `npm run build`.
 *
 * Checked: the environment, and the .env files `next build` reads for production (.env,
 * .env.production, .env.local, .env.production.local) in the folder it runs in.
 *
 * CLI: `node scripts/check-release-env.mjs` — exit 1 with the reason on stderr when the flag is set.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The build-time flags a release must not have. */
export const E2E_BUILD_FLAGS = ['NEXT_PUBLIC_PLAYWRIGHT'];

/** The .env files `next build` loads for production, in the order it reads them. */
export const PRODUCTION_ENV_FILES = [
  '.env',
  '.env.production',
  '.env.local',
  '.env.production.local',
];

/** `NAME=value` lines of a .env file (comments, blanks and `export ` allowed; quotes dropped). */
export function readEnvText(text) {
  const values = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    values[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return values;
}

/**
 * Why this build is not a release build: one line per flag found, '' list when clean. `files`
 * maps a .env file name to its text (only the ones that exist).
 */
export function releaseEnvProblems(env, files = {}) {
  const problems = [];
  for (const flag of E2E_BUILD_FLAGS) {
    if (env[flag]?.trim()) problems.push(`${flag} is set in the environment`);
    for (const name of PRODUCTION_ENV_FILES) {
      if (files[name] === undefined) continue;
      if (readEnvText(files[name])[flag]?.trim()) problems.push(`${flag} is set in ${name}`);
    }
  }
  return problems;
}

/** The production .env files in `dir` that exist, by name. */
export function readProductionEnvFiles(dir) {
  const files = {};
  for (const name of PRODUCTION_ENV_FILES) {
    const path = join(dir, name);
    if (existsSync(path)) files[name] = readFileSync(path, 'utf8');
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = releaseEnvProblems(process.env, readProductionEnvFiles(process.cwd()));
  if (problems.length) {
    for (const problem of problems) {
      console.error(`Release builds must not carry the e2e flag: ${problem}.`);
    }
    process.exit(1);
  }
  console.log('Release build environment: no e2e flag.');
}
