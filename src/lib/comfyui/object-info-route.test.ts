/**
 * /api/comfyui/object-info with a ComfyUI address the server is not configured with (#116): a
 * refusal (400, code address_not_configured), not "ComfyUI offline", so the page can read the
 * server's default ComfyUI instead of showing nothing.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('/api/comfyui/object-info: a refused address', () => {
  const saved = {
    comfy: process.env.COMFYUI_API_URL,
    dataDir: process.env.PROMPT_DATA_DIR,
  };
  beforeEach(() => {
    // Configured: a dead port, so nothing is contacted.
    process.env.COMFYUI_API_URL = 'http://127.0.0.1:1';
    delete process.env.PROMPT_DATA_DIR;
  });
  afterEach(() => {
    for (const [key, name] of [
      ['comfy', 'COMFYUI_API_URL'],
      ['dataDir', 'PROMPT_DATA_DIR'],
    ] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  it('answers 400 with its code, not offline', async () => {
    const { GET } = await import('../../app/api/comfyui/object-info/route');
    const response = await GET(
      new Request(
        `http://app/api/comfyui/object-info?comfyUrl=${encodeURIComponent('http://10.0.0.9:8188')}`
      )
    );
    const body = (await response.json()) as { code?: string; offline?: boolean };
    assert.equal(response.status, 400);
    assert.equal(body.code, 'address_not_configured');
    assert.notEqual(body.offline, true);
  });
});
