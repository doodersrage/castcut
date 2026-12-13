/**
 * "Pick the best engine per pose" off reaches the queue the same way on the page and in a server
 * run (#321). The page used to read it only from a browser flag (the Day tool's copy, registered
 * by Play's features); a server run has no such flag, so a Qwen-Image 2.1 still the converter
 * hands to Rapid (a sex-pose duo) went out on Rapid's edit graph with the setting off — and with
 * 2.1's four pictures, failed on the encoder's image4. Each take now carries its own answer
 * (SendComfyUiOptions.keepPickedEngine), read the same by both paths.
 *
 * Needs --experimental-test-module-mocks (the unit runner, scripts/run-unit-tests.mjs, passes
 * it); plain `npx tsx --test` stops with "mock.module is not a function".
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

  it('page and server ask the queue runtime the same of a take (one helper)', async () => {
    const { queueRuntimeOptionsFor } = await import('./queue-runtime-options');
    assert.deepEqual(queueRuntimeOptionsFor({ keepPickedEngine: true }), { keepPickedEngine: true });
    assert.deepEqual(queueRuntimeOptionsFor({ keepPickedEngine: false }), {
      keepPickedEngine: false,
    });
    // A caller that says nothing (a single-person edit): the browser flag decides, as before.
    assert.deepEqual(queueRuntimeOptionsFor(undefined), {});
  });

  it('a still handed to Rapid by the per-pose setting says so on the take', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
    const handedOff = convertQwenEditWorkflowToImage21(duoStill()).workflow;
    assert.equal(
      qwenImage21HandOffNote(handedOff, {}),
      'Rendered on Rapid AIO, not Qwen-Image 2.1: “Pick the best engine per pose” hands this pose to Rapid.'
    );
    const kept = convertQwenEditWorkflowToImage21(duoStill(), { keepEngine: true }).workflow;
    assert.equal(qwenImage21HandOffNote(kept, { qwenImage21KeepEngine: true }), null);
  });

  it('Fibo without 2.1 Turbo: a nude still stays on Rapid, and the note doesn’t blame the setting', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    // A nude solo standing (no hand-off pose); the setting off (keep the picked engine).
    const nudeSolo = {
      ...duoStill(),
      '4': {
        class_type: 'TextEncodeQwenImageEditPlus',
        inputs: { prompt: 'She stands by the window, nude.', image1: ['900', 0] },
      },
    };
    const note = qwenImage21HandOffNote(nudeSolo, { fibo2: true, qwenImage21KeepEngine: true });
    assert.equal(
      note,
      'Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: a nude still renders on Qwen-Image 2.1 Turbo, which isn’t installed here.'
    );
    assert.doesNotMatch(note ?? '', /Pick the best engine/);
    // Even a hand-off pose: with the setting off it isn't the cause.
    assert.doesNotMatch(
      qwenImage21HandOffNote(duoStill(), { fibo2: true, qwenImage21KeepEngine: true }) ?? '',
      /Pick the best engine/
    );
  });

  it('no main sampler: stayed on Rapid, said plainly — on Fibo too, never "Turbo isn’t installed"', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { '8': _sampler, ...noSampler } = duoStill();
    assert.equal(
      qwenImage21HandOffNote(noSampler, { qwenImage21KeepEngine: true }),
      'Rendered on Rapid AIO, not Qwen-Image 2.1: the graph has no main sampler to convert.'
    );
    assert.equal(
      qwenImage21HandOffNote(noSampler, { fibo2: true, qwenImage21KeepEngine: true }),
      'Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: the graph has no main sampler to convert.'
    );
  });
});
