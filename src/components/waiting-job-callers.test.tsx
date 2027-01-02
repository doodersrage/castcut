/**
 * What waits for ComfyUI to be idle, from the page that makes it to the Gallery: the real queue
 * hook, Story's still, a Gallery variation and the scheduled batch are held here and then sent by
 * the real Queue panel, run by React on a page with no elements. ComfyUI is a stand-in.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, type ReactNode } from 'react';
import type { SendComfyUiOptions } from '../hooks/prompt-result/comfy-ui-types';
import * as realBatch from '../lib/batch/scheduled-batch';
import * as realGenerate from '../lib/batch/scheduled-batch-generate';
import type { ComfyGalleryEntry } from '../lib/gallery/comfyui-gallery';
import type { RoleplayStoryBeat } from '../lib/story/roleplay';

const PROMPT = 'A woman stands by the window.';
const RAPID = 'qwen-rapid-aio-sfw';
/** Prompt Studio, which runs these batches, has the Adult generator; Castcut doesn't. */
let hasAdultGenerator = true;
mock.module('../lib/batch/scheduled-batch', {
  namedExports: {
    ...realBatch,
    isRemovedBatchTarget: (target: 'nsfw-generator') =>
      !hasAdultGenerator && realBatch.isRemovedBatchTarget(target),
  },
});
mock.module('../lib/batch/scheduled-batch-generate', {
  namedExports: { ...realGenerate, generateScheduledBatchPrompts: async () => [PROMPT] },
});
mock.module('../lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

let busy = true;
let posted = 0;
/** The rating each job was sent with. */
let ratings: unknown[] = [];
/** The job each one says it repeats. */
let repeats: unknown[] = [];
let ticks: (() => void)[] = [];
/** The node packs ComfyUI has. */
let nodeTypes: string[] = [];
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let gallery: typeof import('../lib/gallery/comfyui-gallery');
let held: typeof import('../lib/queue/held-max-queue');
let cache: typeof import('../lib/settings/cache');

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/queue', search: '', hash: '', href: 'http://localhost/queue' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void) => ticks.push(run),
    clearTimeout,
    clearInterval: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/api/health')) {
      const queueRunning = busy ? 1 : 0;
      return Response.json({ comfyui: { ok: true, queuePending: 0, queueRunning } });
    }
    if (/\/api\/comfyui($|\?)/.test(url) && init?.method === 'POST') {
      const promptId = `job-${(posted += 1)}`;
      const body = JSON.parse(String(init.body)) as { rating?: string; repeatOf?: string };
      ratings.push(body.rating);
      repeats.push(body.repeatOf);
      const comfyUrl = 'http://127.0.0.1:8188';
      return Response.json({ ok: true, promptId, comfyUrl, results: [{ promptId, comfyUrl }] });
    }
    if (url.includes('/api/comfyui/upload')) {
      return Response.json({ ok: true, name: 'in.png', filename: 'in.png' });
    }
    if (url.includes('/api/comfyui/view')) {
      return new Response('picture', { headers: { 'content-type': 'image/png' } });
    }
    if (url.includes('/api/comfyui/object-info') && nodeTypes.length > 0) {
      return Response.json({ models: {}, nodeTypes });
    }
    if (url.includes('preview')) return Response.json({ ok: true, workflowSource: 'minimal' });
    return Response.json({});
  }) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  gallery = await import('../lib/gallery/comfyui-gallery');
  held = await import('../lib/queue/held-max-queue');
  cache = await import('../lib/settings/cache');
});

async function wait(until: () => boolean) {
  for (let i = 0; i < 200 && !until(); i += 1) {
    await act(async () => void (await new Promise(done => setTimeout(done, 20))));
  }
}
async function show(use: () => ReactNode | void) {
  await act(async () => root?.unmount());
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  function Page() {
    use();
    return null;
  }
  await act(async () => root!.render(createElement(Page)));
}

const source = {
  id: 'src',
  promptId: 'job-src',
  prompt: PROMPT,
  tool: 'image-prompt',
  model: 'qwen-image-2512',
  comfyUrl: 'http://127.0.0.1:8188',
  status: 'completed',
  queuedAt: 500,
  completedAt: 600,
  images: [{ filename: 'src.png', subfolder: '', type: 'output' }],
  adultCheck: { state: 'passed', at: 1 },
} as unknown as ComfyGalleryEntry;

beforeEach(async () => {
  window.localStorage.clear();
  (await import('../lib/storage/browser-storage')).resetBrowserStorageCache();
  busy = true;
  ratings = [];
  repeats = [];
  nodeTypes = [];
  ticks = [];
  gallery.saveComfyGallery([source]);
  const settings = await import('../lib/comfyui/settings');
  // (Without live progress, whose connection a job waits for.)
  settings.saveComfyUiSettings({
    ...settings.loadComfyUiSettings(),
    useWebSocketProgress: false,
  });
  cache.saveSharedSettings({
    ...cache.DEFAULT_SHARED_SETTINGS,
    model: 'qwen-image-2512',
    queueQualityProfile: 'max',
    toolQueueQualityProfiles: { roleplay: 'max' },
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

const made = () => gallery.loadComfyGallery().filter(entry => entry.id !== 'src');
/** Held for the full check, not only while its picture is read. */
const fullCheck = (entry?: ComfyGalleryEntry) =>
  entry?.adultCheck?.state === 'pending' && entry.adultCheck.classify !== true;

async function sender(model = 'qwen-image-2512', prompt = PROMPT) {
  const { usePromptResultActions } = await import('../hooks/usePromptResultActions');
  let actions: ReturnType<typeof usePromptResultActions>;
  await show(() => {
    actions = usePromptResultActions({ model, tool: 'roleplay' } as never);
  });
  return (options: SendComfyUiOptions) =>
    act(async () => void (await actions.sendComfyUi(prompt, undefined, undefined, options)));
}

async function story(content: string) {
  const { usePromptResultActions } = await import('../hooks/usePromptResultActions');
  const { useRoleplayBeatQueueCore } = await import('../hooks/roleplay/useRoleplayBeatQueueCore');
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('../lib/play/settings');
  const beat = {
    id: 'b1',
    at: 1,
    title: 'By the window',
    blurb: 'She looks out over the street.',
    prompt: PROMPT,
  } as RoleplayStoryBeat;
  const storyRef = { current: [beat] };
  let run: ReturnType<typeof useRoleplayBeatQueueCore>['queueBeat'];
  await show(() => {
    const actions = usePromptResultActions({ model: 'qwen-image-2512', tool: 'roleplay' } as never);
    run = useRoleplayBeatQueueCore({
      storyRef,
      toolSettings: { ...DEFAULT_ROLEPLAY_TOOL_CACHE, story: [beat], content, playAs: 'photo' },
      updateToolSettings: () => undefined,
      shared: cache.loadSettingsCache().shared,
      actions,
      playAs: 'photo',
      referenceImageUrl: '',
      isolateSubject: false,
      referenceImageFilename: '',
      autoQueue: false,
      beatOutput: 'still',
      content,
      setError: () => undefined,
    } as never).queueBeat;
  });
  await act(async () => void (await run(beat)));
}

async function batch(target: string) {
  const { default: Runner } = await import('./ScheduledBatchRunner');
  const { saveScheduledBatchConfig, loadScheduledBatchConfig } = await import(
    '../lib/batch/scheduled-batch'
  );
  saveScheduledBatchConfig({
    ...loadScheduledBatchConfig(),
    enabled: true,
    autoQueueComfyUi: true,
    count: 1,
    bestOfN: 1,
    target,
    lastRunAt: undefined,
  } as never);
  await show(() => Runner());
  await act(async () => ticks.forEach(tick => tick()));
  await wait(() => held.listHeldMaxJobs().length > 0 || made().length > 0);
}

const CALLERS: { name: string; full: boolean; run: () => Promise<void> }[] = [
  ...(['suggestive', 'explicit'] as const).map(rating => ({
    name: `a still held for the adult check (${rating})`,
    full: true,
    run: async () => (await sender())({ adultGate: {}, rating }),
  })),
  {
    name: 'an adult scene edited from a picture',
    full: true,
    run: async () =>
      (await sender())({
        adultGate: {},
        rating: 'explicit',
        derivedKind: 'fix-area',
        parentGalleryEntryId: 'src',
      }),
  },
  {
    name: 'a still held for the adult check, its rating not named',
    full: true,
    run: async () => (await sender())({ adultGate: {} }),
  },
  {
    name: 'a clean scene held for the adult check',
    full: true,
    run: async () => (await sender())({ adultGate: {}, rating: 'clean' }),
  },
  {
    name: 'a clean scene held for the adult check, edited from a picture',
    full: true,
    run: async () =>
      (await sender())({
        adultGate: {},
        rating: 'clean',
        derivedKind: 'fix-area',
        parentGalleryEntryId: 'src',
      }),
  },
  {
    name: 'an everyday scene held for its words',
    full: true,
    run: async () => {
      const { adultCheckNeeded } = await import('../lib/adult/adult-check-needed');
      const { softenQwenRapidNudeSafetyTriggers: milder } = await import(
        '../lib/engine/qwen-rapid-nude-edit'
      );
      const words = 'MOOD: everyday. A woman stands naked by the window.';
      assert.equal(adultCheckNeeded({ mood: 'everyday', prompt: words }), true);
      assert.equal(adultCheckNeeded({ mood: 'everyday', prompt: milder(words) }), false);
      await (await sender(RAPID, milder(words)))({ adultGate: {}, rating: 'everyday' });
    },
  },
  { name: 'a still that is not held', full: false, run: async () => (await sender())({}) },
  { name: 'Story, sultry', full: true, run: () => story('sultry') },
  { name: 'Story, clean', full: false, run: () => story('clean') },
  {
    name: 'a Gallery variation of an adult take',
    full: true,
    run: async () => {
      const { requeueComfyJobFromEntry } = await import('../lib/comfyui/requeue');
      await requeueComfyJobFromEntry(source, { newSeed: true });
    },
  },
  {
    name: 'a Gallery mutation of an adult take',
    full: true,
    run: async () => {
      const { queueMutatedGalleryJobs } = await import('../lib/gallery/mutations');
      await queueMutatedGalleryJobs({ entry: source, kinds: ['wildness'] });
    },
  },
  { name: 'an Adult generator batch', full: true, run: () => batch('nsfw-generator') },
  { name: 'an ordinary batch', full: false, run: () => batch('topics') },
];

describe('held for the adult check, sent at once and after waiting', () => {
  for (const { name, full, run } of CALLERS) {
    it(`${name}: sent at once`, async () => {
      await run();
      assert.equal(held.listHeldMaxJobs().length, 0);
      assert.equal(made().length, 1);
      assert.equal(fullCheck(made()[0]), full);
    });
    it(`${name}: after waiting`, async () => {
      cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, holdMaxUntilIdle: true });
      await run();
      assert.equal(made().length, 0);
      assert.equal(held.listHeldMaxJobs().length, 1);
      busy = false;
      const { default: Panel } = await import('./QueueOrchestrationPanel');
      const { default: AutoFlush } = await import('./queue/HeldBestAutoFlush');
      await show(() => [
        Panel({}),
        AutoFlush({
          comfyOk: !busy,
          queueHealth: { ok: !busy, queueRunning: busy ? 1 : 0, queuePending: 0 },
          heldJobs: held.listHeldMaxJobs(),
        }),
      ]);
      await wait(() => made().length > 0 && held.listHeldMaxJobs().length === 0);
      assert.equal(held.listHeldMaxJobs().length, 0);
      assert.equal(made().length, 1);
      assert.equal(fullCheck(made()[0]), full);
    });
  }
});

describe('the rating a job is sent with', () => {
  const SENT: { name: string; at: string | undefined; later?: string; run: () => Promise<void> }[] = [
    { name: 'Story, sultry', at: 'sultry', later: 'sultry', run: () => story('sultry') },
    { name: 'Story, clean', at: 'clean', later: 'clean', run: () => story('clean') },
    { name: 'a still with no scene', at: undefined, run: async () => (await sender())({}) },
    {
      name: 'an Adult generator batch',
      at: 'explicit',
      later: 'explicit',
      run: () => batch('nsfw-generator'),
    },
    { name: 'an ordinary batch', at: undefined, run: () => batch('topics') },
  ];
  for (const { name, at, later, run } of SENT) {
    it(`${name}: sent at once`, async () => {
      await run();
      assert.deepEqual(ratings, [at]);
    });
    it(`${name}: after waiting`, async () => {
      cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, holdMaxUntilIdle: true });
      await run();
      busy = false;
      const { default: Panel } = await import('./QueueOrchestrationPanel');
      const { default: AutoFlush } = await import('./queue/HeldBestAutoFlush');
      await show(() => [
        Panel({}),
        AutoFlush({
          comfyOk: !busy,
          queueHealth: { ok: !busy, queueRunning: busy ? 1 : 0, queuePending: 0 },
          heldJobs: held.listHeldMaxJobs(),
        }),
      ]);
      await wait(() => made().length > 0 && held.listHeldMaxJobs().length === 0);
      assert.deepEqual(ratings, [later]);
    });
  }
});

describe('an Adult generator batch, sent at once and after waiting', () => {
  /** What the Gallery is told and what is sent, without what each job has of its own. */
  const record = () => {
    const [entry] = made();
    const { id, promptId, queuedAt, clientId, queueParams, adultCheck, ...told } = entry!;
    const { seed, ...params } = queueParams ?? {};
    const { at, ...mark } = adultCheck ?? { at: 0 };
    assert.ok(id && promptId && queuedAt && seed && at !== undefined);
    void clientId;
    // The words the Gallery searches in, which name the job.
    const { _corpus, ...rest } = told as typeof told & { _corpus?: string };
    void _corpus;
    return JSON.parse(JSON.stringify({ ...rest, params, mark, rating: ratings }));
  };
  const later = async () => {
    busy = false;
    const { default: Panel } = await import('./QueueOrchestrationPanel');
    const { default: AutoFlush } = await import('./queue/HeldBestAutoFlush');
    await show(() => [
      Panel({}),
      AutoFlush({
        comfyOk: !busy,
        queueHealth: { ok: !busy, queueRunning: busy ? 1 : 0, queuePending: 0 },
        heldJobs: held.listHeldMaxJobs(),
      }),
    ]);
    await wait(() => made().length > 0 && held.listHeldMaxJobs().length === 0);
  };
  it('leaves the same record and the same rating', async () => {
    await batch('nsfw-generator');
    const direct = record();
    gallery.saveComfyGallery([source]);
    ratings = [];
    ticks = [];
    cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, holdMaxUntilIdle: true });
    await batch('nsfw-generator');
    assert.equal(made().length, 0);
    await later();
    assert.deepEqual(record(), direct);
  });
  it('in Castcut, which no longer has it: nothing is made, and it stays as saved', async () => {
    const sent = posted;
    hasAdultGenerator = false;
    try {
      await batch('nsfw-generator');
    } finally {
      hasAdultGenerator = true;
    }
    assert.deepEqual([made().length, held.listHeldMaxJobs().length, posted - sent], [0, 0, 0]);
    const { loadScheduledBatchConfig } = await import('../lib/batch/scheduled-batch');
    const { enabled, target, lastRunAt } = loadScheduledBatchConfig();
    assert.deepEqual([enabled, target, lastRunAt], [true, 'nsfw-generator', undefined]);
  });
  it('an item that asks only for the full check is sent with no rating', async () => {
    held.holdMaxGenerateJob({
      prompt: PROMPT,
      model: 'qwen-image-2512',
      tool: 'scheduled-batch',
      fullCheck: true,
    });
    await later();
    assert.deepEqual(ratings, [undefined]);
    assert.equal(fullCheck(made()[0]), true);
  });
});

describe('a repeat names the job it repeats', () => {
  const nothing = () => undefined;
  const failed = { ...source, status: 'error' } as ComfyGalleryEntry;
  const requeue = () => import('../lib/comfyui/requeue');
  const REPEATS: { name: string; once?: true; run: () => Promise<unknown> }[] = [
    {
      name: 'a variation',
      run: async () => (await requeue()).requeueComfyJobFromEntry(source, { newSeed: true }),
    },
    { name: 'a replay', run: async () => (await requeue()).requeueComfyJobFromEntry(source) },
    {
      name: 'a mutation',
      run: async () => {
        const { queueMutatedGalleryJobs } = await import('../lib/gallery/mutations');
        return queueMutatedGalleryJobs({ entry: source, kinds: ['wildness'] });
      },
    },
    {
      name: 'an edit of a still',
      run: async () =>
        (await sender())({ rating: 'clean', repeatOf: 'job-src', sourceImageUrl: '/x.png' }),
    },
    {
      name: 'failed jobs again, from the Gallery',
      run: async () => {
        const { useGalleryPanelRecovery } = await import('../hooks/useGalleryPanelRecovery');
        let retry: ReturnType<typeof useGalleryPanelRecovery>['retryFailedEntries'];
        await show(() => {
          retry = useGalleryPanelRecovery({
            entries: [],
            setRequeueStatus: nothing,
            removeEntries: nothing,
          }).retryFailedEntries;
        });
        retry!([failed]);
      },
    },
    {
      name: 'failed jobs again, from the Queue',
      run: async () => {
        gallery.saveComfyGallery([failed]);
        const { useQueueToolOrchestration } = await import('../hooks/useQueueToolOrchestration');
        let page: ReturnType<typeof useQueueToolOrchestration>;
        await show(() => {
          page = useQueueToolOrchestration();
        });
        await act(async () => void (await page!.retryFailed()));
      },
    },
    {
      name: 'an experiment again',
      run: async () => {
        const { useGalleryExperimentGridHandlers } = await import(
          '../hooks/useGalleryExperimentGridHandlers'
        );
        let again: ReturnType<typeof useGalleryExperimentGridHandlers>['onRequeueExperiment'];
        await show(() => {
          again = useGalleryExperimentGridHandlers({
            experimentWinners: {},
            setRequeueStatus: nothing,
          } as never).onRequeueExperiment;
        });
        again!([source]);
      },
    },
    {
      name: 'the selected takes again',
      run: async () => {
        const { useGalleryBulkActions } = await import('../hooks/gallery/useGalleryBulkActions');
        let page: ReturnType<typeof useGalleryBulkActions>;
        await show(() => {
          page = useGalleryBulkActions({
            selectedIds: ['src'],
            selectedEntries: [source],
            setRequeueStatus: nothing,
            filter: {},
            setSelectedIds: nothing,
          } as never);
        });
        (page! as { onBulkRequeue: () => void }).onBulkRequeue();
      },
    },
    {
      name: 'an upscale',
      once: true,
      run: async () =>
        (await requeue()).requeueUpscaleFromGalleryEntry(
          { ...source, model: 'flux-dev' } as never,
          { qualityProfile: 'max', force: true }
        ),
    },
    {
      name: 'a clean-up',
      once: true,
      run: async () =>
        (await requeue()).requeueMoireCleanFromGalleryEntry(
          { ...source, model: RAPID } as never,
          { qualityProfile: 'max', force: true }
        ),
    },
    {
      name: 'a refine',
      once: true,
      run: async () => (await requeue()).requeueRefineFromGalleryEntry(source),
    },
    {
      name: 'a face detail pass',
      once: true,
      run: async () => {
        nodeTypes = ['FaceDetailer', 'UltralyticsDetectorProvider', 'SAMLoader'];
        const { clearComfyObjectInfoCache } = await import('../lib/comfyui/object-info-cache');
        clearComfyObjectInfoCache();
        return (await requeue()).requeueFaceDetailFromGalleryEntry(source);
      },
    },
  ];
  for (const { name, once, run } of REPEATS) {
    it(`${name}: sent at once`, async () => {
      const said = await run();
      await wait(() => repeats.length > 0);
      assert.deepEqual(repeats, ['job-src'], JSON.stringify(said));
    });
    if (once) continue;
    it(`${name}: after waiting`, async () => {
      cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, holdMaxUntilIdle: true });
      await run();
      await wait(() => held.listHeldMaxJobs().length > 0);
      assert.equal(held.listHeldMaxJobs().length, 1);
      busy = false;
      const { default: Panel } = await import('./QueueOrchestrationPanel');
      const { default: AutoFlush } = await import('./queue/HeldBestAutoFlush');
      await show(() => [
        Panel({}),
        AutoFlush({
          comfyOk: !busy,
          queueHealth: { ok: !busy, queueRunning: busy ? 1 : 0, queuePending: 0 },
          heldJobs: held.listHeldMaxJobs(),
        }),
      ]);
      await wait(() => repeats.length > 0);
      assert.deepEqual(repeats, ['job-src']);
    });
  }
  it('a new job names none', async () => {
    await (await sender())({});
    assert.deepEqual(repeats, [undefined]);
  });
});

describe('an experiment on an adult take', () => {
  const entry = { ...source, model: 'qwen-image-2512', seed: 1 } as unknown as ComfyGalleryEntry;
  type Handlers = ReturnType<
    typeof import('../hooks/gallery/useGalleryExperimentActions').useGalleryExperimentActions
  >;
  const press = async (which: keyof Handlers) => {
    const { useGalleryExperimentActions } = await import(
      '../hooks/gallery/useGalleryExperimentActions'
    );
    let page: Handlers;
    await show(() => {
      page = useGalleryExperimentActions({
        selectedEntries: [entry],
        paramAxis: 'cfg',
        setRequeueStatus: () => undefined,
        router: { push: () => undefined },
      } as never);
    });
    (page![which] as () => void)();
  };
  const improve = async (setting: string) => {
    const settings = await import('../lib/comfyui/settings');
    settings.saveComfyUiSettings({
      ...settings.loadComfyUiSettings(),
      autoRequeueMaxOnFiveStar: false,
      autoRequeueFinalOnHighRating: false,
      autoMutateOnHighRating: false,
      autoSeedExperimentOnHighRating: false,
      autoSeedExperimentOnFavorite: false,
      [setting]: true,
    });
    return import('../lib/edit/auto-improve-loop');
  };
  const RUNS: { name: string; count: number; run: () => Promise<unknown> }[] = [
    { name: 'seeds', count: 4, run: () => press('onSeedExperiment') },
    { name: 'one setting', count: 4, run: () => press('onParamExperiment') },
    { name: 'a grid', count: 16, run: () => press('onParamGrid') },
    { name: 'the negative prompt', count: 3, run: () => press('onNegativeAb') },
    {
      name: 'seeds, after a favourite',
      count: 3,
      run: async () =>
        (await improve('autoSeedExperimentOnFavorite')).runAutoImproveOnFavorite(entry, true),
    },
    {
      name: 'seeds, after a high rating',
      count: 4,
      run: async () =>
        (await improve('autoSeedExperimentOnHighRating')).runAutoImproveOnRating(
          { ...entry, reviewRating: 5 } as ComfyGalleryEntry,
          5
        ),
    },
  ];
  const checked = (count: number) => {
    assert.equal(made().length, count);
    assert.equal(made().every(fullCheck), true);
    assert.equal(made().every(take => take.parentGalleryEntryId === 'src'), true);
    assert.deepEqual(repeats, Array(count).fill('job-src'));
  };
  for (const { name, count, run } of RUNS) {
    it(`${name}: sent at once`, async () => {
      await run();
      await wait(() => made().length === count);
      checked(count);
    });
    it(`${name}: after waiting`, async () => {
      cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, holdMaxUntilIdle: true });
      await run();
      await wait(() => held.listHeldMaxJobs().length === count);
      assert.equal(held.listHeldMaxJobs().length, count);
      busy = false;
      const { default: Panel } = await import('./QueueOrchestrationPanel');
      const { default: AutoFlush } = await import('./queue/HeldBestAutoFlush');
      await show(() => [
        Panel({}),
        AutoFlush({
          comfyOk: !busy,
          queueHealth: { ok: !busy, queueRunning: busy ? 1 : 0, queuePending: 0 },
          heldJobs: held.listHeldMaxJobs(),
        }),
      ]);
      await wait(() => held.listHeldMaxJobs().length === 0 && made().length === count);
      checked(count);
    });
  }
});
