/**
 * A Gallery redo of a Short take (Refine, upscale, moire clean, face detail) is sent to ComfyUI
 * whatever Settings → Engine says (play-tools.ts), and its new Gallery entry records the engine
 * it was sent to — so it's polled there. Refine files its take under tool 'refine', which follows
 * the setting: recorded from the tool, a Diffusers user's refined Short picture was polled on
 * Diffusers and never landed (#436 review). No engine is reached: the adapters are stand-ins.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('a Gallery Refine of a Short take with Diffusers selected', () => {
  it('is sent to ComfyUI, recorded as ComfyUI’s, and polled there', async () => {
    process.env.PROMPT_ENGINE = 'diffusers';
    const posted: string[] = [];
    const polledOn: string[] = [];
    const uploadedFor: Array<string | undefined> = [];
    const standIn = (id: string) => ({
      id,
      postPrompt: async () => {
        posted.push(id);
        return {
          ok: true,
          promptId: `${id}-job-${posted.length}`,
          releaseLiveSocket: () => {},
        };
      },
    });
    const { engineIdForTool } = await import('../engine/play-tools');
    const realEngine = await import('../engine');
    mock.module('../engine', {
      namedExports: {
        ...realEngine,
        getEngineAdapter: (tool?: string | null) =>
          standIn(engineIdForTool(tool, process.env.PROMPT_ENGINE)),
        getEngineAdapterById: (id: string) => {
          polledOn.push(id);
          return standIn(id);
        },
      },
    });
    // Polling waits on timers the browser has; the engine it polls on is the entry's (below).
    const scheduled: string[] = [];
    mock.module('../gallery/comfyui-gallery-poller', {
      namedExports: {
        scheduleComfyGalleryPoll: async (promptId: string) => {
          scheduled.push(promptId);
        },
      },
    });
    // The Gallery entry each redo registers (as the real client records it).
    const registered: Array<{ tool?: string; engineId?: string; promptId: string }> = [];
    const realGallery = await import('../gallery/comfyui-gallery-client');
    mock.module('../gallery/comfyui-gallery-client', {
      namedExports: {
        ...realGallery,
        registerComfyGalleryJob: (input: Parameters<typeof realGallery.registerComfyGalleryJob>[0]) => {
          const entry = realGallery.registerComfyGalleryJob(input);
          registered.push(entry as never);
          return entry;
        },
      },
    });
    mock.module('../queue/input-image', {
      namedExports: {
        resolveQueueInputImageFilename: async (options: { tool?: string }) => {
          uploadedFor.push(options.tool);
          return 'refine-source.png';
        },
        resolveQueueInputImage: async () => ({ filename: 'refine-source.png' }),
      },
    });

    const { requeueRefineFromGalleryEntry } = await import('./requeue');

    const result = await requeueRefineFromGalleryEntry({
      id: 'short-take-1',
      promptId: 'short-job-1',
      tool: 'day',
      model: 'qwen-image-2512',
      prompt: 'A kitchen.',
      comfyUrl: 'http://127.0.0.1:1',
      status: 'completed',
      images: [{ filename: 'short.png', subfolder: '', type: 'output' }],
      createdAt: 1,
    } as never);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(posted, ['comfyui']);
    assert.deepEqual(uploadedFor, ['day'], 'the picture goes where the job does');
    const entry = registered.find(item => item.promptId === result.promptId);
    assert.equal(entry?.tool, 'refine');
    assert.equal(entry?.engineId, 'comfyui', 'polled on ComfyUI, not Diffusers');
    assert.deepEqual(scheduled, [result.promptId]);
    // The poll's engine: the entry's recorded one (pollComfyGalleryJob).
    const { getEngineAdapterById } = await import('../engine');
    assert.equal(getEngineAdapterById(entry!.engineId!).id, 'comfyui');
    assert.deepEqual(polledOn.slice(-1), ['comfyui']);
  });
});
