/**
 * Everything that lines up Best jobs until ComfyUI is idle, with the waiting list nearly or quite
 * full (#959): a job that wasn't added is never called held, and one notice gives the total, with
 * Activity notifications off too. The real waiting list; ComfyUI is busy and isn't sent a job unless a
 * test says it is idle.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import * as realReact from 'react';
import * as realGenerate from '../batch/scheduled-batch-generate';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery';

let sent = 0;
let comfyTakesJobs = false;
mock.module('../comfyui/queue-request', {
  namedExports: {
    postComfyUiPrompt: async () => {
      sent += 1;
      return comfyTakesJobs
        ? { ok: true, status: 200, raw: {}, promptId: `sent-${sent}`, releaseLiveSocket() {} }
        : { ok: false, status: 500, raw: {}, releaseLiveSocket() {} };
    },
  },
});
// A sent job isn't followed: no ComfyUI answers.
mock.module('../gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});
mock.module('../comfyui/runtime-for-model', {
  namedExports: { resolveRuntimeForQueue: () => ({}), resolveRuntimeForModel: () => ({}) },
});
mock.module('../queue/params-settings', { namedExports: { resolveQueueParams: () => ({}) } });
mock.module('../queue/vram-queue-guard', {
  namedExports: {
    guardQueueQualityForVram: async () => ({ runtime: {}, profile: 'max' }),
    fetchComfyVramSnapshot: async () => null,
    maybeDowngradeMaxForVram: () => ({ downgraded: false }),
  },
});
mock.module('../queue/prompt-prep', {
  namedExports: {
    prepareQueuePrompts: async (input: { positive: string }) => ({ positive: input.positive, negative: '' }),
  },
});
mock.module('../queue/negative', { namedExports: { resolveQueueNegativePrompt: async () => 'blurry' } });
mock.module('../batch/scheduled-batch-generate', {
  namedExports: { ...realGenerate, generateScheduledBatchPrompts: async () => ['a', 'b', 'c', 'd'] },
});
type Webhook = { queued?: number; message?: string };
const webhooks: Webhook[] = [];
mock.module('../settings/webhook-settings', {
  namedExports: { dispatchWebhook: async (payload: Webhook) => webhooks.push(payload) > 0 },
});
// The batch runner is an effect with a timer: run once, no page.
mock.module('react', {
  namedExports: {
    ...realReact,
    useEffect: (run: () => void) => void run(),
    useRef: (current: unknown) => ({ current }),
  },
});

const PROMPT = 'A kitchen at dawn.';
const entry = {
  id: 'take-1',
  promptId: 'job-1',
  prompt: PROMPT,
  tool: 'image-prompt',
  model: 'qwen-image-2512',
  comfyUrl: 'http://comfy.test:8188',
  status: 'completed',
  images: [{ filename: 'a.png', subfolder: '', type: 'output' }],
} as unknown as ComfyGalleryEntry;

describe('waiting-for-idle jobs when the list is full (#959)', () => {
  const realFetch = globalThis.fetch;
  const realWindow = globalThis.window;
  let ticks: Array<() => void> = [];
  let held: typeof import('./held-max-queue');
  let tray: typeof import('../app/system-tray-messages');
  let storage: typeof import('../storage/browser-storage');

  before(async () => {
    held = await import('./held-max-queue');
    tray = await import('../app/system-tray-messages');
    storage = await import('../storage/browser-storage');
  });
  beforeEach(async () => {
    const kept = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
      clear: () => kept.clear(),
      key: () => null,
      length: 0,
    };
    ticks = [];
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage,
        sessionStorage: localStorage,
        location: { pathname: '/gallery', search: '', href: 'http://localhost/gallery' },
        dispatchEvent: () => true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
        clearTimeout,
        setInterval: (run: () => void) => ticks.push(run),
        clearInterval: () => undefined,
      },
    });
    storage.resetBrowserStorageCache();
    globalThis.fetch = (async (input: string | URL | Request) =>
      String(input).includes('/api/health')
        ? Response.json({ comfyui: { queuePending: 0, queueRunning: 1 } })
        : Response.json({})) as typeof fetch;
    const { loadSettingsCache, saveSharedSettings } = await import('../settings/cache');
    saveSharedSettings({ ...loadSettingsCache().shared, holdMaxUntilIdle: true });
    tray.rememberToastPreference(false);
    tray.clearSystemTrayMessages();
    webhooks.length = 0;
    sent = 0;
    comfyTakesJobs = false;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    tray.clearSystemTrayMessages();
    storage.resetBrowserStorageCache();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
  });

  function fill(count: number) {
    for (let i = 0; i < count; i += 1) held.holdMaxGenerateJob({ prompt: `waiting ${i}`, model: 'm' });
    assert.equal(held.listHeldMaxJobs().length, count);
  }
  const notices = () => tray.getSystemTrayMessages().map(message => message.text);

  const loops: Array<{ name: string; asked: number; run: () => Promise<{ held: number; notAdded: number }> }> = [
    {
      name: 'a seed experiment',
      asked: 4,
      run: async () =>
        (await import('../experiment/seed-experiment-queue')).queueSeedExperiment({
          prompt: PROMPT,
          model: 'sdxl',
          count: 4,
        }),
    },
    {
      name: 'a parameter experiment',
      asked: 4,
      run: async () =>
        (await import('../experiment/param-experiment-queue')).queueParamExperiment({
          prompt: PROMPT,
          model: 'sdxl',
          axis: 'cfg',
          count: 4,
        }),
    },
    {
      name: 'a parameter grid',
      asked: 4,
      run: async () =>
        (await import('../experiment/param-experiment-grid')).queueParamExperimentGrid({
          prompt: PROMPT,
          model: 'sdxl',
          cfgValues: ['6', '7'],
          stepValues: ['18', '22'],
        }),
    },
    {
      name: 'a negative A/B',
      asked: 3,
      run: async () =>
        (await import('../experiment/negative-ab-queue')).queueNegativeAbTest({
          prompt: PROMPT,
          model: 'sdxl',
          negativeA: 'blurry',
          negativeB: 'noisy',
        }),
    },
    {
      name: 'a model shootout',
      asked: 4,
      run: async () =>
        (await import('../experiment/model-shootout')).queueSameSeedShootout({
          prompt: PROMPT,
          models: ['sdxl', 'sd1.5', 'qwen-image-2512', 'flux-2-klein-4b-distilled'],
          seed: 1,
        }),
    },
    {
      name: 'Gallery variations',
      asked: 4,
      run: async () =>
        (await import('../gallery/mutations')).queueMutatedGalleryJobs({
          entry,
          kinds: ['variation'],
          count: 4,
        }),
    },
  ];
  for (const { name, asked, run } of loops) {
    it(`${name} with two places left: two held, the rest counted, one notice with the total`, async () => {
      fill(38);
      const result = await run();
      assert.deepEqual([result.held, result.notAdded], [2, asked - 2]);
      assert.equal(held.listHeldMaxJobs().length, 40);
      assert.deepEqual(notices(), [held.heldMaxFullMessage(asked - 2)]);
      assert.equal(sent, 0);
    });
  }

  it('an upscale, clean or refine with the list full: refused with the reason, not held', async () => {
    fill(40);
    const requeue = await import('../comfyui/requeue');
    for (const [name, result] of [
      ['upscale', await requeue.requeueUpscaleFromGalleryEntry(entry, { qualityProfile: 'max' })],
      ['clean', await requeue.requeueMoireCleanFromGalleryEntry(entry, { qualityProfile: 'max' })],
      ['refine', await requeue.requeueRefineFromGalleryEntry(entry, { qualityProfile: 'max' })],
    ] as const) {
      assert.deepEqual(result, { ok: false, error: held.heldMaxFullMessage(1) }, name);
    }
    assert.deepEqual(notices(), [held.heldMaxFullMessage(1)]);
  });

  for (const [name, title, start, model] of [
    ['upscale', 'Bulk upscale finished', 'bulkUpscaleGalleryEntries', 'qwen-image-2512'],
    ['polish', 'Bulk moiré clean finished', 'bulkMoireCleanGalleryEntries', 'qwen-rapid-aio-edit'],
  ] as const) {
    it(`a bulk ${name} to Max with ComfyUI busy: the jobs that wait are counted apart, not as queued (#979)`, async () => {
      fill(38);
      const requeue = await import('../comfyui/requeue');
      const takes = ['a', 'b', 'c', 'd'].map(
        id => ({ ...entry, model, id, promptId: id, ...(id === 'd' ? { status: 'error' } : {}) }) as ComfyGalleryEntry
      );
      const said: string[] = [];
      const result = await requeue[start](takes, 'max', line => said.push(line));
      const { queued, waiting, skipped, failed } = result;
      assert.deepEqual({ queued, waiting, skipped, failed }, { queued: 0, waiting: 2, skipped: 1, failed: 1 });
      assert.equal(
        said.at(-1)?.startsWith(`${title} · 0 queued · 2 waiting until ComfyUI is idle · 1 skipped · 1 failed`),
        true,
        said.at(-1)
      );
      assert.equal(held.listHeldMaxJobs().length, 40);
      assert.equal(sent, 0);
    });

    it(`a bulk ${name} to Max with ComfyUI idle: sent jobs are queued, and nothing is said of waiting`, async () => {
      comfyTakesJobs = true;
      globalThis.fetch = (async (input: string | URL | Request) =>
        String(input).includes('/api/health')
          ? Response.json({ comfyui: { queuePending: 0, queueRunning: 0 } })
          : Response.json({ ok: true, name: 'up.png', filename: 'up.png' })) as typeof fetch;
      const requeue = await import('../comfyui/requeue');
      const said: string[] = [];
      const result = await requeue[start]([{ ...entry, model } as ComfyGalleryEntry], 'max', line => said.push(line));
      assert.deepEqual(result, { queued: 1, waiting: 0, skipped: 0, failed: 0, errors: [] });
      assert.equal(said.at(-1), `${title} · 1 queued · 0 skipped · 0 failed`);
      assert.deepEqual([sent, held.listHeldMaxJobs().length], [1, 0]);
    });
  }

  it('a single job refused with Activity notifications off: still said', () => {
    fill(40);
    assert.equal(held.holdMaxGenerateJob({ prompt: 'one more', model: 'm' }), null);
    assert.deepEqual(notices(), [held.heldMaxFullMessage(1)]);
  });

  it('an upscale with a place left is held as before', async () => {
    fill(39);
    const { requeueUpscaleFromGalleryEntry } = await import('../comfyui/requeue');
    assert.deepEqual(await requeueUpscaleFromGalleryEntry(entry, { qualityProfile: 'max' }), {
      ok: true,
      held: true,
    });
    assert.deepEqual(notices(), []);
  });

  it('a recipe with the list full stops with the reason, said once', async () => {
    fill(40);
    const { runPromptRecipeSteps } = await import('../prompt/recipes');
    await assert.rejects(runPromptRecipeSteps(PROMPT, ['queue'], 'sdxl'), {
      message: `Queue failed: ${held.heldMaxFullMessage(1)}`,
    });
    assert.deepEqual(notices(), [], 'the recipe’s own error says it, once');
  });

  it('a scheduled batch: the webhook gives what waits and what wasn’t added', async () => {
    fill(38);
    const { loadScheduledBatchConfig, saveScheduledBatchConfig } = await import('../batch/scheduled-batch');
    saveScheduledBatchConfig({
      ...loadScheduledBatchConfig(),
      enabled: true,
      autoQueueComfyUi: true,
      count: 4,
      bestOfN: 1,
      lastRunAt: undefined,
    });
    const { default: ScheduledBatchRunner } = await import('../../components/ScheduledBatchRunner');
    ScheduledBatchRunner();
    for (const tick of ticks) tick();
    for (let i = 0; i < 400 && webhooks.length === 0; i += 1) await new Promise(done => setTimeout(done, 5));
    assert.deepEqual(
      webhooks.map(({ queued, message }) => ({ queued, message })),
      [{ queued: 0, message: 'Generated 4 prompts: 0 queued to ComfyUI, held 2, 2 not added (the waiting list is full)' }]
    );
    assert.deepEqual(notices(), [held.heldMaxFullMessage(2)]);
  });
});
