/**
 * #1130 (Round 131): AppStatusLine mounts HeldBestAutoFlush in every variant, including phone's
 * `compact` variant (MobileStudioShell.tsx). Before Round 131, `if (variant === 'compact') return`
 * skipped HeldBestAutoFlush so phones never auto-flushed held Best jobs.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import React, { act } from 'react';

const flushCalls: Array<{ auto?: boolean }> = [];
const heldJob = {
  id: 'held-1',
  createdAt: 1,
  kind: 'generate' as const,
  qualityProfile: 'max' as const,
  label: 'held job',
  prompt: 'portrait',
  model: 'flux',
};

type FakeDomNode = EventTarget & {
  nodeType: number;
  nodeName: string;
  tagName: string;
  namespaceURI: string;
  ownerDocument: unknown;
  parentNode: unknown;
  childNodes: FakeDomNode[];
  style: Record<string, string>;
  dataset: Record<string, string>;
  className: string;
  nodeValue: string;
  textContent: string;
  firstChild: FakeDomNode | null;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  appendChild(child: FakeDomNode): FakeDomNode;
  insertBefore(child: FakeDomNode, ref: FakeDomNode | null): FakeDomNode;
  removeChild(child: FakeDomNode): FakeDomNode;
  contains(): boolean;
  getBoundingClientRect(): { width: number; height: number; top: number; left: number; right: number; bottom: number };
};

function makeNode(nodeName: string, doc: unknown): FakeDomNode {
  const attrs = new Map<string, string>();
  const children: FakeDomNode[] = [];
  const node: FakeDomNode = Object.assign(new EventTarget(), {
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
    firstChild: null as FakeDomNode | null,
    setAttribute(k: string, v: string) {
      attrs.set(k, String(v));
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
    appendChild(child: FakeDomNode) {
      child.parentNode = node;
      children.push(child);
      node.firstChild = children[0] ?? null;
      return child;
    },
    insertBefore(child: FakeDomNode, ref: FakeDomNode | null) {
      child.parentNode = node;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      node.firstChild = children[0] ?? null;
      return child;
    },
    removeChild(child: FakeDomNode) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      node.firstChild = children[0] ?? null;
      return child;
    },
    contains() {
      return false;
    },
    getBoundingClientRect() {
      return { width: 200, height: 32, top: 0, left: 0, right: 200, bottom: 32 };
    },
  });
  return node;
}

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;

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

const memStore = new Map<string, string>();
const memStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => void memStore.set(k, v),
  removeItem: (k: string) => void memStore.delete(k),
  clear: () => memStore.clear(),
  key: (i: number) => [...memStore.keys()][i] ?? null,
  get length() { return memStore.size; },
};
const view = Object.assign(new EventTarget(), {
  localStorage: memStorage,
  sessionStorage: memStorage,
  document: doc,
  window: null as unknown,
  navigator: globalThis.navigator,
  location: { pathname: '/film', search: '', hash: '', href: 'http://localhost/film' },
  HTMLIFrameElement: class {},
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout,
  getComputedStyle: () => ({ getPropertyValue: () => '', paddingLeft: '0px', paddingRight: '0px' }),
});
view.window = view;
doc.defaultView = view;

Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: view.getComputedStyle });
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: view.ResizeObserver,
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

mock.module('next/link', {
  defaultExport: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [k: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
});

mock.module('next/navigation', {
  namedExports: {
    usePathname: () => '/film',
  },
});

mock.module('@/lib/storage/shared-health-poll', {
  namedExports: {
    refreshSharedHealth: async () => undefined,
    subscribeSharedHealth: (cb: (data: unknown) => void) => {
      cb({ comfyui: { ok: true, queuePending: 0, queueRunning: 0 } });
      return () => undefined;
    },
  },
});

mock.module('@/hooks/useSystemTrayState', {
  namedExports: {
    useSystemTrayState: () => ({
      activeGalleryJobs: [],
      clipJobs: [],
      heldJobs: [heldJob],
      queueHealth: { ok: true, queuePending: 0, queueRunning: 0 },
      serverJobs: [],
      totalActiveCount: 0,
      serverActiveCount: 0,
    }),
  },
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => [],
  },
});

mock.module('@/lib/queue/flush-held-best', {
  namedExports: {
    flushHeldBestJobs: async (_jobs?: unknown, options?: { auto?: boolean }) => {
      flushCalls.push({ auto: options?.auto });
      return {
        flushed: 0,
        dropped: 0,
        failed: 0,
        heldAgain: false,
        skipped: false,
        error: null,
        message: '',
      };
    },
  },
});

mock.module('@/lib/app/system-tray-panel', {
  namedExports: {
    openSystemTrayPanel: () => undefined,
    systemTrayPanelCanOpen: () => false,
  },
});

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: () => undefined,
  },
});

describe('AppStatusLine mounts HeldBestAutoFlush in every variant (#1130)', async () => {
  const { createRoot } = await import('react-dom/client');
  const { default: AppStatusLine } = await import('./AppStatusLine');

  beforeEach(() => {
    flushCalls.length = 0;
  });

  after(() => {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: origAct });
  });

  const cases: Array<{ name: string; props: React.ComponentProps<typeof AppStatusLine> }> = [
    { name: 'header (AppNav)', props: {} },
    { name: 'sidebar (AppNavSidebarFooter)', props: { variant: 'sidebar' } },
    { name: 'phoneCompact (PlayKioskShell)', props: { phoneCompact: true } },
    { name: 'compact (MobileStudioShell)', props: { variant: 'compact', queueHref: '/m/queue' } },
  ];

  for (const tc of cases) {
    it(`${tc.name} triggers auto-flush when idle with a held job`, async () => {
      const container = makeNode('div', doc);
      const root = createRoot(container as never);
      await act(async () => {
        root.render(React.createElement(AppStatusLine, tc.props));
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      assert.equal(
        flushCalls.length,
        1,
        `expected ${tc.name} to call flushHeldBestJobs once when idle`
      );
      assert.equal(flushCalls[0]?.auto, true);
      await act(async () => {
        root.unmount();
      });
    });
  }
});
