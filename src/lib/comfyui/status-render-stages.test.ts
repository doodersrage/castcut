/**
 * A finished job's stages (status.ts fetchRenderStages): the Castcut pack's /castcut/timings is
 * asked only when the pack lists the route — a ComfyUI without it would answer 404 for every
 * finished job (Castcut nodes review, 2026-12-21).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

/** A stand-in ComfyUI on its own address (the pack's info is cached by address). */
async function finishedJobStatus(port: number, packRoutes: string[] | null) {
  const comfy = `http://127.0.0.1:${port}`;
  const previous = process.env.COMFYUI_API_URL;
  process.env.COMFYUI_API_URL = comfy;
  const asked: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = new URL(String(url));
    asked.push(target.pathname);
    if (target.pathname === '/api/jobs/p-done') {
      return Response.json({ id: 'p-done', status: 'completed', outputs: {} });
    }
    if (target.pathname === '/history/p-done') {
      return Response.json({ 'p-done': { outputs: {}, prompt: [0, 'p-done', {}] } });
    }
    if (target.pathname === '/castcut/info' && packRoutes) {
      return Response.json({ version: '1.11.0', routes: packRoutes, analyze: {} });
    }
    if (target.pathname === '/castcut/timings' && packRoutes?.includes('timings')) {
      return Response.json({ unknown: true });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  try {
    const { getComfyUiPromptStatus } = await import('./status');
    const status = await getComfyUiPromptStatus('p-done');
    return { status, asked };
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.COMFYUI_API_URL;
    else process.env.COMFYUI_API_URL = previous;
  }
}

describe('a finished job’s stages', () => {
  it('no Castcut pack: /castcut/timings is not asked', async () => {
    const { status, asked } = await finishedJobStatus(21, null);
    assert.equal(status.status, 'completed');
    assert.ok(!asked.includes('/castcut/timings'), asked.join(', '));
  });

  it('a pack from before the timings route: not asked', async () => {
    const { asked } = await finishedJobStatus(22, ['analyze', 'stage']);
    assert.ok(!asked.includes('/castcut/timings'));
  });

  it('a pack with the route: asked', async () => {
    const { asked } = await finishedJobStatus(23, ['analyze', 'stage', 'timings']);
    assert.ok(asked.includes('/castcut/timings'));
  });
});
