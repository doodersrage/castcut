/**
 * The engine warm-up sends a copy of a graph the app queued before. It never loads a file of that
 * graph: a template whose warm-up copy would still load one (a clip loader, an unknown loader) is
 * not kept, and one kept before is not sent.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const COMFY = 'http://127.0.0.1:8188';
const realFetch = globalThis.fetch;
const savedDataDir = process.env.PROMPT_DATA_DIR;
let dataDir = '';
let posted: Array<Record<string, { class_type: string; inputs: Record<string, unknown> }>> = [];

/** A still graph whose sampler starts from `loader` (an img2img / video-to-video shape). */
function graphFrom(ckpt: string, loader: { class_type: string; inputs: Record<string, unknown> }) {
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'a room', clip: ['1', 1] } },
    '5': loader,
    '6': { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['1', 2] } },
    '8': {
      class_type: 'KSampler',
      inputs: {
        ...{ model: ['1', 0], positive: ['2', 0], negative: ['2', 0], latent_image: ['6', 0] },
        ...{ seed: 1, steps: 20, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 },
      },
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['1', 2] } },
    '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'Castcut' } },
  };
}

async function comfy(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input.toString());
  if (url.host !== '127.0.0.1:8188') return new Response('nope', { status: 404 });
  if (url.pathname === '/queue') return Response.json({ queue_running: [], queue_pending: [] });
  if (url.pathname === '/history') return Response.json({});
  if (url.pathname === '/system_stats') return Response.json({});
  if (url.pathname === '/prompt' && init?.method === 'POST') {
    posted.push(JSON.parse(String(init.body)).prompt);
    return Response.json({ prompt_id: `warm-${posted.length}` });
  }
  return new Response('nope', { status: 404 });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-warm-up-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  // A template kept by an earlier release: its warm-up copy loads the user's clip.
  const { buildWarmUpGraph } = await import('./comfy-warm-up');
  const kept = buildWarmUpGraph(
    graphFrom('kept.safetensors', {
      class_type: 'VHS_LoadVideo',
      inputs: { video: 'my-holiday.mp4' },
    })
  );
  assert.ok(kept, 'a warm-up copy');
  fs.writeFileSync(
    path.join(dataDir, 'comfy-warm-up-templates.json'),
    JSON.stringify({
      'kept.safetensors': { graph: kept, modelIds: ['kept-engine'], files: [], at: 1 },
    })
  );
  globalThis.fetch = comfy as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const loads = (graph: Record<string, { class_type: string }>, name: string) =>
  JSON.stringify(graph).includes(name);

describe('the warm-up loads no file of the graph it copies', () => {
  it('a template kept before, whose copy loads a clip, is not sent', async () => {
    const { runEngineWarmUp } = await import('./comfy-warm-up-server');
    posted = [];
    const result = await runEngineWarmUp({ baseUrl: COMFY, models: ['kept-engine'] });
    assert.deepEqual(result, { queued: false, reason: 'no-template' });
    assert.equal(posted.length, 0, 'nothing reached ComfyUI');
  });

  for (const loader of [
    { class_type: 'VHS_LoadVideo', inputs: { video: 'my-clip.mp4' } },
    { class_type: 'LoadVideo', inputs: { file: 'my-clip.mp4' } },
    { class_type: 'SomePackLoadPicture', inputs: { path: 'my-clip.mp4' } },
  ]) {
    it(`a graph that starts from ${loader.class_type}: not kept as a template, nothing sent`, async () => {
      const { rememberWarmUpTemplate, runEngineWarmUp } = await import('./comfy-warm-up-server');
      posted = [];
      const model = `${loader.class_type}-engine`;
      rememberWarmUpTemplate({
        graph: graphFrom(`${loader.class_type}.safetensors`, loader),
        model,
      });
      const result = await runEngineWarmUp({ baseUrl: COMFY, models: [model] });
      assert.deepEqual(result, { queued: false, reason: 'no-template' });
      assert.equal(posted.length, 0, 'nothing reached ComfyUI');
    });
  }

  it('a graph that starts from an upload by LoadImage still warms up, without the upload', async () => {
    const { rememberWarmUpTemplate, runEngineWarmUp } = await import('./comfy-warm-up-server');
    posted = [];
    rememberWarmUpTemplate({
      graph: graphFrom('still.safetensors', {
        class_type: 'LoadImage',
        inputs: { image: 'my-upload.png' },
      }),
      model: 'still-engine',
    });
    const result = await runEngineWarmUp({ baseUrl: COMFY, models: ['still-engine'] });
    assert.equal(result.queued, true);
    assert.equal(posted.length, 1);
    assert.equal(loads(posted[0]!, 'my-upload.png'), false, 'the upload is not loaded');
  });
});
