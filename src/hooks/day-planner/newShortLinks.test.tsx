/**
 * Short's links that start something by themselves: once, whatever is opened again after. The real
 * page hooks and the real board-and-script sync run here; only ComfyUI, the encoder and the router
 * are stood in for. The router changes the address a moment later, as Next's does.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { normalizeDayShortLink } from '../../lib/day/scene-links';
import * as realAssemble from '../../lib/film/character-film-assemble-lazy';
import { DEFAULT_DAY_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import * as realActions from '../usePromptResultActions';

const address = { pathname: '/day', search: '', hash: '', href: '' };
const go = (href: string) => {
  const [pathname, query = ''] = href.split('?');
  Object.assign(address, { pathname, search: query && `?${query}`, href: `http://localhost${href}` });
};
let sent = 0;
let comfyUp = false;
/** Holds the answer to whether ComfyUI is there. */
let health: Promise<void> | undefined;
/** The films Short cut by itself: the pictures of each. */
let films: string[][] = [];
/** The same one on every draw, as Next's is. */
const router = {
  push() {},
  replace: (href: string) => void setTimeout(() => go(href), 5),
  prefetch() {},
};
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(address.search),
  },
});
mock.module('../usePromptResultActions', {
  namedExports: {
    usePromptResultActions: (input: Parameters<typeof realActions.usePromptResultActions>[0]) => ({
      ...realActions.usePromptResultActions(input),
      sendComfyUi: async () => `job-${(sent += 1)}`,
    }),
  },
});

mock.module('../../lib/film/character-film-assemble-lazy', {
  namedExports: {
    ...realAssemble,
    assembleAndStampFilm: async ({ shots }: { shots: { url: string }[] }) => {
      films.push(shots.map(shot => shot.url));
      throw new Error('Not made in this test.');
    },
  },
});

type Hook = typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: Hook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: ReturnType<Hook>;
const show = (vm: ReturnType<Hook>) => void (short = vm);
function ShortPage() {
  const vm = useShort('day');
  show(vm);
  useDayShortSync({
    character: vm.character,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link: normalizeDayShortLink(vm.toolSettings.shortLink),
    updateDay: vm.updateToolSettings,
  });
  return null;
}
const wait = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));
async function open(href = `${address.pathname}${address.search}`) {
  go(href);
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(ShortPage)));
  await wait(150);
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}
const reload = async () => {
  await leave();
  resetBrowserStorageCache();
  await open();
};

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
    location: address,
    history: { replaceState: (_state: unknown, _title: string, href: string) => go(href) },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (url: unknown) => {
    if (!String(url).startsWith('/api/health')) return new Response('{}');
    await health;
    return new Response(JSON.stringify({ comfyui: { ok: comfyUp } }));
  }) as typeof fetch;
  await import('../../lib/play/features');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
});

const MOMENTS = ['morning', 'night'] as const;
const words = () => short.slots.map(slot => slot.sceneHints ?? '');
const type = async (text: string) => {
  await act(async () => short.updateSlot(short.slots[0]!.id, { sceneHints: text }));
  await wait(20);
};
beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  sent = 0;
  films = [];
  comfyUp = false;
  health = undefined;
  saveCharacters([{ ...createBlankCharacter('ada'), id: 'ada', name: 'Ada' }]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'ada' });
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    isolateSubject: false,
    autoReviewStills: false,
    bestOfTwoHardPoses: false,
    dayLength: MOMENTS.length,
    stillsCharacterId: 'ada',
    slots: MOMENTS.map(id => ({ id, label: id, location: 'kitchen', sceneHints: `old ${id}` })),
    stills: MOMENTS.map(slotId => ({ slotId, status: 'completed', promptId: `old-${slotId}`, imageUrl: `/old-${slotId}.png` })),
  } as never);
});
after(leave);


/** The board's own writing into its script, and the settings', are done. */
const SYNCED = 1900;
const query = () => Object.fromEntries(new URLSearchParams(address.search));

for (const path of ['/day', '/m/day']) {
  const link = (more: string) => `${path}?character=ada&from=look&${more}`;
  describe(`A link to ${path} starts what it asks for once`, () => {
    for (const up of [true, false])
      for (const theme of ['', '&theme=workday'])
        for (const queue of ['&autoqueue=1', ''])
          it(`Same look, new short${theme && ', themed'}${queue && ', queued'}, ComfyUI ${up ? 'on' : 'off'}: opened again it is the same short`, async () => {
            comfyUp = up;
            const href = link(`remix=1${theme}${queue}`);
            await open(href);
            const jobs = sent;
            if (!jobs) assert.notEqual(words()[1], 'old night');
            assert.equal(jobs > 0, up && Boolean(queue));
            await type('typed after');
            const made = words();
            await wait(SYNCED);
            for (let times = 0; times < 2; times += 1) {
              await reload();
              await wait(60);
              assert.deepEqual([words(), sent], [made, jobs]);
            }
            assert.deepEqual(query(), { character: 'ada', from: 'look', autocut: '1' });
            // The link pressed again is a new one.
            await leave();
            await open(href);
            if (jobs) assert.ok(sent > jobs);
            else assert.equal(words().includes('typed after'), false);
          });

    it('opened again before ComfyUI has answered: the same short', async () => {
      const answer = Promise.withResolvers<void>();
      health = answer.promise;
      await open(link('remix=1&autoqueue=1'));
      await type('typed after');
      const made = words();
      await reload();
      assert.deepEqual(words(), made);
      await act(async () => answer.resolve());
      await wait(60);
      assert.deepEqual([words(), sent], [made, 0]);
    });

    it('another page opened before its stills are queued: that page’s address stays', async () => {
      const answer = Promise.withResolvers<void>();
      health = answer.promise;
      comfyUp = true;
      await open(link('remix=1&autoqueue=1'));
      go('/cut?from=day');
      await act(async () => answer.resolve());
      await wait(100);
      assert.ok(sent > 0);
      assert.deepEqual([address.pathname, address.search], ['/cut', '?from=day']);
    });

    it('the starter film: its stills are queued once', async () => {
      comfyUp = true;
      await open(`${path}?character=ada&starter=1&autoqueue=1`);
      const jobs = sent;
      assert.ok(jobs > 0);
      await type('typed after');
      const made = words();
      await wait(SYNCED);
      await reload();
      assert.deepEqual([words(), sent], [made, jobs]);
      assert.deepEqual([query(), films], [{ character: 'ada', starter: '1', autocut: '1' }, []]);
    });

    for (const ask of ['autocut=1', 'starter=1'])
      it(`${ask}, every still there: the film is cut once`, async () => {
        await open(`${path}?character=ada&${ask}`);
        await wait(100);
        assert.deepEqual(films, [['/old-morning.png', '/old-night.png']]);
        await reload();
        await wait(100);
        assert.equal(films.length, 1);
        assert.deepEqual(query(), { character: 'ada' });
      });

    it('Same look, new short: its film is cut once its stills are there, and not again', async () => {
      await open(link('remix=1'));
      assert.equal(films.length, 0);
      const stills = MOMENTS.map(slotId => ({ slotId, status: 'completed' as const, promptId: `new-${slotId}`, imageUrl: `/new-${slotId}.png` }));
      await act(async () => short.updateToolSettings({ stills, stillsCharacterId: 'ada' }));
      await wait(100);
      assert.deepEqual(films, [['/new-morning.png', '/new-night.png']]);
      await reload();
      await wait(100);
      assert.equal(films.length, 1);
    });
  });
}
