/**
 * #881 (Round 143): Tests that MobileDayTool (mounted at 390 px wide on /m/day?tomorrow=1)
 * runs the shared useDayPlannerToolOrchestration hook which reads ?tomorrow=1 once, strips it
 * from the address via history.replaceState, and does not re-trigger on re-render.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import React, { act } from 'react';

type FakeNode = EventTarget & {
  nodeType: number;
  nodeName: string;
  tagName: string;
  namespaceURI: string;
  ownerDocument: unknown;
  parentNode: unknown;
  childNodes: FakeNode[];
  style: Record<string, string>;
  dataset: Record<string, string>;
  className: string;
  nodeValue: string;
  textContent: string;
  firstChild: FakeNode | null;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  appendChild(child: FakeNode): FakeNode;
  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode;
  removeChild(child: FakeNode): FakeNode;
  contains(): boolean;
};

function makeNode(nodeName: string, doc: unknown): FakeNode {
  const attrs = new Map<string, string>();
  const children: FakeNode[] = [];
  const node: FakeNode = Object.assign(new EventTarget(), {
    nodeType: nodeName === '#text' ? 3 : 1,
    nodeName: nodeName.toUpperCase(),
    tagName: nodeName.toUpperCase(),
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc,
    parentNode: null as unknown,
    childNodes: children,
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    className: '',
    nodeValue: '',
    textContent: '',
    firstChild: null as FakeNode | null,
    setAttribute(k: string, v: string) {
      attrs.set(k, String(v));
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
    appendChild(child: FakeNode) {
      child.parentNode = node;
      children.push(child);
      node.firstChild = children[0] ?? null;
      return child;
    },
    insertBefore(child: FakeNode, ref: FakeNode | null) {
      child.parentNode = node;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      node.firstChild = children[0] ?? null;
      return child;
    },
    removeChild(child: FakeNode) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      node.firstChild = children[0] ?? null;
      return child;
    },
    contains() {
      return false;
    },
  });
  return node;
}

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

const replacedUrls: string[] = [];
const doc = Object.assign(new EventTarget(), {
  nodeType: 9,
  nodeName: '#document',
  defaultView: null as unknown,
  activeElement: null,
  visibilityState: 'visible',
  querySelector: () => null,
  documentElement: null as unknown,
  body: null as unknown,
  createElement(tag: string) {
    return makeNode(tag, doc);
  },
  createElementNS(_ns: string, tag: string) {
    return makeNode(tag, doc);
  },
  createTextNode(text: string) {
    const n = makeNode('#text', doc);
    n.nodeValue = text;
    n.textContent = text;
    return n;
  },
  createComment() {
    const n = makeNode('#comment', doc);
    n.nodeType = 8;
    return n;
  },
});
doc.documentElement = makeNode('html', doc);
doc.body = makeNode('body', doc);

const loc = {
  pathname: '/m/day',
  search: '?tomorrow=1',
  hash: '',
  href: 'http://localhost/m/day?tomorrow=1',
  origin: 'http://localhost',
};

const view = Object.assign(new EventTarget(), {
  innerWidth: 390,
  innerHeight: 844,
  document: doc,
  window: null as unknown,
  navigator: globalThis.navigator,
  localStorage: storage,
  sessionStorage: storage,
  location: loc,
  history: {
    replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
      const next = String(url ?? '');
      replacedUrls.push(next);
      const parsed = new URL(next, 'http://localhost');
      loc.pathname = parsed.pathname;
      loc.search = parsed.search;
      loc.hash = parsed.hash;
      loc.href = parsed.href;
    },
    pushState: () => undefined,
  },
  HTMLIFrameElement: class {},
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  setTimeout,
  clearTimeout,
  setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms).unref(),
  clearInterval,
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
});
view.window = view;
doc.defaultView = view;

Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
Object.defineProperty(globalThis, 'getComputedStyle', {
  configurable: true,
  value: view.getComputedStyle,
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
globalThis.fetch = (async () => Response.json({ ok: true })) as typeof fetch;

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
    usePathname: () => '/m/day',
    useSearchParams: () => new URLSearchParams(loc.search),
  },
});

mock.module('@/components/mobile/MobileDayToolSections', {
  defaultExport: () => React.createElement('div', { 'data-testid': 'mobile-day-stub' }),
});

describe('MobileDayTool reads ?tomorrow=1 once at 390 px (#881)', async () => {
  const { createRoot } = await import('react-dom/client');
  const { createBlankCharacter, saveCharacters } = await import('@/lib/character/os');
  const { saveSharedSettings, saveToolSettings } = await import('@/lib/settings/cache');
  const { default: MobileDayTool } = await import('./MobileDayTool');

  beforeEach(() => {
    mem.clear();
    replacedUrls.length = 0;
    loc.pathname = '/m/day';
    loc.search = '?tomorrow=1';
    loc.hash = '';
    loc.href = 'http://localhost/m/day?tomorrow=1';
    view.innerWidth = 390;

    saveCharacters([{ ...createBlankCharacter('mia'), id: 'mia', name: 'Mia' }]);
    saveSharedSettings({ activeCharacterId: 'mia' } as never);
    saveToolSettings('day', {
      slots: [],
    } as never);
  });

  after(() => {
    globalThis.fetch = origFetch;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: origAct });
  });

  it('drops ?tomorrow=1 from /m/day once when mounted on a 390 px phone', async () => {
    const container = makeNode('div', doc);
    const root = createRoot(container as never);
    try {
      await act(async () => {
        root.render(React.createElement(MobileDayTool));
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60));
      });
      assert.equal(loc.search, '', 'expected ?tomorrow=1 to be removed from the phone address');
      assert.ok(replacedUrls.length >= 1, 'expected history.replaceState to strip tomorrow=1');
      assert.equal(
        replacedUrls.filter(url => url.includes('tomorrow=1')).length,
        0,
        'no replaced URL should keep tomorrow=1'
      );

      // Re-rendering does not trigger another strip/start cycle.
      const countAfterFirst = replacedUrls.length;
      await act(async () => {
        root.render(React.createElement(MobileDayTool));
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      assert.equal(replacedUrls.length, countAfterFirst);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
