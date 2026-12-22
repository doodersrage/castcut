/**
 * The duo count on a ComfyUI with the Castcut pack (Castcut nodes review, 2026-12-21): the pack
 * answers it, so the count graph's node lookups wait until the pack's call has failed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import { DUO_FACE_MODEL, DUO_HAND_MODEL } from './duo-still-check';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const IMAGE = '/api/comfyui/view?filename=duo-1.png&subfolder=&type=output';
const reply = JSON.parse(
  readFileSync(new URL('../__fixtures__/castcut-duo-counts.json', import.meta.url), 'utf8')
) as { counts: Record<string, number>; openposeJson: string };

/**
 * A stand-in ComfyUI on its own address (the node lookups are cached by address): the pack's
 * duo-counts op answering `pack`, and object_info for `nodes`, its Ultralytics models `models`.
 */
async function withFakeComfy<T>(
  port: number,
  options: { pack: 'counts' | 'fails'; nodes: string[]; models: string[] },
  run: () => Promise<T>
) {
  const comfy = `http://127.0.0.1:${port}`;
  const previous = process.env.COMFYUI_API_URL;
  process.env.COMFYUI_API_URL = comfy;
  const asked: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = new URL(String(url));
    if (target.pathname === '/castcut/info') {
      return Response.json({
        version: '1.11.0',
        routes: ['analyze', 'stage'],
        analyze: {
          faceAnalysis: true,
          dwpose: true,
          personRead: true,
          duoCounts: true,
          ops: ['face-distance', 'face-boxes', 'face-probe', 'pose', 'person-poses', 'duo-counts'],
        },
      });
    }
    if (target.pathname === '/castcut/analyze') {
      asked.push('pack');
      return options.pack === 'counts'
        ? Response.json({ op: 'duo-counts', counts: reply.counts, openpose_json: reply.openposeJson })
        : Response.json({ error: 'boom' }, { status: 500 });
    }
    if (target.pathname.startsWith('/object_info/')) {
      const node = target.pathname.slice('/object_info/'.length);
      asked.push(`node:${node}`);
      if (!options.nodes.includes(node)) return Response.json({});
      const required: Record<string, unknown> =
        node === 'UltralyticsDetectorProvider'
          ? { model_name: [options.models] }
          : { image: ['IMAGE'] };
      return Response.json({ [node]: { input: { required }, output: [] } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  try {
    return { result: await run(), asked };
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.COMFYUI_API_URL;
    else process.env.COMFYUI_API_URL = previous;
  }
}

const ALL_NODES = [
  'DWPreprocessor',
  'PreviewAny',
  'UltralyticsDetectorProvider',
  'BboxDetectorSEGS',
  'ImpactCount_Elts_in_SEGS',
];

describe('the duo count with the Castcut pack', () => {
  it('the pack counts it: only the model list is looked up, no count-graph node lookups', async () => {
    const { countDuoStillInComfy } = await import('./duo-still-check-server');
    const { result, asked } = await withFakeComfy(
      11,
      { pack: 'counts', nodes: ALL_NODES, models: [DUO_FACE_MODEL, DUO_HAND_MODEL] },
      () => countDuoStillInComfy({ imageUrl: IMAGE })
    );
    assert.equal(result.available, true);
    assert.deepEqual(asked, ['node:UltralyticsDetectorProvider', 'pack']);
  });

  it('the pack’s call fails: the graph’s nodes are looked up after it, and missing ones said as before', async () => {
    const { countDuoStillInComfy } = await import('./duo-still-check-server');
    const { castcutFallbackCounts, resetCastcutFallbackCounts } = await import(
      '../castcut/routes-server'
    );
    resetCastcutFallbackCounts();
    const { result, asked } = await withFakeComfy(
      12,
      {
        pack: 'fails',
        nodes: ALL_NODES.filter(node => node !== 'DWPreprocessor'),
        models: [DUO_FACE_MODEL, DUO_HAND_MODEL],
      },
      () => countDuoStillInComfy({ imageUrl: IMAGE })
    );
    assert.deepEqual(result, {
      available: false,
      reason: 'DWPose not installed in ComfyUI (comfyui_controlnet_aux).',
    });
    assert.ok(asked.indexOf('pack') < asked.indexOf('node:DWPreprocessor'));
    assert.equal(castcutFallbackCounts()['duo-counts'], 1);
  });

  it('its face model missing: said as before, and the pack is not asked', async () => {
    const { countDuoStillInComfy } = await import('./duo-still-check-server');
    const { result, asked } = await withFakeComfy(
      13,
      { pack: 'counts', nodes: ALL_NODES, models: [DUO_HAND_MODEL] },
      () => countDuoStillInComfy({ imageUrl: IMAGE })
    );
    assert.deepEqual(result, {
      available: false,
      reason: `${DUO_FACE_MODEL} missing from ComfyUI's models/ultralytics.`,
    });
    assert.ok(!asked.includes('pack'));
  });
});
