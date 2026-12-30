/**
 * What the page makes from a still by an edit (a marks repair, a re-pose, an event's next moment,
 * close-ups) is sent with the rating of the still's scene. The real Short page and Story's hooks run
 * here, on a page with no elements; only the LLM's and ComfyUI's answers are stood in for.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import * as realPlates from '../../lib/cast/plate-prepare';
import * as realQueue from '../../lib/best-of-n/vision-queue';
import type { ComfyGalleryEntry } from '../../lib/gallery/comfyui-gallery';
import type { RoleplayStoryBeat } from '../../lib/story/roleplay';

const STILL = '/api/comfyui/view?filename=still.png&subfolder=&type=output';
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
mock.module('../../lib/cast/plate-prepare', {
  namedExports: {
    ...realPlates,
    snapshotPlate: async () => ({ filename: 'before.png', imageUrl: STILL }),
    resolveCastPlatePrepareModelFetched: async () => 'qwen-image-edit-2511',
  },
});
// (Nothing that was sent lands: what was sent is all that is asked here.)
mock.module('../../lib/best-of-n/vision-queue', {
  namedExports: { ...realQueue, waitForGalleryPromptIds: async () => [] },
});
mock.module('../../lib/cast/marks-check-client', {
  namedExports: { checkStillMarks: async () => ({ reading: { glasses: false, tattoos: [] } }) },
});
mock.module('../../lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

/** Each job as it was sent: its words, its rating, and the job of the still it was made from. */
let sent: { prompt: string; rating?: string; repeatOf?: string }[] = [];
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let gallery: typeof import('../../lib/gallery/comfyui-gallery');
let cache: typeof import('../../lib/settings/cache');
let play: typeof import('../../lib/play/settings');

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
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', hash: '', href: 'http://localhost/day' },
    history: { replaceState: () => undefined },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const page = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: page });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/\/api\/comfyui$/.test(url)) {
      sent.push(JSON.parse(String(init?.body)) as (typeof sent)[number]);
      return Response.json({ ok: true, promptId: `job-${sent.length}` });
    }
    if (url.endsWith('/api/comfyui/preview')) {
      return Response.json({ ok: true, workflowSource: 'minimal', workflowJson: '{}' });
    }
    if (url.includes('/api/comfyui/upload')) {
      return Response.json({ ok: true, name: 'in.png', filename: 'in.png', comfyFilename: 'in.png' });
    }
    if (url.includes('/api/comfyui/view')) {
      return new Response('picture', { headers: { 'content-type': 'image/png' } });
    }
    if (url.includes('/api/health')) return Response.json({ comfyui: { ok: true } });
    return Response.json({});
  }) as typeof fetch;
  await import('../../lib/play/features');
  ({ createRoot } = await import('react-dom/client'));
  gallery = await import('../../lib/gallery/comfyui-gallery');
  cache = await import('../../lib/settings/cache');
  play = await import('../../lib/play/settings');
});

const settle = (ms = 30) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));
async function until(there: () => boolean) {
  for (let i = 0; i < 300 && !there(); i += 1) await settle();
}
async function show(use: () => void) {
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
  await settle();
}

beforeEach(async () => {
  window.localStorage.clear();
  (await import('../../lib/storage/browser-storage')).resetBrowserStorageCache();
  sent = [];
  const settings = await import('../../lib/comfyui/settings');
  settings.saveComfyUiSettings({
    ...settings.loadComfyUiSettings(),
    useWebSocketProgress: false,
  });
  const { createBlankCharacter, saveCharacters } = await import('../../lib/character/os');
  saveCharacters([
    {
      ...createBlankCharacter('mia'),
      id: 'mia',
      name: 'mia',
      descriptor: 'a woman in her thirties',
      hints: 'woman',
      traits: { sex: 'woman' },
      marks: [{ what: 'thin round glasses', where: 'face' }],
    },
  ] as never);
  cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, activeCharacterId: 'mia' });
  gallery.saveComfyGallery([
    {
      id: 'the-still',
      promptId: 'take-1',
      prompt: 'mia makes tea',
      tool: 'scene',
      model: 'qwen-image-2512',
      comfyUrl: 'http://127.0.0.1:8188',
      status: 'completed',
      queuedAt: 500,
      completedAt: 600,
      images: [{ filename: 'still.png', subfolder: '', type: 'output' }],
      adultCheck: { state: 'passed', at: 1 },
    } as unknown as ComfyGalleryEntry,
  ]);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

type Short = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
const SLOTS = ['morning', 'night'];
/** The Short page open on a board; `landing`: its still comes only once the page is open. */
async function short(dayMood: string, more: object = {}, landing = false) {
  const still = {
    slotId: 'morning',
    status: 'completed',
    promptId: 'take-1',
    imageUrl: STILL,
  };
  cache.saveToolSettings('day', {
    ...play.DEFAULT_DAY_TOOL_CACHE,
    dayMood,
    dayLength: SLOTS.length,
    slots: SLOTS.map(id => ({
      id,
      label: id,
      location: 'kitchen',
      sceneHints: `mia makes tea, ${id}`,
      eventMove: 'pours',
    })),
    stills: landing ? [] : [still],
    stillsCharacterId: 'mia',
    ...more,
  } as never);
  const { useDayPlannerToolOrchestration } = await import('../useDayPlannerToolOrchestration');
  let page: Short;
  await show(() => {
    page = useDayPlannerToolOrchestration('day');
  });
  await until(() => Boolean(page.character));
  if (landing) {
    await act(async () => page.updateToolSettings({ stills: [still] } as never));
  }
  return () => page;
}
async function story(content: string) {
  const { useStoryMarksCheck } = await import('../roleplay/useStoryMarksCheck');
  const { useStoryCloseUps } = await import('../roleplay/useStoryCloseUps');
  const { usePromptResultActions } = await import('../usePromptResultActions');
  const beat = {
    id: 'b1',
    at: 1,
    title: 'Tea',
    blurb: 'She makes tea.',
    prompt: 'mia makes tea',
    promptId: 'take-1',
    stillStatus: 'completed',
    imageUrl: STILL,
  } as RoleplayStoryBeat;
  const checked = { ...beat, poseMatch: { imageUrl: STILL, expectedPeople: 1, detectedPeople: 1 } };
  return async (what: 'marks' | 'close-ups') => {
    const shown = (what === 'marks' ? checked : beat) as RoleplayStoryBeat;
    let toolSettings = { ...play.DEFAULT_ROLEPLAY_TOOL_CACHE, story: [shown], content };
    const storyRef = { current: [shown] };
    let add: ReturnType<typeof useStoryCloseUps>['addStoryCloseUps'];
    await show(() => {
      const options = {
        actions: usePromptResultActions({ model: 'qwen-image-2512', tool: 'roleplay' } as never),
        content,
        shared: cache.loadSettingsCache().shared,
        storyRef,
        toolSettings,
        updateToolSettings: (patch: object) => {
          toolSettings = { ...toolSettings, ...patch };
          storyRef.current = toolSettings.story as RoleplayStoryBeat[];
        },
        setError: () => undefined,
      } as never;
      useStoryMarksCheck(options);
      add = useStoryCloseUps(options).addStoryCloseUps;
    });
    if (what === 'close-ups') await act(async () => void (await add(shown)));
  };
}

const EVENT = { dayEvent: { text: 'mia makes tea', place: 'kitchen', time: 'Evening' } };
const PATHS: { name: string; ratings: string[]; words: RegExp; run: (rating: string) => Promise<unknown> }[] = [
  {
    name: 'Story: the marks repair',
    ratings: ['clean', 'suggestive', 'sultry'],
    words: /glasses/,
    run: async rating => (await story(rating))('marks'),
  },
  {
    name: 'Story: close-ups',
    ratings: ['clean', 'suggestive', 'sultry'],
    words: /close-up/,
    run: async rating => (await story(rating))('close-ups'),
  },
  {
    name: 'Short: the marks repair',
    ratings: ['everyday', 'suggestive', 'intimate'],
    words: /glasses/,
    run: rating => short(rating, { intimateMix: 'solo', faceFinish: false }, true),
  },
  {
    name: 'Short: the re-posed end picture',
    ratings: ['everyday', 'suggestive', 'intimate'],
    words: /sits down/,
    run: async rating => {
      const page = await short(rating);
      await act(async () => void (await page().reposeEndPose('morning' as never, 'sits down')));
    },
  },
  {
    name: 'Short: close-ups',
    ratings: ['everyday', 'suggestive', 'intimate'],
    words: /close-up/,
    run: async rating => {
      const page = await short(rating);
      await act(async () => void (await page().addCloseUps('morning' as never)));
    },
  },
  {
    name: 'Short, one event: the next moment',
    ratings: ['everyday', 'suggestive'],
    words: /night/,
    run: async rating => {
      const page = await short(rating, EVENT);
      const slot = page().slots.find(entry => entry.id === 'night')!;
      await act(async () => void (await page().queueSlot(slot)));
    },
  },
];

describe('an edit of a still is sent with the rating of its scene', () => {
  for (const { name, ratings, words, run } of PATHS) {
    for (const rating of ratings) {
      it(`${name} (${rating})`, async () => {
        await run(rating);
        await until(() => sent.some(job => words.test(job.prompt)));
        const jobs = sent.filter(job => words.test(job.prompt));
        assert.ok(jobs.length > 0, 'it was sent');
        assert.deepEqual([...new Set(jobs.map(job => job.rating))], [rating]);
        // The rating that still was made with counts, had the scene's been changed since.
        assert.deepEqual([...new Set(jobs.map(job => job.repeatOf))], ['take-1']);
      });
    }
  }
  for (const rating of ['everyday', 'suggestive']) {
    it(`Short: a still made again from its scene names no job (${rating})`, async () => {
      const page = await short(rating);
      const slot = page().slots.find(entry => entry.id === 'morning')!;
      await act(async () => void (await page().queueSlot(slot)));
      await until(() => sent.length > 0);
      assert.deepEqual(sent.map(job => [job.rating, job.repeatOf]), [[rating, undefined]]);
    });
  }
});
