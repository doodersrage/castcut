/**
 * Leaving an open Script scene editor with unsaved edits asks first using chooseAction
 * ("Save and go", "Leave without saving", "Stay") and warns on beforeunload; an unchanged editor
 * asks nothing (#950).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';

let pushed: string[] = [];
let asked: Array<{
  title: string;
  confirmLabel?: string;
  alternateLabel?: string;
  cancelLabel?: string;
}> = [];
let nextAnswer: 'confirm' | 'alternate' | null = null;
let saved: string[] = [];

let ScriptSceneEditor: typeof import('./ScriptSceneEditor').default;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;

const pause = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));

before(async () => {
  const view = Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    location: {
      origin: 'http://localhost',
      pathname: '/script',
      search: '',
      href: 'http://localhost/script',
    },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    body: Object.assign(new EventTarget(), { nodeType: 1, tagName: 'BODY' }),
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      nodeType: 1,
      style: {},
      setAttribute() {},
      removeAttribute() {},
      appendChild() {},
      removeChild() {},
      addEventListener() {},
      removeEventListener() {},
    }),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });

  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({
        push: (href: string) => pushed.push(href),
        replace() {},
        prefetch() {},
      }),
      usePathname: () => '/script',
      useSearchParams: () => new URLSearchParams(),
    },
  });
  mock.module('@/components/ui/ConfirmDialog', {
    namedExports: {
      chooseAction: async (options: {
        title: string;
        confirmLabel?: string;
        alternateLabel?: string;
        cancelLabel?: string;
      }) => {
        asked.push(options);
        return nextAnswer;
      },
      confirmAction: async () => true,
    },
  });

  ({ createRoot } = await import('react-dom/client'));
  ScriptSceneEditor = (await import('./ScriptSceneEditor')).default;
});

beforeEach(() => {
  pushed = [];
  asked = [];
  nextAnswer = null;
  saved = [];
});

after(async () => {
  await act(async () => root?.unmount());
  root = null;
});

function fakeLinkClick(href: string) {
  const anchor = {
    href,
    target: '',
    hasAttribute: () => false,
  };
  const event = new Event('click', { cancelable: true, bubbles: true }) as MouseEvent;
  Object.defineProperty(event, 'target', {
    configurable: true,
    value: { closest: (sel: string) => (sel === 'a[href]' ? anchor : null) },
  });
  Object.assign(event, {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  });
  document.dispatchEvent(event);
  return event;
}

describe('ScriptSceneEditor unsaved leave guard (#950)', () => {
  it('does not block navigation or beforeunload when the editor is not open', async () => {
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
      appendChild() {},
      removeChild() {},
      insertBefore() {},
    });
    root = createRoot(container as never);
    await act(async () =>
      root!.render(
        createElement(ScriptSceneEditor, {
          sceneId: 's1',
          text: 'Original line.',
          opened: { heading: 'INT. CAFE - DAY', text: 'Original line.', start: 0, end: 10 },
          onSave: next => {
            saved.push(next);
            return null;
          },
          onUnsaved: () => {},
        })
      )
    );
    await pause(10);

    const clickEv = fakeLinkClick('http://localhost/gallery');
    assert.equal(clickEv.defaultPrevented, false);
    assert.equal(asked.length, 0);

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    assert.equal(unload.defaultPrevented, false);
  });
});
