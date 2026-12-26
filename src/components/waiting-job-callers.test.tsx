/**
 * What waits for ComfyUI to be idle, from the page that makes it to the Gallery: the real queue
 * hook, Story's still, a Gallery variation and the scheduled batch are held here and then sent by
 * the real Queue panel, run by React on a page with no elements. ComfyUI is a stand-in.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, type ReactNode } from 'react';
import type { SendComfyUiOptions } from '../hooks/prompt-result/comfy-ui-types';
import * as realGenerate from '../lib/batch/scheduled-batch-generate';
import type { ComfyGalleryEntry } from '../lib/gallery/comfyui-gallery';
import type { RoleplayStoryBeat } from '../lib/story/roleplay';

const PROMPT = 'A woman stands by the window.';
const RAPID = 'qwen-rapid-aio-sfw';
mock.module('../lib/batch/scheduled-batch-generate', {
  namedExports: { ...realGenerate, generateScheduledBatchPrompts: async () => [PROMPT] },
});
mock.module('../lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

let busy = true;
let posted = 0;
let ticks: (() => void)[] = [];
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
      const comfyUrl = 'http://127.0.0.1:8188';
      return Response.json({ ok: true, promptId, comfyUrl, results: [{ promptId, comfyUrl }] });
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
  ticks = [];
  gallery.saveComfyGallery([source]);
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
      await show(() => Panel({}));
      await wait(() => made().length > 0 && held.listHeldMaxJobs().length === 0);
      assert.equal(held.listHeldMaxJobs().length, 0);
      assert.equal(made().length, 1);
      assert.equal(fullCheck(made()[0]), full);
    });
  }
});
