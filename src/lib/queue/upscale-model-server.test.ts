/**
 * The upscaler a take's queue names (settings-parity C7). The page picks it from ComfyUI's
 * cached model list (params-settings.ts, availableUpscaleModels); a server run had no list, so it
 * named the mapped file whether ComfyUI had it or not. It now picks from its own ComfyUI's list
 * (object_info, the run's inventory), as the page does.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { ComfyUiModelLists } from '../comfyui/object-info';
import { resolveUpscaleModelFilename, SUGGESTED_MODEL_UPSCALE_MAP } from '../model/upscale-map';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const MODEL = 'qwen-image-edit-2511';

async function serverSettings() {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
    '../settings/cache'
  );
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('./params-settings');
  const shared = { ...DEFAULT_SHARED_SETTINGS, model: MODEL };
  normalizeSharedSettingsInPlace(shared);
  return {
    shared,
    comfyUi: loadComfyUiSettings(),
    workflowFiles: [],
    queueParams: loadQueueParamsSettings(),
    samplerMemory: {},
  };
}

const inventory = (upscaleModels: string[]): ComfyUiModelLists => ({
  checkpoints: [],
  unets: [],
  vaes: [],
  upscaleModels,
  clips: [],
  dualClipTypes: [],
  clipLoaderTypes: [],
  loras: [],
  controlNets: [],
});

/** The page's pick for this list (params-settings.ts on the page: the cached list). */
const pagePick = (list: string[] | null) =>
  resolveUpscaleModelFilename(MODEL, { availableUpscaleModels: list }) ||
  SUGGESTED_MODEL_UPSCALE_MAP.default;

describe('the upscaler a server run’s take names (settings-parity C7)', () => {
  it('the measurement: with the mapped file not installed, the page picks another than a list-less queue', () => {
    const installed = ['RealESRGAN_x4plus.pth'];
    assert.notEqual(pagePick(installed), pagePick(null));
    // With every mapped file installed, the list changes nothing.
    const everything = [
      ...new Set(Object.values(SUGGESTED_MODEL_UPSCALE_MAP).filter(Boolean) as string[]),
    ];
    assert.equal(pagePick(everything), pagePick(null));
  });

  for (const [name, list] of [
    ['only another upscaler installed', ['RealESRGAN_x4plus.pth']],
    ['the mapped one installed', ['4x-UltraSharp.pth', 'RealESRGAN_x4plus.pth']],
  ] as const) {
    it(`${name}: the server names the page’s pick, from its own ComfyUI’s list`, async () => {
      const { buildServerQueueRequest } = await import('./queue-request-server');
      const request = await buildServerQueueRequest(
        'a woman reading by a window',
        {},
        { model: MODEL as never, tool: 'image-prompt' },
        { settings: await serverSettings(), inventory: inventory([...list]) }
      );
      assert.equal(request.params?.upscaleModelFilename, pagePick([...list]));
    });
  }

  it('no inventory known: the mapped name, as before', async () => {
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const request = await buildServerQueueRequest(
      'a woman reading by a window',
      {},
      { model: MODEL as never, tool: 'image-prompt' },
      { settings: await serverSettings(), inventory: null }
    );
    assert.equal(request.params?.upscaleModelFilename, pagePick(null));
  });
});
