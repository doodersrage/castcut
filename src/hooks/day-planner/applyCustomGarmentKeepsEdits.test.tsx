/**
 * #862 (Round 76 A): applyCustomGarment keeps edits typed during the upload, keeps a garment
 * picked by hand meanwhile, never brings back a removed moment, and when another Cast is open
 * writes nothing over theirs and announces it via the system tray notice.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
} from '../../lib/app/system-tray-messages';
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

let releaseUpload!: () => void;
let uploadGate: Promise<void> = Promise.resolve();

mock.module('../../lib/fitting/custom-garment-apply', {
  namedExports: {
    applyCustomGarmentUpload: async () => {
      await uploadGate;
      return {
        filename: 'dress.png',
        previewUrl: '/api/comfyui/view?filename=dress.png&type=input',
        description: 'Red silk dress',
      };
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

function seed() {
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  const bob = { ...createBlankCharacter('Bob'), id: 'cast-b' };
  saveCharacters([alice, bob]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: alice.id });
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 3,
    stillsCharacterId: alice.id,
    slots: [
      {
        id: 'morning',
        label: 'Morning',
        location: 'kitchen',
        sceneHints: 'Tea.',
        wardrobeId: 'old-kit',
      },
      {
        id: 'afternoon',
        label: 'Afternoon',
        location: 'cafe',
        sceneHints: 'Coffee.',
        wardrobeId: 'old-kit',
      },
      {
        id: 'night',
        label: 'Night',
        location: 'bedroom',
        sceneHints: 'Sleep.',
        wardrobeId: 'old-kit',
      },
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
  clearSystemTrayMessages();
  seed();
  uploadGate = new Promise<void>(resolve => {
    releaseUpload = resolve;
  });
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('applyCustomGarment keeps concurrent edits (#862)', () => {
  it('keeps words typed meanwhile, keeps hand-picked garment, and does not restore removed moment', async () => {
    await mount();
    let run!: Promise<void>;
    await act(async () => {
      run = short.applyCustomGarment({ file: new File(['png'], 'dress.png', { type: 'image/png' }) });
    });
    await act(async () => {
      short.updateSlot('morning', { sceneHints: 'Typed during upload.' });
    });
    await act(async () => {
      short.updateSlot('night', { wardrobeId: 'hand-picked-kit' });
    });
    await act(async () => {
      short.setDayLength(2);
    });
    await act(async () => {
      releaseUpload();
      await run;
    });
    await pause(30);

    const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
    assert.equal(stored.length, 2, 'removed moment must not come back');
    assert.equal(stored.some(s => s.id === 'afternoon'), false);
    assert.equal(
      stored.find(s => s.id === 'morning')?.sceneHints,
      'Typed during upload.',
      'words typed meanwhile must stay'
    );
    assert.equal(
      stored.find(s => s.id === 'morning')?.wardrobeId,
      undefined,
      'unchanged moment kit should be cleared for clothing photo'
    );
    assert.equal(
      stored.find(s => s.id === 'night')?.wardrobeId,
      'hand-picked-kit',
      'hand-picked garment during upload must stay'
    );
  });

  it('a moment the Short hides stays as it is stored, its outfit too (#841)', async () => {
    const hidden = {
      id: 'evening' as const,
      label: 'Evening',
      location: 'rooftop',
      sceneHints: 'Hidden.',
      wardrobeId: 'hidden-kit',
    };
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    saveToolSettings('day', { ...day, slots: [...(day.slots ?? []), hidden] } as never);
    await mount();
    await act(async () => {
      const run = short.applyCustomGarment({
        file: new File(['png'], 'dress.png', { type: 'image/png' }),
      });
      releaseUpload();
      await run;
    });
    await pause(30);
    const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).slots ?? [];
    assert.equal(stored.find(s => s.id === 'morning')?.wardrobeId, undefined);
    assert.deepEqual(
      stored.find(s => s.id === 'evening'),
      hidden
    );
  });

  it('when another Cast is open on completion, writes nothing over theirs and shows a notice', async () => {
    await mount();
    let run!: Promise<void>;
    await act(async () => {
      run = short.applyCustomGarment({ file: new File(['png'], 'dress.png', { type: 'image/png' }) });
    });
    // Open Cast B with its own Short while Cast A's clothing photo upload is in flight.
    await act(async () => {
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-b' });
      saveToolSettings('day', {
        ...DEFAULT_DAY_TOOL_CACHE,
        dayLength: 2,
        stillsCharacterId: 'cast-b',
        customGarmentImageFilename: undefined,
        slots: [
          {
            id: 'morning',
            label: 'Morning',
            location: 'studio',
            sceneHints: 'Bob morning.',
            wardrobeId: 'bob-kit',
          },
          {
            id: 'night',
            label: 'Night',
            location: 'loft',
            sceneHints: 'Bob night.',
            wardrobeId: 'bob-kit',
          },
        ],
        stills: [],
      } as never);
    });
    await pause(30);
    await act(async () => {
      releaseUpload();
      await run;
    });
    await pause(30);

    const bob = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    assert.equal(bob.customGarmentImageFilename, undefined, 'must not overwrite Cast B garment');
    assert.equal(
      bob.slots?.find(s => s.id === 'morning')?.wardrobeId,
      'bob-kit',
      'must not clear Cast B kit'
    );
    const notices = getSystemTrayMessages();
    assert.ok(
      notices.some(n => /Alice/i.test(n.text) && /clothing photo/i.test(n.text)),
      `expected a notice naming Alice and the clothing photo, got: ${JSON.stringify(notices)}`
    );
  });
});
