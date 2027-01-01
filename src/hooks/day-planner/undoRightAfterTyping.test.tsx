/**
 * #984: mounting the real useDayPlannerToolOrchestration('day') hook (real useToolSettings +
 * real useDayPlanHistory + real updateSlot) and pressing undoPlan() right after typing.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

const address = { pathname: '/day', search: '', href: 'http://localhost/day' };
const router = { push() {}, replace() {}, prefetch() {} };

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => address.pathname,
    useSearchParams: () => new URLSearchParams(address.search),
  },
});

type Hook = typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: Hook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: ReturnType<Hook>;
const show = (vm: ReturnType<Hook>) => void (short = vm);
function ShortPage() {
  show(useShort('day'));
  return null;
}

const pause = (ms = 20) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

before(async () => {
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  const kept = new Map<string, string>();
  const keptSession = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const sessionStore = {
    getItem: (key: string) => keptSession.get(key) ?? null,
    setItem: (key: string, value: string) => void keptSession.set(key, value),
    removeItem: (key: string) => void keptSession.delete(key),
    clear: () => keptSession.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: sessionStore,
    location: { ...address },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    defaultView: view,
    documentElement: { style: {} },
    body: { appendChild() {}, removeChild() {} },
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      setAttribute() {},
      removeAttribute() {},
      style: {},
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
  });
  await import('../../lib/play/features');
  ({ useDayPlannerToolOrchestration: useShort } = await import(
    '../useDayPlannerToolOrchestration'
  ));
  ({ createRoot } = await import('react-dom/client'));
});

function seed() {
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  saveCharacters([alice]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: alice.id });
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 2,
    stillsCharacterId: alice.id,
    slots: [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Tea.' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'Original beat.' },
    ],
    stills: [],
  } as never);
}

async function mount() {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://localhost',
    ownerDocument: document,
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(ShortPage)));
  await pause(30);
}

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  seed();
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('useDayPlannerToolOrchestration Undo right after typing (#984)', () => {
  it('reverts a typed beat when Undo is pressed 50ms later', async () => {
    await mount();
    await act(async () => {
      short.updateSlot('night', { sceneHints: 'Typed words.' });
    });
    await pause(50);
    assert.equal(short.canUndoPlan, true);
    assert.equal(short.undoPlanLabel, 'the last edit');

    await act(async () => {
      short.undoPlan();
    });
    await pause(30);
    const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
    assert.equal(
      stored.find(s => s.id === 'night')?.sceneHints,
      'Original beat.',
      'typed words must revert when Undo is pressed within 1s'
    );
    assert.equal(short.canUndoPlan, false);
    assert.equal(short.canRedoPlan, true);
  });

  it('reverts a same-tick edit + undoPlan before useEffect runs', async () => {
    await mount();
    await act(async () => {
      short.updateSlot('night', { label: 'New title' });
      short.undoPlan();
    });
    await pause(30);
    const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
    assert.equal(
      stored.find(s => s.id === 'night')?.label,
      'Night',
      'same-tick edit + undoPlan must revert'
    );
  });
});
