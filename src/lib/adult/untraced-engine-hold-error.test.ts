/**
 * An engine output no one could be traced to, whose hold can't be written: never shown or sent
 * out without its hold (fail closed) — the view route answers 503, and an in-process read or one
 * leaving the app is refused.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';

const DIFFUSERS = 'http://127.0.0.1:7861';
const JOB = 'aaaaaaaa-1111-4222-8333-444444444444';
const realFetch = globalThis.fetch;
const previous = {
  data: process.env.PROMPT_DATA_DIR,
  auth: process.env.PROMPT_AUTH_ENABLED,
  diffusers: process.env.DIFFUSERS_API_URL,
};
let tempDir = '';
let view: typeof import('../../app/api/diffusers/view/route');
let readServer: typeof import('../comfyui/file-read-server');
let db: typeof import('../sqlite/studio-db');

before(async () => {
  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  class UntracedHoldFailed extends Error {}
  // The hold can't be written (the store refused it).
  mock.module('./untraced-file-check-server', {
    namedExports: {
      UntracedHoldFailed,
      UNTRACED_RETRY_AFTER_MS: 600_000,
      keepableBytes: (bytes: Uint8Array) => bytes,
      untracedHoldId: (key: string) => `untraced:${key}`,
      ensureUntracedFileCheck: () => {
        throw new UntracedHoldFailed('the hold could not be recorded');
      },
    },
  });
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-engine-hold-error-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.DIFFUSERS_API_URL = DIFFUSERS;
  delete process.env.PROMPT_AUTH_ENABLED;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.pathname === '/v1/view') {
      return new Response('an old clip', { status: 200, headers: { 'content-type': 'video/mp4' } });
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  db = await import('../sqlite/studio-db');
  readServer = await import('../comfyui/file-read-server');
  view = await import('../../app/api/diffusers/view/route');
});

after(() => {
  globalThis.fetch = realFetch;
  db.closeStudioDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
  for (const [key, value] of [
    ['PROMPT_DATA_DIR', previous.data],
    ['PROMPT_AUTH_ENABLED', previous.auth],
    ['DIFFUSERS_API_URL', previous.diffusers],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('an untraced engine output whose hold can’t be written', () => {
  it('its view route answers 503, not the file', async () => {
    const response = await view.GET(
      new Request(`http://castcut.test/api/diffusers/view?filename=${JOB}.mp4&subfolder=&type=output`)
    );
    assert.equal(response.status, 503);
  });

  it('a read in the app, or one leaving it, is refused', () => {
    for (const leaving of [false, true]) {
      assert.throws(
        () =>
          readServer.assertEngineFileServable(
            { kind: 'local' },
            { filename: `${JOB}.mp4`, subfolder: '' },
            new Uint8Array([1, 2, 3]),
            { engine: 'diffusers', contentType: 'video/mp4' },
            leaving
          ),
        (error: unknown) => readServer.isComfyFileRefused(error) && error.reason === 'adult'
      );
    }
  });
});
