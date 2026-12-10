import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

// The queue step's ComfyUI client, stubbed: ComfyUI refuses the job.
const releaseLiveSocket = mock.fn();
mock.module('../comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async () => ({ ok: false, error: 'ComfyUI is not reachable', releaseLiveSocket }),
  },
});
mock.module('../comfyui/runtime-for-model', {
  namedExports: { resolveRuntimeForQueue: () => ({}) },
});
mock.module('../queue/params-settings', { namedExports: { resolveQueueParams: () => ({}) } });
mock.module('../queue/vram-queue-guard', {
  namedExports: { guardQueueQualityForVram: async () => ({ runtime: null, profile: 'draft' }) },
});
mock.module('../queue/held-max-queue', {
  namedExports: { maybeHoldMaxGenerateJobs: async () => ({ held: false }) },
});
const registerComfyGalleryJob = mock.fn();
mock.module('../gallery/comfyui-gallery-client', { namedExports: { registerComfyGalleryJob } });
mock.module('../gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

// #134: the recipe buttons reach the queue step from the page; a queue ComfyUI refused stops the
// recipe with its reason, so the page never shows it as queued.
describe('a recipe whose queue step fails (#134)', async () => {
  const { runPromptRecipeSteps } = await import('./recipes');

  it('stops with the reason, and nothing is filed in the Gallery', async () => {
    await assert.rejects(
      runPromptRecipeSteps('a kitchen at dawn', ['queue'], 'sdxl'),
      /Queue failed: ComfyUI is not reachable/
    );
    assert.equal(releaseLiveSocket.mock.callCount(), 1);
    assert.equal(registerComfyGalleryJob.mock.callCount(), 0);
  });
});
