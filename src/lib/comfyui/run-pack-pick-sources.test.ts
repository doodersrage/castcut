/**
 * Settings-parity audit B6: on a server run the system pack pick reads the edit source and the
 * Video init image from the run's settings, not this process's (empty) browser stores.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { ComfyWorkflowFile } from './workflow-files';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const file = (id: string, graph: Record<string, unknown>): ComfyWorkflowFile =>
  ({
    id,
    name: `wan 2.1 ${id} pack`,
    filename: `wan_video_${id}_workflow.json`,
    workflowJson: JSON.stringify(graph),
    createdAt: 1,
  }) as unknown as ComfyWorkflowFile;

const CKPT = 'wan2.1_t2v_1.3B_fp8_scaled.safetensors';
const base = {
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: CKPT } },
  '2': { class_type: 'EmptyHunyuanLatentVideo', inputs: { width: 832, height: 480, length: 81 } },
};
const t2v = file('t2v', base);
const i2v = file('i2v', {
  ...base,
  '3': { class_type: 'WanImageToVideo', inputs: { start_image: ['4', 0] } },
});
const inventory = {
  checkpoints: [CKPT],
  unets: [],
  vaes: [],
  upscaleModels: [],
  clips: [],
  dualClipTypes: [],
  clipLoaderTypes: [],
  loras: [],
  controlNets: [],
};

describe('a run’s pack pick reads the run’s settings (B6)', () => {
  it('the Video init image set at Start: the I2V pack, as on the page', async () => {
    const { resolveRuntimeForModel } = await import('./runtime-for-model');
    const { loadComfyUiSettings } = await import('./settings');
    const { DEFAULT_SHARED_SETTINGS } = await import('../settings/cache');
    const pick = (videoInitImage?: boolean) =>
      resolveRuntimeForModel('wan-video', 'video', {
        settings: {
          shared: { ...DEFAULT_SHARED_SETTINGS, useSystemWorkflows: true, modelWorkflowMap: {} },
          workflowFiles: [t2v, i2v],
          comfyUi: loadComfyUiSettings(),
          ...(videoInitImage ? { videoInitImage } : {}),
        },
        inventory: inventory as never,
      });
    assert.match(pick(true).workflowJson ?? '', /WanImageToVideo/);
    const { resolvePickPackOptions } = await import('../workflow/system-workflow-runtime');
    assert.equal(resolvePickPackOptions('wan-video', { tool: 'video', videoInitImage: true }).preferI2v, true);
    assert.equal(resolvePickPackOptions('wan-video', { tool: 'video', videoInitImage: false }).preferI2v, false);
  });

  it('an edit source in the run’s shared settings prefers an edit pack; none: not', async () => {
    const { resolvePickPackOptions, sharedHasEditSource } = await import(
      '../workflow/system-workflow-runtime'
    );
    const run = (shared: { ipAdapterImageUrl?: string; ipAdapterImageFilename?: string }) =>
      resolvePickPackOptions('qwen-image-edit-2511', {
        tool: 'day',
        editSourceImage: sharedHasEditSource(shared),
      }).preferEdit;
    assert.equal(run({ ipAdapterImageUrl: '/ref.png' }), true);
    assert.equal(run({ ipAdapterImageFilename: 'ref.png' }), true);
    assert.equal(run({}), false);
  });

  it('runtime-for-model hands the run’s edit source to the pick', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(new URL('./runtime-for-model.ts', import.meta.url), 'utf8');
    assert.match(source, /editSourceImage: sharedHasEditSource\(shared\)/);
    assert.match(source, /videoInitImage: options\.settings\.videoInitImage === true/);
  });

  it('the run bundle keeps the init image flag, and only a true one', async () => {
    const { normalizeRunQueueSettings } = await import('../day/run-bundle');
    const queue = (videoInitImage: unknown) =>
      normalizeRunQueueSettings({ shared: {}, comfyUi: {}, workflowFiles: [], videoInitImage });
    assert.equal(queue(true)?.videoInitImage, true);
    assert.equal(queue('yes')?.videoInitImage, undefined);
    assert.equal(queue(undefined)?.videoInitImage, undefined);
  });
});
