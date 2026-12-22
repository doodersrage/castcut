import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import { e2eApiHeaders } from './e2e/helpers/auth';
import { e2eDataDir } from './e2e/helpers/data-dir';
import { refuseRealComfyUi } from './e2e/helpers/comfyui-guard';

function loadEnvLocal(): void {
  const path = resolve(__dirname, '.env.local');
  if (!existsSync(path)) {
    return;
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const separator = trimmed.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadEnvLocal();

// The test server's ComfyUI: a stand-in's port, where nothing answers unless a spec starts one
// (e2e/helpers/fake-comfyui.ts FAKE_COMFY_URL). The shell or .env.local may name another.
const testComfyUiUrl = process.env.COMFYUI_API_URL ?? 'http://127.0.0.1:27942';
// A local run never reaches a real ComfyUI (2026-12-08): refuse to start when the test server's
// ComfyUI address is not a stand-in's and something answers there (scripts/e2e-comfyui-guard.mjs).
// Once, in the main process (workers load this file too); CI has no ComfyUI and is not checked.
if (!process.env.TEST_WORKER_INDEX) {
  refuseRealComfyUi({ COMFYUI_API_URL: testComfyUiUrl, COMFYUI_POOL: process.env.COMFYUI_POOL });
}

const baseURL = process.env.PROMPT_API_URL ?? 'http://127.0.0.1:47832';
// E2E_PROD=1: a local run against a production build, as CI runs. `next dev` compiles each route
// on its first visit and Fast Refresh reloads pages under a test: "Loading scene" and lost
// navigations that a build never shows. Its port is the run's own (PROMPT_API_URL), never the
// `start` script's 47832. Webpack, as `npm run dev` is: Turbopack won't build a worktree whose
// node_modules is a link to the main checkout's.
const productionServer = Boolean(process.env.CI || process.env.E2E_PROD);
// E2E_REUSE_BUILD=1 (ci.yml): start the build the CI step before this one made, instead of making the
// same one again. Only for a step whose settings are the same as that step's: NEXT_PUBLIC_* values
// are fixed when the app is built. No build there: make it.
const reuseBuild =
  process.env.E2E_REUSE_BUILD === '1' && existsSync(resolve(__dirname, '.next/BUILD_ID'));
const localStart = `npx next build --webpack && npx next start -p ${new URL(baseURL).port || '47832'}`;
const authStorage = resolve(__dirname, 'e2e/.auth/user.json');

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  // Parallel workers + next dev race on navigation (ERR_ABORTED).
  workers: process.env.CI ? 1 : undefined,
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  // Playwright's usual reporter, plus the count of test reads sent again after a dropped
  // connection (e2e/helpers/read-retry.ts, #75): "e2e read retries: N" at the end of each run.
  // In CI, each spec file's time as well ("e2e spec time: …", e2e/helpers/spec-time-reporter.ts):
  // the numbers the e2e shards are balanced by (scripts/e2e-shards.mjs).
  reporter: [
    [process.env.CI ? 'dot' : 'list'],
    ['./e2e/helpers/read-retry-reporter.ts'],
    ...(process.env.CI ? [['./e2e/helpers/spec-time-reporter.ts'] as [string]] : []),
  ],
  use: {
    baseURL,
    extraHTTPHeaders: e2eApiHeaders(),
    trace: 'off',
    storageState: existsSync(authStorage) ? authStorage : undefined,
  },
  webServer: {
    // Production server avoids Fast Refresh aborting in-flight navigations under CI.
    command: process.env.CI
      ? reuseBuild
        ? 'npm run start'
        : 'npm run build && npm run start'
      : productionServer
        ? localStart
        : 'npm run dev',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: process.env.CI ? 300_000 : productionServer ? 600_000 : 120_000,
    env: {
      ...process.env,
      NEXT_PUBLIC_PLAYWRIGHT: '1',
      // Every worker is the same client to the server: a full parallel run makes more than
      // the default 120 requests a minute to one route and gets 429s (an empty navigation,
      // "No Cast lead"…) that look like flaky tests.
      API_RATE_LIMIT_MAX: process.env.API_RATE_LIMIT_MAX ?? '100000',
      // Its own empty data dir (e2e/helpers/data-dir.ts): locally, not .env.local's real one; in
      // CI, server storage at all — without it a server-rendered run is refused (503) and its
      // test failed every CI run (scene.spec.ts, "a run rendered on the server…", 2026-11-18).
      PROMPT_DATA_DIR: e2eDataDir(),
      // The stand-ins below listen on 279xx, below Linux's range for outgoing connections
      // (32768–60999): on 4794x a long run's own connections could take the port before a spec
      // started its stand-in (EADDRINUSE on 47942, picture-arrival.spec.ts, 2026-12-07).
      // Luma is never the real one in a test: a stand-in on this port (e2e/helpers/fake-luma.ts).
      LUMA_API_URL: process.env.LUMA_API_URL ?? 'http://127.0.0.1:27941',
      // The test server's ComfyUI (testComfyUiUrl above, checked by the guard) — never the
      // user's ComfyUI.
      COMFYUI_API_URL: testComfyUiUrl,
      // The writer job's steps (writer-job-server.ts): a stand-in the spec answers
      // (e2e/helpers/fake-writer.ts), never an LLM.
      CASTCUT_WRITER_STEPS_URL: process.env.CASTCUT_WRITER_STEPS_URL ?? 'http://127.0.0.1:27943',
      // Cut's lines read by the server's job: a stand-in a spec answers (e2e/helpers/fake-narration.ts);
      // nothing listening, the job's reads fail fast and the page reads them, as before.
      CASTCUT_NARRATION_URL: process.env.CASTCUT_NARRATION_URL ?? 'http://127.0.0.1:27944',
      // The picture check's model is never fetched in a test (and the stand-in's pictures say
      // nothing). The model off alone sends every take to the adult check (fail closed); the
      // words-only switch reads takes by their words, as before — honoured only because this
      // build has NEXT_PUBLIC_PLAYWRIGHT=1 (nudity-classifier.ts pictureCheckWordsOnly).
      CASTCUT_NUDITY_CLASSIFIER: process.env.CASTCUT_NUDITY_CLASSIFIER ?? 'off',
      CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY: process.env.CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY ?? '1',
      // Collab is off by default (COLLAB_ENABLED, 2026-12-10); the test server turns it on for
      // e2e/collab.spec.ts. The off-by-default refusals are unit tests (collab-access.test.ts).
      COLLAB_ENABLED: process.env.COLLAB_ENABLED ?? '1',
    },
  },
});
