/**
 * "Pick the best engine per pose" off reaches the queue the same way on the page and in a server
 * run (#321). The page used to read it only from a browser flag (the Day tool's copy, registered
 * by Play's features); a server run has no such flag, so a Qwen-Image 2.1 still the converter
 * hands to Rapid (a sex-pose duo) went out on Rapid's edit graph with the setting off — and with
 * 2.1's four pictures, failed on the encoder's image4. Each take now carries its own answer
 * (SendComfyUiOptions.keepPickedEngine), read the same by both paths.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const MODEL = 'qwen-image-2.1-edit-turbo-8';

/** A sex-pose duo still as the 2.1 queue builds it before converting (Rapid's edit graph). */
const duoStill = () => ({
  '4': {
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: {
      prompt: 'Side view. The man lies on top of her, his penis inside her.',
      image1: ['900', 0],
      image2: ['904', 0],
    },
  },
  '8': { class_type: 'KSampler', inputs: { positive: ['4', 0], latent_image: ['906', 0] } },
  '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0] } },
  '10': { class_type: 'SaveImage', inputs: { images: ['9', 0] } },
  '900': { class_type: 'LoadImage', inputs: { image: 'day-nude-face-1.png' } },
  '904': { class_type: 'LoadImage', inputs: { image: 'day-pose-guide-missionary-d8c99b-x2-17.png' } },
  '906': { class_type: 'EmptySD3LatentImage', inputs: { width: 960, height: 1280 } },
});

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

/** The engine a queue's runtime sends this still on: the converted graph's encoder. */
async function encoderFor(runtime: { qwenRenderer?: string; qwenImage21KeepEngine?: boolean }) {
  const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
  assert.equal(runtime.qwenRenderer, 'qwen-image-2.1');
  const { workflow } = convertQwenEditWorkflowToImage21(duoStill(), {
    keepEngine: runtime.qwenImage21KeepEngine === true,
  });
  return Object.values(workflow as Record<string, { class_type: string }>)
    .map(node => node.class_type)
    .filter(type => /^TextEncode/.test(type));
}

describe('"Pick the best engine per pose" off: page and server queue the same engine', () => {
  it('a server run keeps a sex-pose duo on Qwen-Image 2.1 (no browser flag to read)', async () => {
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const request = await buildServerQueueRequest(
      'Side view. The man lies on top of her.',
      { keepPickedEngine: true },
      { model: MODEL, tool: 'image-prompt' },
      { settings: await serverSettings(), inventory: null }
    );
    assert.equal(request.comfy?.qwenImage21KeepEngine, true);
    assert.deepEqual(await encoderFor(request.comfy ?? {}), ['TextEncodeQwenImage21']);
  });

  it('the page and the server build the same runtime for the same take', async () => {
    const { registerAppFlag } = await import('../app/flags');
    const { resolveRuntimeForQueue } = await import('../comfyui/runtime-for-model');
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const settings = await serverSettings();
    for (const keepPickedEngine of [true, false]) {
      // The page's browser flag says the opposite (the Day tool's copy): the take's own wins.
      registerAppFlag('render.keepPickedEngine', () => !keepPickedEngine);
      const page = resolveRuntimeForQueue(MODEL as never, 'image-prompt', {
        keepPickedEngine,
        settings,
        inventory: null,
      });
      const server = (
        await buildServerQueueRequest(
          'Side view. The man lies on top of her.',
          { keepPickedEngine },
          { model: MODEL, tool: 'image-prompt' },
          { settings, inventory: null }
        )
      ).comfy!;
      assert.equal(page.qwenImage21KeepEngine === true, keepPickedEngine);
      assert.equal(server.qwenImage21KeepEngine === true, keepPickedEngine);
      assert.deepEqual(await encoderFor(server), await encoderFor(page));
    }
    registerAppFlag('render.keepPickedEngine', () => false);
  });

  it('a still handed to Rapid says so on the take', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
    const handedOff = convertQwenEditWorkflowToImage21(duoStill()).workflow;
    assert.match(qwenImage21HandOffNote(handedOff) ?? '', /^Rendered on Rapid AIO, not the picked engine/);
    const kept = convertQwenEditWorkflowToImage21(duoStill(), { keepEngine: true }).workflow;
    assert.equal(qwenImage21HandOffNote(kept), null);
  });
});
