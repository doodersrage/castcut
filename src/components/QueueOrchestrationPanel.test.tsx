/**
 * Runs QueueOrchestrationPanel's own "Flush held Best" flow (#959):
 * - A waiting upscale whose Gallery entry is gone is removed, reported in a system-tray notice
 *   and in the panel's status line.
 * - A waiting upscale whose Gallery entry is present is sent.
 * - A second flush that drops 2 more waiting jobs keeps both numbers readable in the tray.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, type ReactNode } from 'react';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
} from '@/lib/app/system-tray-messages';
import {
  clearHeldMaxJobs,
  listHeldMaxJobs,
  replaceHeldMaxJobs,
} from '@/lib/queue/held-max-queue';

const sentIds: string[] = [];
let galleryEntries: Array<{ id: string; status: string; promptId: string }> = [];

mock.module('@/components/ui/Button', {
  namedExports: {
    Button: (p: { children?: ReactNode; onClick?: () => void }) =>
      createElement('button', { onClick: p.onClick }, p.children),
    ButtonLink: (p: { children?: ReactNode }) => createElement('a', null, p.children),
  },
});
mock.module('@/components/ui/clickables', {
  namedExports: {
    DangerAction: (p: { children?: ReactNode; onClick?: () => void }) =>
      createElement('button', { onClick: p.onClick }, p.children),
    StepButton: (p: { children?: ReactNode; onClick?: () => void }) =>
      createElement('button', { onClick: p.onClick }, p.children),
  },
});
mock.module('@/components/ui/confirm-loss', {
  namedExports: { loseWithUndo: async () => undefined },
});
mock.module('@/components/ui/Field', {
  namedExports: {
    ChipButton: (p: { children?: ReactNode; onClick?: () => void }) =>
      createElement('button', { onClick: p.onClick }, p.children),
  },
});
mock.module('@/components/ui/ToolPageShell', {
  namedExports: {
    StatCard: () => null,
    ToolActionRow: (p: { children?: ReactNode }) => createElement('div', null, p.children),
  },
});
mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    COMFYUI_GALLERY_UPDATED_EVENT: 'gallery-updated',
    loadComfyGallery: () => galleryEntries,
  },
});
mock.module('@/lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});
mock.module('@/lib/comfyui/requeue', {
  namedExports: {
    requeueUpscaleFromGalleryEntry: async (entry: { id: string }) => {
      sentIds.push(entry.id);
      return { ok: true, held: false };
    },
    requeueMoireCleanFromGalleryEntry: async (entry: { id: string }) => {
      sentIds.push(entry.id);
      return { ok: true, held: false };
    },
    requeueRefineFromGalleryEntry: async (entry: { id: string }) => {
      sentIds.push(entry.id);
      return { ok: true, held: false };
    },
  },
});
mock.module('@/lib/storage/shared-health-poll', {
  namedExports: {
    refreshSharedHealth: async () => undefined,
    subscribeSharedHealth: () => () => undefined,
  },
});
mock.module('@/lib/settings/cache', {
  namedExports: {
    loadSettingsCache: () => ({ shared: { holdMaxUntilIdle: true } }),
    saveSharedSettings: () => undefined,
  },
});

interface FakeNode extends EventTarget {
  nodeType: number;
  nodeName: string;
  tagName: string;
  namespaceURI: string;
  ownerDocument: FakeDoc;
  parentNode: FakeNode | null;
  childNodes: FakeNode[];
  nodeValue: string | null;
  textContent: string;
  props: Record<string, unknown>;
  style: Record<string, string>;
  appendChild: (child: FakeNode) => FakeNode;
  insertBefore: (child: FakeNode, ref: FakeNode | null) => FakeNode;
  removeChild: (child: FakeNode) => FakeNode;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
}
interface FakeDoc extends EventTarget {
  nodeType: number;
  nodeName: string;
  defaultView: unknown;
  activeElement: FakeNode | null;
  createElement: (tag: string) => FakeNode;
  createElementNS: (_ns: string, tag: string) => FakeNode;
  createTextNode: (text: string) => FakeNode;
}

function makeNode(doc: FakeDoc, tag: string, nodeType = 1, nodeValue: string | null = null): FakeNode {
  const node = Object.assign(new EventTarget(), {
    nodeType,
    nodeName: nodeType === 3 ? '#text' : tag.toUpperCase(),
    tagName: nodeType === 3 ? '' : tag.toUpperCase(),
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc,
    parentNode: null as FakeNode | null,
    childNodes: [] as FakeNode[],
    nodeValue,
    textContent: '',
    props: {} as Record<string, unknown>,
    style: {} as Record<string, string>,
    appendChild(child: FakeNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      node.childNodes.push(child);
      return child;
    },
    insertBefore(child: FakeNode, ref: FakeNode | null) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      const idx = ref ? node.childNodes.indexOf(ref) : -1;
      if (idx >= 0) node.childNodes.splice(idx, 0, child);
      else node.childNodes.push(child);
      return child;
    },
    removeChild(child: FakeNode) {
      const idx = node.childNodes.indexOf(child);
      if (idx >= 0) node.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    setAttribute(k: string, v: string) {
      node.props[k] = v;
    },
    removeAttribute(k: string) {
      delete node.props[k];
    },
  });
  return node;
}

function textOf(node: FakeNode): string {
  if (node.nodeType === 3) return node.nodeValue ?? '';
  if (node.childNodes.length === 0) return node.textContent ?? '';
  return node.childNodes.map(textOf).join('');
}

function findButton(node: FakeNode, label: string): FakeNode | null {
  if (node.tagName === 'BUTTON' && textOf(node).trim() === label) return node;
  for (const child of node.childNodes) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

function reactOnClick(node: FakeNode): (() => void) | undefined {
  for (const key of Object.keys(node)) {
    if (key.startsWith('__reactProps$')) {
      const p = (node as unknown as Record<string, { onClick?: () => void }>)[key];
      if (typeof p?.onClick === 'function') return p.onClick;
    }
  }
  return undefined;
}

let createRoot: typeof import('react-dom/client').createRoot;
let QueueOrchestrationPanel: typeof import('./QueueOrchestrationPanel').default;
let fakeDoc: FakeDoc;

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const win = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/queue', search: '', hash: '', href: 'http://castcut.test/queue' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => undefined,
  });
  fakeDoc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: win,
    activeElement: null as FakeNode | null,
    createElement: (tag: string) => makeNode(fakeDoc, tag),
    createElementNS: (_ns: string, tag: string) => makeNode(fakeDoc, tag),
    createTextNode: (text: string) => makeNode(fakeDoc, '#text', 3, text),
  });
  Object.assign(globalThis, {
    window: win,
    document: fakeDoc,
    localStorage: storage,
    sessionStorage: storage,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLIFrameElement: class {},
  });
  ({ createRoot } = await import('react-dom/client'));
  ({ default: QueueOrchestrationPanel } = await import('./QueueOrchestrationPanel'));
});

beforeEach(() => {
  sentIds.length = 0;
  galleryEntries = [];
  clearHeldMaxJobs();
  clearSystemTrayMessages();
});

describe('QueueOrchestrationPanel flush (#959)', () => {
  it('reports dropped waiting upscales in a notice and status line, sends surviving ones, and keeps both drop counts readable across flushes', async () => {
    galleryEntries = [{ id: 'entry-there', status: 'completed', promptId: 'p-1' }];
    replaceHeldMaxJobs([
      { id: 'held-gone', createdAt: 1, kind: 'upscale', entryId: 'entry-gone', qualityProfile: 'max', label: 'Gone' },
      { id: 'held-there', createdAt: 2, kind: 'upscale', entryId: 'entry-there', qualityProfile: 'max', label: 'There' },
    ]);

    const container = makeNode(fakeDoc, 'div');
    const root = createRoot(container as never);
    await act(async () => {
      root.render(createElement(QueueOrchestrationPanel));
    });

    const flushBtn = findButton(container, 'Flush held Best');
    assert.ok(flushBtn, 'Flush held Best button rendered');
    const onClick = reactOnClick(flushBtn);
    assert.ok(onClick, 'button has onClick handler');

    await act(async () => {
      onClick();
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    assert.deepEqual(sentIds, ['entry-there'], 'surviving entry was sent');
    assert.equal(listHeldMaxJobs().length, 0, 'both held jobs were cleared');
    const firstNotices = getSystemTrayMessages().map(m => m.text);
    assert.ok(
      firstNotices.some(t => t.includes('1 waiting job was removed because the Gallery entry is no longer there.')),
      `expected 1-dropped notice, got: ${JSON.stringify(firstNotices)}`
    );
    assert.match(
      textOf(container),
      /Flushed 1 held Best job\(s\)\. 1 waiting job was removed because the Gallery entry is no longer there\./,
      'status line reports both flushed and dropped counts'
    );

    // Second flush drops 2 more waiting jobs: both drop counts (1 and 2) remain readable in the tray.
    await act(async () => {
      replaceHeldMaxJobs([
        { id: 'held-a', createdAt: 3, kind: 'refine', entryId: 'missing-a', qualityProfile: 'max', label: 'Missing A' },
        { id: 'held-b', createdAt: 4, kind: 'moire', entryId: 'missing-b', qualityProfile: 'max', label: 'Missing B' },
      ]);
    });
    const flushBtn2 = findButton(container, 'Flush held Best');
    assert.ok(flushBtn2);
    await act(async () => {
      reactOnClick(flushBtn2)!();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    const afterSecond = getSystemTrayMessages().map(m => m.text);
    assert.ok(
      afterSecond.some(t => t.includes('1 waiting job was removed')),
      `first drop count must stay readable: ${JSON.stringify(afterSecond)}`
    );
    assert.ok(
      afterSecond.some(t => t.includes('2 waiting jobs were removed')),
      `second drop count must be readable: ${JSON.stringify(afterSecond)}`
    );

    await act(async () => root.unmount());
  });
});
