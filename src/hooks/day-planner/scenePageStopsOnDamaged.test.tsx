/**
 * #782 (Round 147): When cache.scenes is not a list (a text string or an object),
 * useScenePage stops before writing the cleaned list over it, leaves storage untouched,
 * and shows the message in `note` (on both desk and phone).
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { savedShotsOf, type SceneToolCache } from '@/lib/day/scenes';
import { loadSettingsCache, saveToolSettings } from '@/lib/settings/cache';
import { useScenePage } from './useScenePage';

const MSG = 'The saved Shots can’t be read, so nothing was saved over them.';

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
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
  defaultView: null as unknown,
  window: null as unknown,
  localStorage: storage,
  sessionStorage: storage,
  location: { pathname: '/scene', search: '', hash: '', href: 'http://localhost/scene' },
  navigator: globalThis.navigator,
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms).unref(),
  clearTimeout,
  HTMLIFrameElement: class {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
view.window = view;
(doc as unknown as { defaultView: unknown }).defaultView = view;

describe('useScenePage stops on damaged non-list Shots (#782 Round 147)', () => {
  beforeEach(() => {
    mem.clear();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  });

  after(() => {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: origAct });
  });

  it('savedShotsOf accepts undefined, null, and arrays; throws for text and object', () => {
    assert.deepEqual(savedShotsOf(undefined), []);
    assert.deepEqual(savedShotsOf(null), []);
    assert.deepEqual(savedShotsOf([]), []);
    assert.throws(() => savedShotsOf('not a list'), { message: MSG });
    assert.throws(() => savedShotsOf({ a: 1 }), { message: MSG });
  });

  for (const from of ['shot', 'phone'] as const) {
    for (const [label, damaged] of [
      ['text', 'oops-not-a-list'],
      ['object', { broken: true }],
    ] as const) {
      it(`${from}: addScene leaves ${label} scenes unchanged and shows the message`, async () => {
        saveToolSettings('scene', { scenes: damaged } as unknown as SceneToolCache);
        const writes: unknown[] = [];
        let page!: ReturnType<typeof useScenePage>;

        function Probe() {
          page = useScenePage(
            {
              mounted: true,
              shared: { activeCharacterId: 'mia' },
              toolSettings: { scenes: damaged } as unknown as SceneToolCache,
              updateToolSettings: (patch: unknown) => {
                writes.push(patch);
              },
              stillsRef: { current: [] },
              character: { id: 'mia', name: 'Mia' },
              stills: [],
              slots: [{ id: 's1', label: 'Slot 1' }],
            } as never,
            { from }
          );
          return null;
        }

        const root = createRoot(makeNode('div', doc) as never);
        await act(async () => {
          root.render(React.createElement(Probe));
        });
        await act(async () => {
          page.newScene();
        });
        assert.equal(writes.length, 0, 'must not write over damaged scenes');
        assert.deepEqual(loadSettingsCache().tools.scene?.scenes, damaged);
        assert.equal(page.note, MSG);

        let made: string | null = 'sentinel';
        await act(async () => {
          made = page.makeSceneFrom({
            name: 'Shot 1',
            slot: { id: 's1', label: 'Shot 1', location: '', timeOfDay: '', sceneHints: '' },
          } as never);
        });
        assert.equal(made, null, 'makeSceneFrom must return null on damaged scenes');
        assert.equal(writes.length, 0, 'makeSceneFrom must not write over damaged scenes');
        assert.equal(page.note, MSG);
        await act(async () => {
          root.unmount();
        });
      });
    }
  }
});
