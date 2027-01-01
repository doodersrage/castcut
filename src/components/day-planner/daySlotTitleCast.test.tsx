/**
 * The moment Title field in DaySlotEditor belongs to one Cast's moment: switching Cast (e.g. Back)
 * while the cursor is still in the field never writes Cast A's title onto Cast B's moment, and
 * keeps what was typed on Cast A's parked moment (if Cast A still exists).
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { createBlankCharacter, saveCharacters } from '@/lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE } from '@/lib/play/settings';
import { loadSettingsCache, loadToolSettings, saveSharedSettings, saveToolSettings } from '@/lib/settings/cache';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';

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
  options: FakeNode[] = [];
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

let DaySlotEditor: typeof import('./DaySlotEditor').default;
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
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    clearTimeout,
  });
  Object.assign(doc, { defaultView: view });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  ({ createRoot } = await import('react-dom/client'));
  DaySlotEditor = (await import('./DaySlotEditor')).default;
});

async function unmount() {
  const prev = root;
  root = null;
  if (prev) await act(async () => prev.unmount());
}

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
});
afterEach(unmount);
after(unmount);

function editorProps(
  character: ReturnType<typeof createBlankCharacter>,
  label: string,
  updates: Array<{ slotId: string; patch: Record<string, unknown> }>
) {
  const slot = { id: 'morning', label, location: 'room', sceneHints: 'hello', timeOfDay: 'morning' };
  return {
    slot,
    slots: [slot],
    stills: [],
    character,
    busy: false,
    queueBlocked: false,
    dayMood: 'calm',
    intimateEnabled: false,
    allowCompanions: false,
    withTime: true,
    clothingSummary: 'None',
    renderClothingPicker: () => null,
    updateSlot: (slotId: string, patch: Record<string, unknown>) => {
      updates.push({ slotId, patch });
    },
    onRedoSameSeed: () => {},
    onKeepOldTake: () => {},
    onKeepNewTake: () => {},
  } as never;
}

describe('DaySlotEditor title field stays with its Cast', () => {
  it('never writes Cast A’s typed title onto Cast B’s moment on Back while focused', async () => {
    const a = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const b = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    saveCharacters([a, b]);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: a.id });
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      stillsCharacterId: b.id,
      slots: [{ id: 'morning', label: 'Bea Morning', location: 'hall', sceneHints: '' }],
      parkedDays: {
        [a.id]: {
          at: Date.now(),
          slots: [{ id: 'morning', label: 'Alice Morning', location: 'kitchen', sceneHints: '' }],
        },
      },
    } as never);

    const updatesA: Array<{ slotId: string; patch: Record<string, unknown> }> = [];
    const updatesB: Array<{ slotId: string; patch: Record<string, unknown> }> = [];

    container = new FakeNode('DIV', document);
    root = createRoot(container as never);
    await act(async () =>
      root!.render(createElement(DaySlotEditor, editorProps(a, 'Alice Morning', updatesA)))
    );

    const inputA = findByTestId(container, 'day-slot-title')!;
    assert.ok(inputA, 'title input rendered');
    await act(async () => {
      inputA.value = 'Alice Secret Title';
      propsOf(inputA)?.onChange?.({ target: { value: 'Alice Secret Title' } });
    });

    // Simulate Back: switch to Cast B (same slot.id = 'morning') while cursor is still in field.
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: b.id });
    await act(async () =>
      root!.render(createElement(DaySlotEditor, editorProps(b, 'Bea Morning', updatesB)))
    );

    const inputB = findByTestId(container, 'day-slot-title')!;
    assert.ok(inputB, 'title input rendered for B');
    assert.notEqual(inputB, inputA, 'input remounted with Cast-scoped key');
    assert.deepEqual(updatesB, []);

    // Even if blur fires late, B must never receive A's title.
    await act(async () => {
      propsOf(inputA)?.onBlur?.({ target: { value: 'Alice Secret Title' } });
    });
    assert.deepEqual(updatesB, []);

    // A's parked moment received A's typed title.
    const parkedA = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).parkedDays?.[a.id];
    assert.equal(parkedA?.slots?.[0]?.label, 'Alice Secret Title');
  });

  it('blur after Cast changed and before redraw keeps the title on the first Cast’s moment', async () => {
    const a = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const b = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    saveCharacters([a, b]);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: a.id });
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      stillsCharacterId: b.id,
      slots: [{ id: 'morning', label: 'Bea Morning', location: 'hall', sceneHints: '' }],
      parkedDays: {
        [a.id]: {
          at: Date.now(),
          slots: [{ id: 'morning', label: 'Alice Morning', location: 'kitchen', sceneHints: '' }],
        },
      },
    } as never);

    const updatesA: Array<{ slotId: string; patch: Record<string, unknown> }> = [];
    const updatesB: Array<{ slotId: string; patch: Record<string, unknown> }> = [];

    container = new FakeNode('DIV', document);
    root = createRoot(container as never);
    await act(async () =>
      root!.render(createElement(DaySlotEditor, editorProps(a, 'Alice Morning', updatesA)))
    );

    const inputA = findByTestId(container, 'day-slot-title')!;
    await act(async () => {
      inputA.value = 'Before Redraw Title';
      propsOf(inputA)?.onChange?.({ target: { value: 'Before Redraw Title' } });
    });

    // Active Cast changed in storage, blur fires BEFORE React redraws for Cast B.
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: b.id });
    await act(async () => {
      propsOf(inputA)?.onBlur?.({ target: { value: 'Before Redraw Title' } });
    });
    assert.deepEqual(updatesA, []);

    // Now React redraws for Cast B, unmounting A's input (cleanup saves to A's parked moment).
    await act(async () =>
      root!.render(createElement(DaySlotEditor, editorProps(b, 'Bea Morning', updatesB)))
    );
    assert.deepEqual(updatesB, []);
    const parkedA = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).parkedDays?.[a.id];
    assert.equal(parkedA?.slots?.[0]?.label, 'Before Redraw Title');
  });
});
