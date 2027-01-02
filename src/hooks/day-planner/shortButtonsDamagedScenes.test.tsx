/**
 * #782 (Round 153): Through the real mounted Short hooks (useDayShort, useShortDialogue,
 * useDayOpenAsScene), when stored Shots are a text string or an object:
 * - the message is shown,
 * - the stored value is unchanged,
 * - nothing is queued, no script is made, no page is opened,
 * - and a second press works (not left busy).
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import React, { act } from 'react';

const MSG = 'The saved Shots can’t be read, so nothing was saved over them.';

const navCalls: string[] = [];
const fetchPosts: string[] = [];

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({
      push: (href: string) => navCalls.push(`push:${href}`),
      replace: (href: string) => navCalls.push(`replace:${href}`),
      prefetch: () => undefined,
    }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origFetch = globalThis.fetch;
const origAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;

const mem = new Map<string, string>();
const storage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
  },
};

function makeNode(nodeName: string, doc: unknown) {
  return Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: nodeName.toUpperCase(),
    tagName: nodeName.toUpperCase(),
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc,
    childNodes: [] as unknown[],
    style: {},
    dataset: {},
    appendChild() {},
    insertBefore() {},
    removeChild() {},
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
  });
}

const doc = Object.assign(new EventTarget(), {
  nodeType: 9,
  nodeName: '#document',
  defaultView: null as unknown,
  visibilityState: 'visible',
  activeElement: null,
  querySelector: () => null,
  documentElement: null as unknown,
  body: null as unknown,
  createElement: (tag: string) => makeNode(tag, doc),
  createElementNS: (_ns: string, tag: string) => makeNode(tag, doc),
  createTextNode: () => ({ nodeType: 3, nodeName: '#text', nodeValue: '' }),
  createComment: () => ({ nodeType: 8, nodeName: '#comment' }),
});
doc.documentElement = makeNode('html', doc);
doc.body = makeNode('body', doc);

const view = Object.assign(new EventTarget(), {
  document: doc,
  window: null as unknown,
  localStorage: storage,
  sessionStorage: storage,
  location: { pathname: '/day', search: '', hash: '', href: 'http://localhost/day' },
  navigator: globalThis.navigator,
  HTMLIFrameElement: class {},
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms).unref(),
  clearTimeout,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
view.window = view;
doc.defaultView = view;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (init?.method && init.method !== 'GET') fetchPosts.push(`${init.method}:${url}`);
  if (url.includes('/api/scene-scripts') || url.includes('scripts')) {
    return Response.json({
      ok: true,
      script: {
        id: 'scr-1',
        name: 'Short',
        text: 'INT. KITCHEN - DAY\n\nMia makes tea.',
        scenes: [],
        updatedAt: 1,
      },
      scripts: [],
    });
  }
  return Response.json({ ok: true, scripts: [] });
}) as typeof fetch;

Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });

const DAMAGED_CASES: ReadonlyArray<readonly ['text' | 'object', unknown]> = [
  ['text', 'oops-not-a-list'],
  ['object', { broken: true }],
];

describe('Short buttons stop on damaged non-list Shots (#782 Round 153)', async () => {
  const { createRoot } = await import('react-dom/client');
  const { createBlankCharacter, saveCharacters } = await import('@/lib/character/os');
  const { loadSettingsCache, saveSharedSettings, saveToolSettings } = await import(
    '@/lib/settings/cache'
  );
  const { resetBrowserStorageCache } = await import('@/lib/storage/browser-storage');
  const { createScript, normalizeSavedScripts } = await import('@/lib/day/scene-scripts');
  const { applySceneScriptsPatch, loadSceneScriptStore } = await import('@/lib/day/scene-script-store-client');
  const { useDayShort } = await import('@/components/day-planner/DayShort');
  const { useShortDialogue } = await import('@/components/day-planner/useShortDialogue');
  const { useDayOpenAsScene } = await import('./useDayOpenAsScene');
  const { DEFAULT_DAY_TOOL_CACHE } = await import('@/lib/play/settings');

  const mia = { ...createBlankCharacter('mia'), id: 'mia', name: 'Mia' };
  const sampleSlot = {
    id: 'morning' as const,
    label: 'Morning',
    location: 'Kitchen',
    timeOfDay: 'morning',
    sceneHints: 'Mia makes tea.',
  };

  const seed = (damaged: unknown, withLink = false) => {
    mem.clear();
    navCalls.length = 0;
    fetchPosts.length = 0;
    resetBrowserStorageCache();
    saveCharacters([mia]);
    saveSharedSettings({ activeCharacterId: 'mia' } as never);
    const link = withLink
      ? {
          castId: 'mia',
          scriptId: 'scr-1',
          sceneId: 'scn-1',
          scriptRev: 1,
          sceneRev: 1,
          slots: ['morning'],
        }
      : undefined;
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      slots: [sampleSlot],
      stills: [],
      ...(link ? { shortLink: link } : {}),
    } as never);
    if (withLink) {
      const script = createScript({
        id: 'scr-1',
        name: 'Short',
        source: 'INT. KITCHEN - DAY\n\nMia makes tea.',
        castId: 'mia',
        now: 1,
      });
      applySceneScriptsPatch({ scripts: [script!] });
    }
    void loadSceneScriptStore;
    saveToolSettings('scene', {
      scenes: damaged,
      scripts: withLink
        ? [
            {
              id: 'scr-1',
              name: 'Short',
              text: 'INT. KITCHEN - DAY\n\nMia makes tea.',
              castId: 'mia',
              scenes: [],
              shots: [],
              createdAt: 1,
              updatedAt: 1,
            },
          ]
        : [],
    } as never);
    return link;
  };

  beforeEach(() => {
    navCalls.length = 0;
    fetchPosts.length = 0;
  });

  after(() => {
    globalThis.fetch = origFetch;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: origAct });
  });

  for (const [label, damaged] of DAMAGED_CASES) {
    it(`useDayShort (Render the short) stops on ${label} scenes and allows a second press`, async () => {
      seed(damaged);
      let hook!: ReturnType<typeof useDayShort>;
      function Probe() {
        hook = useDayShort({
          character: mia,
          toolSettings: loadSettingsCache().tools.day as never,
          slots: [sampleSlot] as never,
          stills: [],
          updateDay: () => undefined,
        });
        return null;
      }
      const root = createRoot(makeNode('div', doc) as never);
      await act(async () => {
        root.render(React.createElement(Probe));
      });
      await act(async () => {
        await hook.go(true);
      });
      assert.equal(hook.error, MSG);
      assert.deepEqual(loadSettingsCache().tools.scene?.scenes, damaged);
      assert.deepEqual(navCalls, []);
      assert.deepEqual(fetchPosts, []);
      assert.equal(normalizeSavedScripts(loadSettingsCache().tools.scene?.scripts).length, 0);

      // Second press works (not left busy).
      await act(async () => {
        await hook.go(true);
      });
      assert.equal(hook.error, MSG);
      await act(async () => {
        root.unmount();
      });
    });

    it(`useShortDialogue (Write its dialogue) stops on ${label} scenes and allows a second press`, async () => {
      seed(damaged);
      let hook!: ReturnType<typeof useShortDialogue>;
      function Probe() {
        hook = useShortDialogue({ character: mia });
        return null;
      }
      const root = createRoot(makeNode('div', doc) as never);
      await act(async () => {
        root.render(React.createElement(Probe));
      });
      await act(async () => {
        await hook.write('A quiet morning');
      });
      assert.equal(hook.writing, null, 'must not stay busy');
      assert.equal(hook.note, MSG);
      assert.deepEqual(loadSettingsCache().tools.scene?.scenes, damaged);
      assert.deepEqual(navCalls, []);
      assert.deepEqual(fetchPosts, []);
      assert.equal(normalizeSavedScripts(loadSettingsCache().tools.scene?.scripts).length, 0);

      // Second press works.
      await act(async () => {
        await hook.write('A quiet morning');
      });
      assert.equal(hook.writing, null);
      assert.equal(hook.note, MSG);
      await act(async () => {
        root.unmount();
      });
    });

    it(`useDayOpenAsScene (Open as a Shot) stops on ${label} scenes and allows a second press`, async () => {
      seed(damaged, true);
      const errors: Array<string | null> = [];
      let open!: ReturnType<typeof useDayOpenAsScene>;
      function Probe() {
        open = useDayOpenAsScene({
          character: mia,
          toolSettings: loadSettingsCache().tools.day as never,
          slots: [sampleSlot] as never,
          stills: [],
          setError: msg => errors.push(msg),
        });
        return null;
      }
      const root = createRoot(makeNode('div', doc) as never);
      await act(async () => {
        root.render(React.createElement(Probe));
      });
      fetchPosts.length = 0;
      await act(async () => {
        await open?.('morning');
      });
      assert.ok(errors.includes(MSG), `expected MSG in errors, got ${JSON.stringify(errors)}`);
      assert.deepEqual(loadSettingsCache().tools.scene?.scenes, damaged);
      assert.deepEqual(navCalls, []);
      assert.deepEqual(fetchPosts, []);

      // Second press works (not left busy).
      errors.length = 0;
      await act(async () => {
        await open?.('morning');
      });
      assert.ok(errors.includes(MSG));
      await act(async () => {
        root.unmount();
      });
    });

    it(`useDayOpenAsScene (Open as a Shot), a Short with no script, stops on ${label} scenes`, async () => {
      seed(damaged);
      const { errors, press } = await openAsShot();
      const before = JSON.stringify(loadSettingsCache().tools.scene);
      // Twice: the first press doesn't leave it busy.
      await press();
      await press();
      assert.deepEqual(errors, [MSG, MSG]);
      assert.equal(JSON.stringify(loadSettingsCache().tools.scene), before);
      assert.deepEqual(navCalls, []);
    });
  }

  it('useDayOpenAsScene, a Short with no script and good Shots: the new Shot is saved beside them and opens', async () => {
    const { createScene } = await import('@/lib/day/scenes');
    const had = createScene({ castId: 'mia', id: 'had', name: 'Had', slot: sampleSlot, now: 1 } as never);
    seed([had]);
    const { errors, press } = await openAsShot();
    await press();
    assert.deepEqual(errors, []);
    const stored = loadSettingsCache().tools.scene?.scenes as { id: string }[];
    assert.equal(stored.length, 2);
    assert.equal(stored.some(scene => scene.id === 'had'), true);
    assert.deepEqual(navCalls, ['push:/scene']);
  });

  async function openAsShot() {
    const errors: Array<string | null> = [];
    let open!: ReturnType<typeof useDayOpenAsScene>;
    function Probe() {
      open = useDayOpenAsScene({
        character: mia,
        toolSettings: loadSettingsCache().tools.day as never,
        slots: [sampleSlot] as never,
        stills: [],
        setError: msg => errors.push(msg),
      });
      return null;
    }
    const root = createRoot(makeNode('div', doc) as never);
    await act(async () => root.render(React.createElement(Probe)));
    return { errors, press: () => act(async () => void (await open?.('morning'))) };
  }
});
