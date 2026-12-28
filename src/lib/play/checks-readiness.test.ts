import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { buildPlayChecksReadiness, summarizePlayChecks } from './checks-readiness';
import { resolveComfyNode } from '../comfyui/comfy-utility-graph-server';

const allFace = { models: true, distance: true, previewAny: true };
const goodFfmpeg = { available: true, drawtext: true, font: true };

describe('Play checks readiness', () => {
  it('reports everything ready on a full setup', () => {
    const r = buildPlayChecksReadiness({
      comfyReachable: true,
      poseNode: 'DWPreprocessor',
      faceNodes: allFace,
      ffmpeg: goodFfmpeg,
    });
    assert.equal(r.pose.ready && r.face.ready && r.cutTitles.ready, true);
    assert.equal(summarizePlayChecks(r), 'Pose and face checks ready.');
  });

  it('no vision model: the adult check’s line says that ordinary pictures wait too', () => {
    const { adultGate } = buildPlayChecksReadiness({
      comfyReachable: true,
      poseNode: null,
      faceNodes: allFace,
      ffmpeg: goodFfmpeg,
      vision: { model: null, reachable: true } as never,
    });
    assert.equal(adultGate?.ready, false);
    assert.match(adultGate!.detail, /ordinary pictures wait before they leave the app/);
  });

  it('names the pack to install for each missing check', () => {
    const r = buildPlayChecksReadiness({
      comfyReachable: true,
      poseNode: null,
      faceNodes: { models: false, distance: true, previewAny: true },
      ffmpeg: { available: true, drawtext: false, font: false },
    });
    assert.equal(r.pose.install?.name, 'comfyui_controlnet_aux');
    assert.equal(r.face.install?.name, 'ComfyUI_FaceAnalysis');
    assert.match(r.face.detail, /missing FaceAnalysisModels/);
    assert.match(r.cutTitles.detail, /lacks drawtext/);
    assert.match(
      summarizePlayChecks(r)!,
      /off: pose \(comfyui_controlnet_aux\), face \(ComfyUI_FaceAnalysis\)/
    );
  });

  it('says ComfyUI is unreachable instead of blaming node packs', () => {
    const r = buildPlayChecksReadiness({
      comfyReachable: false,
      poseNode: null,
      faceNodes: { models: false, distance: false, previewAny: false },
      ffmpeg: goodFfmpeg,
    });
    assert.equal(r.pose.install, undefined);
    assert.equal(summarizePlayChecks(r), 'Pose / face checks: ComfyUI unreachable.');
    assert.equal(summarizePlayChecks(null), null);
  });

  it('flags an old ComfyUI without PreviewAny', () => {
    const r = buildPlayChecksReadiness({
      comfyReachable: true,
      poseNode: 'DWPreprocessor',
      faceNodes: { models: true, distance: true, previewAny: false },
      ffmpeg: goodFfmpeg,
    });
    assert.equal(r.face.ready, false);
    assert.match(r.face.detail, /PreviewAny/);
  });
});

describe('resolveComfyNode fresh probe', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('re-probes past a cached "not installed" when asked for a fresh check', async () => {
    let installed = false;
    globalThis.fetch = (async () =>
      installed
        ? new Response(JSON.stringify({ TestNodeX: { input: { required: {} } } }))
        : new Response('{}')) as typeof fetch;
    const base = 'http://comfy.test';
    assert.equal(await resolveComfyNode(base, ['TestNodeX']), null);
    installed = true;
    // Cached miss without fresh…
    assert.equal(await resolveComfyNode(base, ['TestNodeX']), null);
    // …found with fresh, and the cache is updated for later checks.
    assert.equal((await resolveComfyNode(base, ['TestNodeX'], { fresh: true }))?.node, 'TestNodeX');
    assert.equal((await resolveComfyNode(base, ['TestNodeX']))?.node, 'TestNodeX');
  });
});

describe('talking-clip face pass check', () => {
  const base = {
    comfyReachable: true,
    poseNode: 'DWPreprocessor',
    faceNodes: { models: true, distance: true, previewAny: true },
    ffmpeg: { available: true, drawtext: true, font: true },
  };
  it('ready with ReActor and a CodeFormer model', () => {
    const r = buildPlayChecksReadiness({ ...base, faceRestore: { node: true, models: ['codeformer-v0.1.0.pth'] } });
    assert.equal(r.talkFace?.ready, true);
  });
  it('suggests installing ReActor when the node is missing', () => {
    const r = buildPlayChecksReadiness({ ...base, faceRestore: { node: false, models: [] } });
    assert.equal(r.talkFace?.ready, false);
    assert.equal(r.talkFace?.install?.name, 'ComfyUI-ReActor');
  });
  it('points at the model download when ReActor has none', () => {
    const r = buildPlayChecksReadiness({ ...base, faceRestore: { node: true, models: ['GPEN-BFR-512.onnx'] } });
    assert.match(r.talkFace!.detail, /CodeFormer face restore/);
    assert.equal(r.talkFace?.install, undefined);
  });
  it('is absent when not probed', () => {
    assert.equal(buildPlayChecksReadiness(base).talkFace, undefined);
  });
});

describe('film score readiness', () => {
  const base = {
    comfyReachable: true,
    poseNode: null,
    faceNodes: { models: true, distance: true, previewAny: true },
    ffmpeg: { available: true, drawtext: true, font: true },
  };
  it('ready with the nodes and model, else says what to get', () => {
    assert.equal(buildPlayChecksReadiness({ ...base, filmScore: { nodes: true, model: true } }).filmScore?.ready, true);
    assert.match(
      buildPlayChecksReadiness({ ...base, filmScore: { nodes: true, model: false } }).filmScore!.detail,
      /ACE-Step 1\.5 \(film scores\)/
    );
    assert.match(
      buildPlayChecksReadiness({ ...base, filmScore: { nodes: false, model: null } }).filmScore!.detail,
      /update it/
    );
    assert.equal(buildPlayChecksReadiness(base).filmScore, undefined);
  });
});

/** The picture check's row says ready only once the model is there and passes its integrity check. */
describe('Play checks: the picture check row', () => {
  const base = {
    comfyReachable: true,
    poseNode: 'DWPreprocessor',
    faceNodes: allFace,
    ffmpeg: goodFfmpeg,
  };
  const row = (
    model: NonNullable<NonNullable<Parameters<typeof buildPlayChecksReadiness>[0]['pictureCheck']>['model']>,
    extra: { loaded?: boolean; lastError?: string } = {}
  ) =>
    buildPlayChecksReadiness({
      ...base,
      pictureCheck: {
        enabled: true,
        loaded: extra.loaded ?? false,
        backend: extra.loaded ? 'onnxruntime-node' : null,
        ...(extra.lastError ? { lastError: extra.lastError } : {}),
        model,
      },
    }).pictureCheck!;

  it('a model not downloaded yet is not ready (it said ready before)', () => {
    const r = row({ state: 'missing', files: ['onnx/model_quantized.onnx'] });
    assert.equal(r.ready, false);
    assert.match(r.detail, /model not downloaded/);
    assert.match(r.detail, /every take goes to the adult check/);
  });

  it('a failed fetch is not ready and says why', () => {
    const r = row({ state: 'missing', lastError: 'model download failed (HTTP 503)' });
    assert.equal(r.ready, false);
    assert.match(r.detail, /HTTP 503/);
  });

  it('downloading is not ready', () => {
    assert.equal(row({ state: 'fetching' }).ready, false);
    assert.match(row({ state: 'fetching' }).detail, /downloading/);
  });

  it('a model that fails the integrity check is not ready and names the file', () => {
    const r = row({ state: 'mismatch', files: ['preprocessor_config.json'] });
    assert.equal(r.ready, false);
    assert.match(r.detail, /model integrity check failed \(preprocessor_config\.json\)/);
  });

  it('a model whose state could not be read is not ready', () => {
    assert.equal(
      buildPlayChecksReadiness({
        ...base,
        pictureCheck: { enabled: true, loaded: false, backend: null },
      }).pictureCheck!.ready,
      false
    );
  });

  it('downloaded or bundled and checked: ready; loaded: ready with its runtime', () => {
    assert.equal(row({ state: 'downloaded' }).ready, true);
    assert.match(row({ state: 'bundled' }).detail, /ships with the app/);
    const loaded = row({ state: 'downloaded' }, { loaded: true });
    assert.equal(loaded.ready, true);
    assert.match(loaded.detail, /onnxruntime-node/);
    assert.equal(row({ state: 'downloaded' }, { lastError: 'bad onnx' }).ready, false);
  });

  it('on WebAssembly: says the runtime in use and why', () => {
    const r = buildPlayChecksReadiness({
      ...base,
      pictureCheck: {
        enabled: true,
        loaded: true,
        backend: 'onnxruntime-web',
        backendWhy: 'onnxruntime-node could not start: no glibc',
        model: { state: 'bundled' },
      },
    }).pictureCheck!;
    assert.equal(r.ready, true);
    assert.match(r.detail, /onnxruntime-web — onnxruntime-node could not start: no glibc/);
  });

  it('switched off is not ready and says only the words decide', () => {
    const r = buildPlayChecksReadiness({
      ...base,
      pictureCheck: { enabled: false, loaded: false, backend: null, model: { state: 'off' } },
    }).pictureCheck!;
    assert.equal(r.ready, false);
    assert.match(r.detail, /CASTCUT_NUDITY_CLASSIFIER=off/);
  });
});
