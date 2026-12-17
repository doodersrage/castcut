/**
 * The Upscale tile size setting reaches the graph (#496): it was read from this browser's settings
 * inside graph enrichment, which runs on the server — always the default 512. The job's runtime
 * now carries the setting (only when it isn't the default), and enrichment reads it there.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const MODEL = 'qwen-image-edit-2511';

async function settingsWith(neuralUpscaleTileSize?: number) {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
    '../settings/cache'
  );
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('./params-settings');
  const shared = {
    ...DEFAULT_SHARED_SETTINGS,
    model: MODEL,
    ...(neuralUpscaleTileSize !== undefined ? { neuralUpscaleTileSize } : {}),
  };
  normalizeSharedSettingsInPlace(shared);
  return {
    shared,
    comfyUi: loadComfyUiSettings(),
    workflowFiles: [],
    queueParams: loadQueueParamsSettings(),
    samplerMemory: {},
  };
}

describe('Upscale tile size reaches the job (#496)', () => {
  it('the job’s runtime carries a set tile size; the default is not sent', async () => {
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const request = async (size?: number) =>
      buildServerQueueRequest(
        'a woman reading by a window',
        {},
        { model: MODEL as never, tool: 'image-prompt' },
        { settings: await settingsWith(size), inventory: null }
      );
    assert.equal((await request(256)).comfy?.neuralUpscaleTileSize, 256);
    assert.equal((await request(0)).comfy?.neuralUpscaleTileSize, 0);
    assert.equal('neuralUpscaleTileSize' in ((await request(512)).comfy ?? {}), false);
    assert.equal('neuralUpscaleTileSize' in ((await request()).comfy ?? {}), false);
  });

  it('the server keeps a sane value from the request and drops the rest', async () => {
    const { stripEmptyComfyUiRuntime } = await import('../comfyui/config');
    const keep = (value: unknown) =>
      stripEmptyComfyUiRuntime({ neuralUpscaleTileSize: value } as never)?.neuralUpscaleTileSize;
    assert.equal(keep(256), 256);
    assert.equal(keep(0), 0);
    assert.equal(keep(-1), undefined);
    assert.equal(keep(1.5), undefined);
    assert.equal(keep('256'), undefined);
    assert.equal(keep(100000), undefined);
  });

  it('graph enrichment reads it from the job’s runtime', async () => {
    const { resolveWorkflowGraphEnrichOptions } = await import('../comfyui/config');
    assert.equal(
      resolveWorkflowGraphEnrichOptions({ neuralUpscaleTileSize: 256 }).neuralUpscaleTileSize,
      256
    );
    assert.equal(
      'neuralUpscaleTileSize' in resolveWorkflowGraphEnrichOptions({}),
      false
    );
  });
});
