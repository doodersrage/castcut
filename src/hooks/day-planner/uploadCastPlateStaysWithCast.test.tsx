/**
 * #936: uploading a Cast plate while switching to another Cast saves the plate on the Cast it
 * was chosen for and never switches the page back to the previous Cast.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import {
  createBlankCharacter,
  getCharacter,
  saveCharacters,
} from '../../lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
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

let releaseUpload!: () => void;
let uploadGate: Promise<void> = Promise.resolve();
let plateCharacterId = '';

mock.module('../../lib/look/outfit-plate', {
  namedExports: {
    applyCastLookPlateFromSource: async (input: { characterId: string }) => {
      plateCharacterId = input.characterId;
      await uploadGate;
      const existing = getCharacter(input.characterId)!;
      const updated = {
        ...existing,
        referenceImageUrl: '/api/comfyui/view?filename=plate-a.png&type=output',
      };
      return { character: updated, previewUrl: updated.referenceImageUrl };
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

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  plateCharacterId = '';
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  const bob = { ...createBlankCharacter('Bob'), id: 'cast-b' };
  saveCharacters([alice, bob]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: alice.id });
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    stillsCharacterId: alice.id,
    slots: [],
    stills: [],
  } as never);
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('uploadCastPlate stays with its Cast (#936)', () => {
  it('switching to Cast B during Cast A plate upload keeps Cast B active', async () => {
    uploadGate = new Promise<void>(resolve => {
      releaseUpload = resolve;
    });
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

    let uploadPromise!: Promise<void>;
    await act(async () => {
      uploadPromise = short.uploadCastPlate(new File(['png'], 'a.png', { type: 'image/png' }));
    });
    assert.equal(plateCharacterId, 'cast-a');

    // Switch to Cast B before Cast A's upload resolves.
    await act(async () => {
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-b' });
    });
    await pause(20);

    await act(async () => {
      releaseUpload();
      await uploadPromise;
    });
    await pause(20);

    assert.equal(
      loadSettingsCache().shared.activeCharacterId,
      'cast-b',
      'page must stay on Cast B after Cast A plate upload finishes'
    );
  });
});
