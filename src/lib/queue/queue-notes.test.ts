/**
 * What the queue changed in a job's graph (ComfyQueueResult.queueNotes, #317) reaches the take
 * and its Gallery entry, on the page and from a server run alike.
 *
 * Needs --experimental-test-module-mocks (the unit runner, scripts/run-unit-tests.mjs, passes
 * it); plain `npx tsx --test` stops with "mock.module is not a function".
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// The Gallery and settings stores read this browser's storage.
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout,
  },
});

const NOTE =
  'Image 4 still guided the picture, but the prompt can’t refer to it: the edit model here reads 3 pictures.';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('queue notes (#317)', () => {
  it('a batch answer’s jobs each keep their own notes for their Gallery entries', async () => {
    globalThis.fetch = (async () =>
      Response.json({
        ok: true,
        queued: 2,
        results: [
          { ok: true, promptId: 'batch-a', queueNotes: [NOTE] },
          { ok: true, promptId: 'batch-b' },
        ],
      })) as typeof fetch;
    const { postComfyUiPrompt } = await import('../comfyui/queue-request');
    const { takeQueueNotes } = await import('./queue-notes');
    const result = await postComfyUiPrompt({ prompt: 'x', clientId: 'c1' });
    result.releaseLiveSocket();
    assert.deepEqual(takeQueueNotes('batch-a'), [NOTE]);
    assert.equal(takeQueueNotes('batch-b'), undefined);
  });

  it('the page queue hands the notes to the take (onQueueNotes) and shows them', async () => {
    const { postQueueSinglePrompt } = await import(
      '@/hooks/prompt-result/queue-single-post-prompt'
    );
    const told: string[][] = [];
    const statuses: string[] = [];
    await postQueueSinglePrompt({
      engineAdapter: {
        id: 'comfyui',
        postPrompt: async () => ({
          ok: true,
          promptId: 'page-1',
          clientId: 'c1',
          queueNotes: [NOTE],
          releaseLiveSocket: () => undefined,
        }),
      } as never,
      preparedPrompt: 'a still',
      negativePrompt: undefined,
      queueModel: 'qwen-image-edit-2511' as never,
      configModel: 'qwen-image-edit-2511' as never,
      effectiveTool: 'image-prompt',
      queueParams: {},
      runtime: undefined,
      effectiveQualityProfile: 'final' as never,
      inputImageFilename: undefined,
      inputImageFilenames: [],
      clipMode: undefined,
      parentVideoUrl: undefined,
      previewComfyUrlHint: undefined,
      resolvedHistoryId: undefined,
      options: { onQueueNotes: notes => told.push(notes) },
      vramGuard: { downgraded: false },
      tracker: {
        setComfyUiStatus: status => statuses.push(String(status)),
        setComfyUiJob: () => undefined,
        trackComfyUiJob: () => undefined,
      },
      identityRelocateAttemptRef: { current: false },
    });
    assert.deepEqual(told, [[NOTE]]);
    assert.ok(statuses.some(status => status.includes(NOTE)));
  });

  it('page and server: the same capped take gives the same note on its Gallery entry', async t => {
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
    const { rememberQueueNotes } = await import('./queue-notes');
    const { cancelComfyGalleryJobPoll, registerComfyGalleryJob } = await import(
      '../gallery/comfyui-gallery-client'
    );
    const { applyServerRunTakes } = await import('../day/run-patches-client');
    const { loadComfyGallery } = await import('../gallery/comfyui-gallery');
    // The page: its queue answer left the notes (postComfyUiPrompt → rememberQueueNotes), and
    // the take's tracker registers its Gallery entry.
    rememberQueueNotes('page-take', [NOTE]);
    registerComfyGalleryJob({
      promptId: 'page-take',
      prompt: '',
      tool: 'day',
      comfyUrl: 'http://127.0.0.1:8188',
    } as never);
    // A server run: the take patch the run emits, filed by the page (run-patches-client.ts).
    // Filing it starts its status poll, which nothing answers here: left going, it kept this file
    // open for 15 minutes.
    t.after(() => cancelComfyGalleryJobPoll('server-take'));
    await applyServerRunTakes(
      [
        {
          promptId: 'server-take',
          sceneId: 'scene-1',
          status: 'error',
          comfyUrl: 'http://127.0.0.1:8188',
          queueNotes: [NOTE],
        },
      ],
      undefined,
      {}
    );
    const entryOf = (promptId: string) =>
      loadComfyGallery().find(entry => entry.promptId === promptId);
    assert.deepEqual(entryOf('page-take')?.queueNotes, [NOTE]);
    assert.deepEqual(entryOf('server-take')?.queueNotes, entryOf('page-take')?.queueNotes);
  });
});
