/**
 * Leaving an open Script scene editor with unsaved edits asks first using chooseAction
 * ("Save and go", "Leave without saving", "Stay") and warns on beforeunload; an unchanged editor
 * and new-tab links ask nothing (#950).
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';

type Props = Record<string, unknown> & { [key: `on${string}`]: ((event: unknown) => void) | undefined };

class FakeNode extends EventTarget {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, unknown> = {};
  style = { setProperty() {} };
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  nodeValue = '';
  value = '';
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
  hasAttribute(name: string) {
    return name in this.attributes;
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
  focus() {}
}

function propsOf(node: FakeNode): Props | null {
  const key = Object.keys(node).find(k => k.startsWith('__reactProps$'));
  return key ? ((node as unknown as Record<string, Props>)[key] ?? null) : null;
}

function findByTestId(node: FakeNode, testId: string): FakeNode | null {
  if (node.getAttribute('data-testid') === testId) return node;
  for (const child of node.childNodes) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

let pushed: string[] = [];
let asked: Array<{
  title: string;
  confirmLabel?: string;
  alternateLabel?: string;
  cancelLabel?: string;
}> = [];
let pendingAnswer: PromiseWithResolvers<'confirm' | 'alternate' | null> | null = null;
let saved: string[] = [];
let refuseSave: { reason: string } | null = null;

let ScriptSceneEditor: typeof import('./ScriptSceneEditor').default;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root | null = null;
let container: FakeNode;

const pause = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));

function resetDom() {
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
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    location: {
      origin: 'http://localhost',
      pathname: '/script',
      search: '',
      href: 'http://localhost/script',
      assign: (href: string) => pushed.push(href),
    },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  Object.assign(doc, { defaultView: view });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
}

before(async () => {
  resetDom();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });

  mock.module('@/components/ui/ConfirmDialog', {
    namedExports: {
      chooseAction: async (options: {
        title: string;
        confirmLabel?: string;
        alternateLabel?: string;
        cancelLabel?: string;
      }) => {
        asked.push(options);
        pendingAnswer = Promise.withResolvers<'confirm' | 'alternate' | null>();
        return pendingAnswer.promise;
      },
      confirmAction: async () => true,
    },
  });

  ({ createRoot } = await import('react-dom/client'));
  ScriptSceneEditor = (await import('./ScriptSceneEditor')).default;
});

async function unmountEditor() {
  const prev = root;
  root = null;
  if (prev) {
    await act(async () => {
      prev.unmount();
    });
  }
}

after(unmountEditor);

async function mountEditor(sceneId: string) {
  await unmountEditor();
  resetDom();
  container = new FakeNode('DIV', document);
  root = createRoot(container as never);
  await act(async () =>
    root!.render(
      createElement(ScriptSceneEditor, {
        key: sceneId,
        sceneId,
        text: 'Original line.',
        opened: { heading: 'INT. CAFE - DAY', text: 'Original line.', alone: true },
        onSave: next => {
          if (refuseSave) return refuseSave;
          saved.push(next);
          return null;
        },
        onUnsaved: () => {},
      })
    )
  );
  await pause(10);
}

async function openAndType(sceneId: string, nextText?: string) {
  await mountEditor(sceneId);
  const editBtn = findByTestId(container, `script-scene-edit-${sceneId}`)!;
  assert.ok(editBtn, 'Edit this scene button present');
  await act(async () => {
    propsOf(editBtn)?.onClick?.({});
  });
  await pause(10);
  if (nextText !== undefined) {
    const area = findByTestId(container, 'script-scene-text')!;
    assert.ok(area, 'scene textarea present');
    await act(async () => {
      area.value = nextText;
      propsOf(area)?.onChange?.({ target: { value: nextText } });
    });
    await pause(10);
  }
}

function fakeLinkClick(href: string, target = '') {
  const anchor = { href, target, hasAttribute: () => false };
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
  beforeEach(() => {
    pushed = [];
    asked = [];
    pendingAnswer = null;
    saved = [];
    refuseSave = null;
  });
  afterEach(unmountEditor);

  it('1. dirty editor + link click asks with the scene name and holds navigation until answered', async () => {
    await openAndType('s1', 'Changed line.');
    const ev = fakeLinkClick('http://localhost/gallery');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(asked.length, 1);
    assert.match(asked[0]!.title, /INT\. CAFE - DAY/);
    assert.equal(asked[0]!.confirmLabel, 'Save and go');
    assert.equal(asked[0]!.alternateLabel, 'Leave without saving');
    assert.equal(asked[0]!.cancelLabel, 'Stay');
    assert.deepEqual(pushed, []);
    await act(async () => pendingAnswer!.resolve(null));
  });

  it('2. "Save and go" saves once then goes; if refused, stays with text and reason shown', async () => {
    await openAndType('s2a', 'Saved before leaving.');
    fakeLinkClick('http://localhost/gallery');
    await act(async () => pendingAnswer!.resolve('confirm'));
    await pause(10);
    assert.deepEqual(saved, ['Saved before leaving.']);
    assert.deepEqual(pushed, ['/gallery']);

    pushed = [];
    saved = [];
    refuseSave = { reason: 'Changed elsewhere.' };
    await openAndType('s2b', 'Refused draft.');
    fakeLinkClick('http://localhost/gallery');
    await act(async () => pendingAnswer!.resolve('confirm'));
    await pause(10);
    assert.deepEqual(saved, []);
    assert.deepEqual(pushed, []);
    const area = findByTestId(container, 'script-scene-text');
    assert.ok(area, 'editor stays open');
    const refused = findByTestId(container, 'script-scene-refused');
    assert.ok(refused, 'refusal notice shown');
    assert.match(refused.textContent, /Changed elsewhere\./);
  });

  it('3. "Leave without saving" goes without saving; "Stay" keeps editor and text', async () => {
    await openAndType('s3a', 'Discard me.');
    fakeLinkClick('http://localhost/gallery');
    await act(async () => pendingAnswer!.resolve('alternate'));
    await pause(10);
    assert.deepEqual(saved, []);
    assert.deepEqual(pushed, ['/gallery']);

    pushed = [];
    await openAndType('s3b', 'Keep me.');
    fakeLinkClick('http://localhost/gallery');
    await act(async () => pendingAnswer!.resolve(null));
    await pause(10);
    assert.deepEqual(saved, []);
    assert.deepEqual(pushed, []);
    assert.ok(findByTestId(container, 'script-scene-editor-s3b'), 'editor stays open');
  });

  it('3b. after "Save and go" or "Leave without saving", beforeunload from location.assign is not stopped', async () => {
    const unloadPrevented: boolean[] = [];
    const watchAssign = () => {
      const origAssign = window.location.assign;
      window.location.assign = (url: string) => {
        const ev = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(ev);
        unloadPrevented.push(ev.defaultPrevented);
        origAssign(url);
      };
    };

    await openAndType('s3c', 'Saved draft.');
    watchAssign();
    fakeLinkClick('http://localhost/gallery');
    await act(async () => pendingAnswer!.resolve('confirm'));
    await pause(10);

    await openAndType('s3d', 'Discarded draft.');
    watchAssign();
    fakeLinkClick('http://localhost/gallery');
    await act(async () => pendingAnswer!.resolve('alternate'));
    await pause(10);

    assert.deepEqual(unloadPrevented, [false, false]);
  });

  it('4. dirty editor stops beforeunload; opened unchanged asks nothing', async () => {
    await openAndType('s4a', 'Unsaved words.');
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    assert.equal(dirtyUnload.defaultPrevented, true);

    await openAndType('s4b');
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    assert.equal(cleanUnload.defaultPrevented, false);
    const cleanClick = fakeLinkClick('http://localhost/gallery');
    assert.equal(cleanClick.defaultPrevented, false);
    assert.equal(asked.length, 0);
  });

  it('5. a link opening in a new tab asks nothing', async () => {
    await openAndType('s5', 'Draft text.');
    const ev = fakeLinkClick('http://localhost/gallery', '_blank');
    assert.equal(ev.defaultPrevented, false);
    assert.equal(asked.length, 0);
    assert.deepEqual(pushed, []);
  });
});
