/**
 * Real-caller tests for #962: useDayOpenAsScene, useShortDialogue, and useDayShort each call
 * ensureLinkedShortScript when a Short's linked script isn't present locally, handle 200 (found),
 * 404 (gone), 200 archived, and network error (no answer), and guard against runs in flight or
 * another Short taking the board during the wait.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { createBlankCharacter, saveCharacters } from '@/lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import {
  applySceneScriptsPatch,
  loadSceneScriptStore,
} from '@/lib/day/scene-script-store-client';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '@/lib/settings/cache';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';

let useDayOpenAsScene: typeof import('@/hooks/day-planner/useDayOpenAsScene').useDayOpenAsScene;
let useShortDialogue: typeof import('./useShortDialogue').useShortDialogue;
let useDayShort: typeof import('./DayShort').useDayShort;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root | null = null;
let pushed: string[] = [];

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

const missingLink = {
  scriptId: 'missing-script-id',
  castId: 'cast-a',
  fingerprint: 'fp-old',
  syncedAt: 1000,
};

const slots = [
  { id: 'morning' as const, label: 'Morning', location: 'kitchen', sceneHints: 'Alice makes tea.' },
];

const foundResponse = (id = missingLink.scriptId, archivedAt?: number) =>
  new Response(
    JSON.stringify({
      script: {
        id,
        castId: 'cast-a',
        name: 'Alice short',
        source: 'Title: Alice short\n\nINT. KITCHEN - MORNING\n\nAlice makes tea.\n',
        createdAt: 1000,
        updatedAt: 1000,
        ...(archivedAt ? { archivedAt } : {}),
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );

const goneResponse = () =>
  new Response(JSON.stringify({ error: 'Not found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  });

const makeContainer = () =>
  Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });

before(async () => {
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: {
      origin: 'http://localhost',
      pathname: '/day',
      search: '',
      href: 'http://localhost/day',
    },
    history: { state: null, replaceState() {} },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    clearTimeout,
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;

  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({
        push: (href: string) => pushed.push(href),
        replace: (href: string) => pushed.push(href),
        prefetch: () => {},
        back: () => {},
      }),
      usePathname: () => '/day',
      useSearchParams: () => new URLSearchParams(),
    },
  });
  mock.module('@/components/day-planner/useDayShortSync', {
    namedExports: {
      useDayShortSync: () => ({ scriptName: null, autoError: null, cardless: 0 }),
    },
  });

  ({ createRoot } = await import('react-dom/client'));
  ({ useDayOpenAsScene } = await import('@/hooks/day-planner/useDayOpenAsScene'));
  ({ useShortDialogue } = await import('./useShortDialogue'));
  ({ useDayShort } = await import('./DayShort'));
});

async function unmount() {
  const prev = root;
  root = null;
  if (prev) await act(async () => prev.unmount());
}

function resetStore() {
  kept.clear();
  pushed = [];
  resetBrowserStorageCache();
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  saveCharacters([alice]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: alice.id });
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    stillsCharacterId: alice.id,
    shortLink: missingLink,
    slots,
    stills: [],
  } as never);
}

beforeEach(async () => {
  await unmount();
  resetStore();
});

after(unmount);

describe('useDayOpenAsScene real caller (#962)', () => {
  let openFn: ((slotId: 'morning') => Promise<void>) | undefined;
  let lastError: string | null = null;

  function Probe({ link = missingLink }: { link?: typeof missingLink }) {
    const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    openFn = useDayOpenAsScene({
      character: alice,
      toolSettings: { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: alice.id, shortLink: link } as never,
      slots: slots as never,
      stills: [],
      setError: msg => {
        lastError = msg;
      },
    });
    return null;
  }

  async function mount(link = missingLink) {
    lastError = null;
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(Probe, { link })));
  }

  it('opens the moment on Shot even when a run is going', async () => {
    applySceneScriptsPatch({
      scripts: [
        {
          id: missingLink.scriptId,
          castId: 'cast-a',
          name: 'Alice short',
          source: 'Title: Alice short\n\nINT. KITCHEN - MORNING\n\nAlice makes tea.\n',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      removedAt: {},
    } as never);
    saveToolSettings('scene', {
      ...DEFAULT_SCENE_TOOL_CACHE,
      scenes: [],
      run: {
        id: 'run-1',
        label: 'Active run',
        state: 'running',
        steps: [],
        createdAt: 1000,
      },
    } as never);
    await mount();
    await act(async () => openFn!('morning'));
    assert.equal(lastError, null);
    assert.ok(pushed.length === 1 && pushed[0]!.startsWith('/scene'));
  });

  it('found (200) -> no second script; 404 & archived -> one new script, link saved; no answer -> error', async () => {
    // 200 found
    globalThis.fetch = (async () => foundResponse()) as typeof fetch;
    await mount();
    await act(async () => openFn!('morning'));
    assert.equal(loadSceneScriptStore().scripts.length, 1);
    assert.equal(loadSceneScriptStore().scripts[0]!.id, missingLink.scriptId);

    // 404 gone -> makes one new script, saves link, second press makes no third
    resetStore();
    globalThis.fetch = (async () => goneResponse()) as typeof fetch;
    await mount();
    await act(async () => openFn!('morning'));
    assert.equal(loadSceneScriptStore().scripts.length, 1);
    const savedLink = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink!;
    assert.notEqual(savedLink.scriptId, missingLink.scriptId);
    await mount(savedLink);
    await act(async () => openFn!('morning'));
    assert.equal(loadSceneScriptStore().scripts.length, 1);

    // Archived -> one new script
    resetStore();
    globalThis.fetch = (async () => foundResponse(missingLink.scriptId, 2000)) as typeof fetch;
    await mount();
    await act(async () => openFn!('morning'));
    assert.equal(loadSceneScriptStore().scripts.length, 1);

    // No answer -> nothing made, message shown
    resetStore();
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    await mount();
    await act(async () => openFn!('morning'));
    assert.equal(loadSceneScriptStore().scripts.length, 0);
    assert.match(lastError ?? '', /couldn't be loaded, try again/i);
  });
});

describe('useShortDialogue real caller (#962)', () => {
  let result: ReturnType<typeof useShortDialogue>;

  function Probe() {
    const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    result = useShortDialogue({ character: alice });
    return null;
  }

  async function mount() {
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(Probe)));
  }

  it('stops with a note when another Short replaces the board during the wait', async () => {
    let release!: () => void;
    globalThis.fetch = (async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return goneResponse();
    }) as typeof fetch;

    await mount();
    let work!: Promise<void>;
    await act(async () => {
      work = result.write('tea');
    });
    // Replace the board's link while ensureLinkedShortScript is waiting.
    saveToolSettings('day', {
      ...loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE),
      shortLink: { ...missingLink, scriptId: 'other-script' },
    } as never);
    await act(async () => {
      release();
      await work;
    });
    assert.equal(loadSceneScriptStore().scripts.length, 0);
    assert.match(result.note ?? '', /dialogue wasn't written/i);
  });

  it('no answer -> nothing made, note shown; 404 -> one new script, link saved', async () => {
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    await mount();
    await act(async () => result.write('tea'));
    assert.equal(loadSceneScriptStore().scripts.length, 0);
    assert.match(result.note ?? '', /couldn't be loaded, try again/i);

    resetStore();
    globalThis.fetch = (async () => goneResponse()) as typeof fetch;
    await mount();
    await act(async () => result.write('tea'));
    assert.equal(loadSceneScriptStore().scripts.length, 1);
    const savedLink = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink!;
    assert.notEqual(savedLink.scriptId, missingLink.scriptId);
  });
});

describe('useDayShort real caller (#962)', () => {
  let vm: ReturnType<typeof useDayShort>;

  function Probe({ link = missingLink }: { link?: typeof missingLink }) {
    const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    vm = useDayShort({
      character: alice,
      toolSettings: { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: alice.id, shortLink: link } as never,
      slots: slots as never,
      stills: [],
      updateDay: patch => saveToolSettings('day', patch),
    });
    return null;
  }

  async function mount(link = missingLink) {
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(Probe, { link })));
  }

  it('found (200) -> no second script; 404 & archived -> one new script; no answer -> error', async () => {
    // 200 found
    globalThis.fetch = (async () => foundResponse()) as typeof fetch;
    await mount();
    await act(async () => {
      await vm.go(false);
    });
    assert.equal(loadSceneScriptStore().scripts.length, 1);
    assert.equal(loadSceneScriptStore().scripts[0]!.id, missingLink.scriptId);

    // 404 gone -> one new script, link saved
    resetStore();
    globalThis.fetch = (async () => goneResponse()) as typeof fetch;
    await mount();
    await act(async () => {
      await vm.go(false);
    });
    assert.equal(loadSceneScriptStore().scripts.length, 1);
    const savedLink = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink!;
    assert.notEqual(savedLink.scriptId, missingLink.scriptId);

    // Archived -> one new script
    resetStore();
    globalThis.fetch = (async () => foundResponse(missingLink.scriptId, 2000)) as typeof fetch;
    await mount();
    await act(async () => {
      await vm.go(false);
    });
    assert.equal(loadSceneScriptStore().scripts.length, 1);

    // No answer -> nothing made, error shown
    resetStore();
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    await mount();
    await act(async () => {
      await vm.go(false);
    });
    assert.equal(loadSceneScriptStore().scripts.length, 0);
    assert.match(vm.error ?? '', /couldn't be loaded, try again/i);
  });
});
