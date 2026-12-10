/**
 * The ComfyUI reader and an untraced file whose check can't start: whatever goes wrong, the file
 * isn't shown without its hold (503), and the failure is logged.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';

const COMFY = 'http://127.0.0.1:1';
const realFetch = globalThis.fetch;
const previous = {
  data: process.env.PROMPT_DATA_DIR,
  auth: process.env.PROMPT_AUTH_ENABLED,
  comfy: process.env.COMFYUI_API_URL,
};
let tempDir = '';
let view: typeof import('../../app/api/comfyui/view/route');
let db: typeof import('../sqlite/studio-db');

before(async () => {
  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  class UntracedHoldFailed extends Error {}
  // The check can't start for a reason other than its hold (a bug, a store error).
  mock.module('../adult/untraced-file-check-server', {
    namedExports: {
      UntracedHoldFailed,
      keepableBytes: (bytes: Uint8Array) => bytes,
      ensureUntracedFileCheck: () => {
        throw new TypeError('the check could not start');
      },
    },
  });
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-view-untraced-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.PROMPT_AUTH_ENABLED;
  // A stand-in ComfyUI with one file no one could be traced to.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.pathname === '/view') {
      return new Response('an untraced picture', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }
    if (url.pathname === '/api/jobs') return new Response('no jobs api', { status: 404 });
    return Response.json({});
  }) as typeof fetch;
  db = await import('../sqlite/studio-db');
  view = await import('../../app/api/comfyui/view/route');
});

after(() => {
  globalThis.fetch = realFetch;
  db.closeStudioDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
  for (const [key, value] of [
    ['PROMPT_DATA_DIR', previous.data],
    ['PROMPT_AUTH_ENABLED', previous.auth],
    ['COMFYUI_API_URL', previous.comfy],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('/api/comfyui/view: an untraced file whose check throws', () => {
  it('is not shown (503), and the failure is logged', async () => {
    const errors = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
    try {
      const response = await view.GET(
        new Request('http://castcut.test/api/comfyui/view?filename=odd.png&subfolder=&type=output')
      );
      assert.equal(response.status, 503);
      assert.match(
        ((await response.json()) as { error: string }).error,
        /could not be started or recorded/
      );
    } finally {
      console.error = errors;
    }
    assert.ok(
      logged.some(line => /the check could not start/.test(line)),
      'logged'
    );
  });
});
