import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Set when this run made its own data folder (and removes it when the run ends). */
const CREATED_FLAG = 'PROMPT_E2E_DATA_DIR_CREATED';

/**
 * The PROMPT_DATA_DIR of the server a local run starts. Tests seed Cast records, settings and
 * gallery entries and reset settings to their defaults — never in the studio's real data dir
 * (.env.local's). The server's copy also flowed back into the tests: a real Cast and settings
 * where CI has none.
 *
 * A fresh, empty folder for each run unless PROMPT_E2E_DATA_DIR names one: a folder kept from an
 * earlier run (the fixed /tmp/castcut-e2e-data until 2026-12-08) still held that run's server
 * Scene runs under the specs' fixed run ids (run-pin, run-preview, all "done"), so the server
 * answered "done" at once and nothing rendered — the stand-in got 0 jobs. CI has the same folder
 * problem within a job: its e2e steps (gallery, play, ops, the full suite, both sign-in steps and
 * their targeted reruns) each start a server on one runner, and before this all of them used the
 * one fixed folder — a later step found an earlier step's runs. Each Playwright run now gets its
 * own. The folder is shared with the workers through the environment.
 */
export function e2eDataDir(): string {
  const named = process.env.PROMPT_E2E_DATA_DIR?.trim();
  if (named) return named;
  // Only named here: the server makes it when it first stores something, so a run that never
  // starts one (`--list`) leaves nothing behind.
  const fresh = join(tmpdir(), `castcut-e2e-data-${randomBytes(6).toString('hex')}`);
  process.env.PROMPT_E2E_DATA_DIR = fresh;
  process.env[CREATED_FLAG] = '1';
  return fresh;
}

/** Remove the folder {@link e2eDataDir} made for this run (never one the caller named). */
export function removeCreatedE2eDataDir(): void {
  const dir = process.env.PROMPT_E2E_DATA_DIR?.trim();
  if (process.env[CREATED_FLAG] === '1' && dir) {
    rmSync(dir, { recursive: true, force: true });
  }
}
