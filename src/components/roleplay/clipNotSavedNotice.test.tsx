/**
 * Rendered notice proof for #956: when saving a finished Story clip to the Gallery fails
 * (on desktop or phone), sceneTakeNotSaved pushes a warning notice with a "Save to the Gallery"
 * button rendered by TrayNotice; pressing it retries saving, keeps the notice if it fails again,
 * and dismisses it with "Saved. It's in the Gallery." once the clip is in the Gallery.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  clearSystemTrayMessages,
  getSystemTrayMessages,
  subscribeSystemTrayMessages,
} from '@/lib/app/system-tray-messages';
import { loadComfyGallery, saveComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { sceneTakeNotSaved } from '@/lib/story/scene-take-notices';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';

class FakeNode extends EventTarget {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, unknown> = {};
  style = { setProperty() {} };
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  nodeValue = '';
  constructor(
    public nodeName: string,
    public ownerDocument: unknown
  ) {
    super();
  }
  get tagName() {
    return this.nodeName;
  }
  get textContent(): string {
    return this.nodeValue + this.childNodes.map(c => c.textContent).join('');
  }
  set textContent(text: string) {
    this.childNodes = [];
    this.nodeValue = text;
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  insertBefore(child: FakeNode, next: FakeNode | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  appendChild(child: FakeNode) {
    return this.insertBefore(child, null);
  }
  removeChild(child: FakeNode) {
    this.childNodes = this.childNodes.filter(o => o !== child);
    child.parentNode = null;
    return child;
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  contains() {
    return false;
  }
}

type Props = Record<string, unknown> & { onClick?: () => void };
const propsOf = (node: FakeNode): Props | null => {
  const key = Object.keys(node).find(k => k.startsWith('__reactProps$'));
  return key ? ((node as unknown as Record<string, Props>)[key] ?? null) : null;
};

function findButton(node: FakeNode, label: string): FakeNode | null {
  if (node.nodeName === 'BUTTON' && node.textContent.trim() === label) return node;
  for (const child of node.childNodes) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

let TrayNotice: typeof import('@/components/system-tray/TrayNotice').TrayNotice;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root | null = null;
let container: FakeNode;

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

before(async () => {
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: (tag: string) => new FakeNode(tag.toUpperCase(), doc),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag.toUpperCase(), doc),
    createTextNode: (text: string) => {
      const n = new FakeNode('#text', doc);
      n.nodeType = 3;
      n.nodeValue = text;
      return n;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    innerWidth: 1440,
    location: { pathname: '/story', search: '', href: 'http://localhost/story' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    clearTimeout,
  });
  Object.assign(doc, { defaultView: view });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  ({ TrayNotice } = await import('@/components/system-tray/TrayNotice'));
});

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
  clearSystemTrayMessages();
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('Story clip not saved notice on desktop and phone (#956)', () => {
  for (const [label, width] of [
    ['desktop (1440 px)', 1440],
    ['phone (390 px)', 390],
  ] as const) {
    it(`${label}: shows notice, retries Save to the Gallery, and clears once saved`, async () => {
      (window as unknown as { innerWidth: number }).innerWidth = width;
      let attempt = 0;
      const saveAgain = async () => {
        attempt += 1;
        if (attempt === 1) return undefined;
        const promptId = 'saved-clip-1';
        saveComfyGallery([
          ...loadComfyGallery(),
          {
            id: promptId,
            promptId,
            prompt: 'clip',
            model: 'wan',
            status: 'completed',
            outputs: [{ url: '/api/comfyui/view?filename=clip.mp4&type=output', kind: 'video' }],
            createdAt: Date.now(),
          } as never,
        ]);
        return promptId;
      };

      const lostText = sceneTakeNotSaved({
        title: 'The letter',
        kind: 'clip',
        what: 'the longer clip',
        saveAgain,
      });

      const renderTop = async () => {
        const msg = getSystemTrayMessages().find(m => m.text === lostText);
        if (!msg) {
          await act(async () => root!.render(null));
          return;
        }
        await act(async () =>
          root!.render(
            createElement(TrayNotice, {
              text: msg.text,
              tone: msg.tone ?? 'warning',
              buttons: msg.buttons,
              onDismiss: clearSystemTrayMessages,
            })
          )
        );
      };

      container = new FakeNode('DIV', document);
      root = createRoot(container as never);
      const stop = subscribeSystemTrayMessages(() => void renderTop());
      try {
        await renderTop();
        assert.match(container.textContent, /couldn't be saved to the Gallery/i);
        const btn = findButton(container, 'Save to the Gallery');
        assert.ok(btn, 'Save to the Gallery button rendered');

        // First retry fails: notice stays open and says it still couldn't be saved.
        await act(async () => {
          propsOf(btn)?.onClick?.();
          await new Promise(done => setTimeout(done, 20));
        });
        assert.equal(attempt, 1);
        assert.ok(getSystemTrayMessages().some(m => m.text === lostText));
        assert.ok(
          getSystemTrayMessages().some(m => /still couldn't be saved/i.test(m.text))
        );

        // Second retry succeeds: warning notice is dismissed and "Saved." appears.
        await act(async () => {
          propsOf(btn)?.onClick?.();
          await new Promise(done => setTimeout(done, 20));
        });
        assert.equal(attempt, 2);
        assert.equal(
          getSystemTrayMessages().some(m => m.text === lostText),
          false,
          'warning notice dismissed after saving'
        );
        assert.ok(
          getSystemTrayMessages().some(m => /Saved\. It's in the Gallery\./.test(m.text))
        );
      } finally {
        stop();
      }
    });
  }
});
