/**
 * /api/lora-train start posts to a trainer webhook: env TRAINER_URL, else a trainer address saved
 * through /api/engine-addresses. An address the request body names on its own is refused (400)
 * before a job is recorded or anything is contacted. Every fetch is stubbed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { resetEngineAddressesForTests, saveEngineAddress } from '../server/engine-addresses';
import { ADDRESS_NOT_CONFIGURED_TEXT } from '../server/url-safety';
import { listDurableTrainJobs } from './train-store';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
type Route = (request: Request) => Promise<Response>;
let trainPost: Route;
before(async () => {
  trainPost = (await import('../../app/api/lora-train/route')).POST;
});

const ENV_KEYS = [
  'TRAINER_URL',
  'TRAINER_COMMAND',
  'TRAINER_KOHYA_SCRIPT',
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
let fetched: string[] = [];
let tempDir = '';

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  closeStudioDb();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-lora-train-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  resetEngineAddressesForTests();
  fetched = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  closeStudioDb();
  resetEngineAddressesForTests();
  fs.rmSync(tempDir, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

const start = (trainerUrl: string) =>
  trainPost(
    new Request('http://127.0.0.1:47968/api/lora-train', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', trigger: 'mara', trainerUrl }),
    })
  );

describe('the trainer address a LoRA train start names', () => {
  it('is refused when the server is not configured with it, and nothing is contacted', async () => {
    for (const url of [
      'http://127.0.0.1:7860/train',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5:8080/admin',
      'https://example.com/hook',
    ]) {
      const response = await start(url);
      assert.equal(response.status, 400, url);
      const data = (await response.json()) as { error?: string };
      assert.ok(data.error?.includes(ADDRESS_NOT_CONFIGURED_TEXT), data.error);
      assert.match(
        data.error ?? '',
        /Settings → ComfyUI → LoRA train loop .*: click into the Trainer URL field, then out of it\./
      );
    }
    assert.deepEqual(fetched, []);
    assert.deepEqual(listDurableTrainJobs(), []);
  });

  it('is posted to once saved through Settings', async () => {
    saveEngineAddress('trainer', 'http://127.0.0.1:7860/train');
    const response = await start('http://localhost:7860/train/');
    assert.equal(response.status, 200);
    assert.deepEqual(fetched, ['http://localhost:7860/train/']);
  });

  it('gives way to env TRAINER_URL, which is used whatever the page sends', async () => {
    process.env.TRAINER_URL = 'http://127.0.0.1:7999/hook';
    const response = await start('http://10.0.0.5:8080/admin');
    assert.equal(response.status, 200);
    assert.deepEqual(fetched, ['http://127.0.0.1:7999/hook']);
  });
});
