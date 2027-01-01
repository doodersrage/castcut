/**
 * #446 (Round 89): removing a kept or unkept take through the real useScenePage warns beforehand
 * when Recently deleted holds 200 items, and shows no Trash-cap note when it holds 199.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import type { SavedScene, SceneTake, SceneToolCache } from '../../lib/day/scenes';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

const confirmed: Array<{ title: string; body: string }> = [];
const undone: Array<{ text: string; ask: { kept?: string } }> = [];

mock.module('@/components/ui/ConfirmDialog', {
  namedExports: {
    confirmAction: async (input: { title: string; body: string }) => {
      confirmed.push(input);
      return false;
    },
  },
});

mock.module('@/components/ui/confirm-loss', {
  namedExports: {
    loseWithUndo: async (input: { text: string; ask: { kept?: string } }) => {
      undone.push(input);
    },
  },
});

let trashCount = 0;
mock.module('@/lib/gallery/trash', {
  namedExports: {
    TRASH_LIMIT: 200,
    loadTrash: () => Array.from({ length: trashCount }, (_, i) => ({ id: `t-${i}`, at: i })),
    addToTrash: () => undefined,
    takeFromTrash: () => null,
    sceneTakeTrashItem: (input: { take: { id: string } }) => ({ id: `trash-${input.take.id}` }),
  },
});

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/scene',
    useSearchParams: () => new URLSearchParams(),
  },
});

type Hook = typeof import('./useScenePage').useScenePage;
let useScenePage: Hook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let page!: ReturnType<Hook>;

const takeKept: SceneTake = {
  id: 'take-kept',
  at: 1,
  imageUrl: '/api/comfyui/view?filename=kept.png&type=output',
  promptId: 'p-kept',
} as SceneTake;

const takeOther: SceneTake = {
  id: 'take-other',
  at: 2,
  imageUrl: '/api/comfyui/view?filename=other.png&type=output',
  promptId: 'p-other',
} as SceneTake;

const scene: SavedScene = {
  id: 'scene-1',
  name: 'Cafe',
  castId: 'cast-a',
  createdAt: 1,
  updatedAt: 2,
  keptTakeId: 'take-kept',
  takes: [takeKept, takeOther],
  slot: { id: 'morning', label: 'Morning', location: 'cafe', sceneHints: 'Coffee.' },
} as SavedScene;

const show = (v: ReturnType<Hook>) => void (page = v);
function Host() {
  const toolSettings: SceneToolCache = {
    scenes: [scene],
    activeSceneId: scene.id,
  } as SceneToolCache;
  show(
    useScenePage({
      mounted: true,
      toolSettings,
      updateToolSettings: () => undefined,
      stillsRef: { current: [] },
      character: { id: 'cast-a', name: 'Alice' },
      stills: [],
      slots: [scene.slot],
      shared: { activeCharacterId: 'cast-a' },
      updateShared: () => undefined,
      sceneMode: true,
    } as never)
  );
  return null;
}

const pause = (ms = 20) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    location: { pathname: '/scene', search: '', href: 'http://localhost/scene' },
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
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
  ({ useScenePage } = await import('./useScenePage'));
  ({ createRoot } = await import('react-dom/client'));
});

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  confirmed.length = 0;
  undone.length = 0;
  trashCount = 0;
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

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
  await act(async () => root!.render(createElement(Host)));
  await pause(20);
}

describe('useScenePage Trash-cap warning (#446)', () => {
  it('with 200 items in Recently deleted: kept take confirmation warns beforehand', async () => {
    trashCount = 200;
    await mount();
    await act(async () => {
      page.removeTake('take-kept');
    });
    await pause(20);
    assert.equal(confirmed.length, 1);
    assert.match(confirmed[0]!.body, /Trash keeps 200 items, so 1 older item leaves Trash\./);
  });

  it('with 200 items in Recently deleted: unkept take Undo prompt warns beforehand', async () => {
    trashCount = 200;
    await mount();
    await act(async () => {
      page.removeTake('take-other');
    });
    await pause(20);
    assert.equal(undone.length, 1);
    assert.match(
      undone[0]!.ask.kept ?? '',
      /Trash keeps 200 items, so 1 older item leaves Trash\./
    );
  });

  it('with 199 items in Recently deleted: neither kept nor unkept shows a Trash-cap note', async () => {
    trashCount = 199;
    await mount();
    await act(async () => {
      page.removeTake('take-kept');
      page.removeTake('take-other');
    });
    await pause(20);
    assert.equal(confirmed.length, 1);
    assert.doesNotMatch(confirmed[0]!.body, /Trash keeps 200 items/);
    assert.equal(undone.length, 1);
    assert.doesNotMatch(undone[0]!.ask.kept ?? '', /Trash keeps 200 items/);
  });
});
