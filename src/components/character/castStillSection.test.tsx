/**
 * Round 148: Real mounted tests for "Make a still" on Cast (PR 1 of PLAN-character-into-cast.md).
 * No regex source-text assertions — mounts CastStillSection and CastStillBody directly.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import React, { act, useState } from 'react';
import { phoneViewRedirect } from '@/lib/app/phone-view';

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
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        node.dataset[key] = String(v);
      }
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

const clickNode = (node: FakeNode) => {
  const rec = node as unknown as Record<string, unknown>;
  const propsKey = Object.keys(rec).find(k => k.startsWith('__reactProps$'));
  const props = propsKey ? (rec[propsKey] as { onClick?: (e: unknown) => void }) : undefined;
  props?.onClick?.({ preventDefault() {}, stopPropagation() {} });
};

const textOf = (node: FakeNode): string =>
  node.nodeType === 3 ? node.nodeValue || node.textContent : node.textContent || node.childNodes.map(textOf).join('');

const findByTestId = (node: FakeNode, id: string): FakeNode | null => {
  if (node.getAttribute('data-testid') === id) return node;
  for (const child of node.childNodes) {
    const found = findByTestId(child, id);
    if (found) return found;
  }
  return null;
};

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;

const mem = new Map<string, string>();
const memStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
  },
};

const doc = Object.assign(new EventTarget(), {
  nodeType: 9,
  nodeName: '#document',
  defaultView: null as unknown,
  activeElement: null,
  visibilityState: 'visible',
  querySelector: () => null,
  documentElement: null as unknown,
  body: null as unknown,
  createElement: (tag: string) => makeNode(tag, doc),
  createElementNS: (_ns: string, tag: string) => makeNode(tag, doc),
  createTextNode: (text: string) => {
    const n = makeNode('#text', doc);
    n.nodeValue = text;
    n.textContent = text;
    return n;
  },
  createComment: () => {
    const n = makeNode('#comment', doc);
    n.nodeType = 8;
    return n;
  },
});
doc.documentElement = makeNode('html', doc);
doc.body = makeNode('body', doc);

const view = Object.assign(new EventTarget(), {
  localStorage: memStorage,
  sessionStorage: memStorage,
  document: doc,
  window: null as unknown,
  location: { pathname: '/characters', search: '', hash: '', href: 'http://localhost/characters' },
  navigator: globalThis.navigator,
  HTMLIFrameElement: class {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms).unref(),
  clearTimeout,
});
view.window = view;
doc.defaultView = view;

Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let mockShared: Record<string, unknown> = { activeCharacterId: 'mia' };
let mockToolSettings: Record<string, unknown> = {
  sceneMode: 'solo',
  hints: 'sunset portrait',
  hintSource: 'manual',
  batchCount: 5,
};
let mockSoloBatchCount = 2;
const queueCalls: Array<{ toolId: string; prompt: string }> = [];
let bodyMounts = 0;

mock.module('next/dynamic', {
  defaultExport: (loader: () => Promise<{ default: React.ComponentType<unknown> }>) => {
    const pathHint = loader.toString();
    if (pathHint.includes('CastStillBody')) {
      return function DynamicCastStillBody(props: Record<string, unknown>) {
        bodyMounts += 1;
        return React.createElement(CastStillBodyComp, props);
      };
    }
    return () => null;
  },
});

mock.module('@/hooks/useCharacterToolOrchestration', {
  namedExports: {
    useCharacterToolOrchestration: () => ({
      mounted: true,
      shared: mockShared,
      updateShared: (patch: Record<string, unknown>) => {
        mockShared = { ...mockShared, ...patch };
      },
      toolSettings: mockToolSettings,
      updateToolSettings: (patch: Record<string, unknown>) => {
        mockToolSettings = { ...mockToolSettings, ...patch };
      },
      sceneMode: mockToolSettings.sceneMode ?? 'solo',
      accent: 'violet',
      historySeedTool: 'character',
      hintSource: mockToolSettings.hintSource ?? 'manual',
      historySeedScope: 'same',
      portraitStyle: 'portrait',
      generate: async () => undefined,
      generateDisabledReason: '',
      rememberHints: () => undefined,
      soloBatchCount: mockSoloBatchCount,
      output: 'written prompt',
      setOutput: () => undefined,
      batchResults: [],
      setBatchResults: () => undefined,
      result: { comfyNode: 'CLIPTextEncode' },
      copied: false,
      actions: {
        preDiagnostics: [],
        comfyUiStatus: '',
        sendComfyUi: async (prompt: string) => {
          queueCalls.push({ toolId: 'character', prompt });
        },
        sendBatchComfyUi: async () => undefined,
        saveHistory: () => undefined,
        copyPromptPair: async () => undefined,
        exportSidecar: async () => undefined,
      },
      selectedModel: { comfyNode: 'CLIPTextEncode' },
      inferredSport: undefined,
      variationSeed: undefined,
      copyOutput: async () => undefined,
      exportBatch: () => undefined,
      batchPrompts: [],
      lockedWardrobeLabel: undefined,
      loading: false,
      error: null,
    }),
  },
});

mock.module('@/components/character/sections/CharacterToolPresetsSection', {
  namedExports: { CharacterToolPresetsSection: () => null },
});
mock.module('@/components/RegionalPromptBuilderPanel', { defaultExport: () => null });
mock.module('@/components/scene-tool/HistoryHintSeedPanel', {
  namedExports: { HistoryHintSeedPanel: () => null },
});
mock.module('@/components/scene-tool/ScenePromptResultPanel', {
  defaultExport: (props: { queueVariant?: string; onSendComfyUi?: () => void }) =>
    React.createElement(
      'button',
      {
        type: 'button',
        'data-testid': 'stub-queue-btn',
        'data-variant': props.queueVariant ?? 'primary',
        onClick: props.onSendComfyUi,
      },
      'Queue character'
    ),
});
mock.module('@/components/scene-tool/SceneToolSections', {
  namedExports: { VariationSliderField: () => null },
});
mock.module('@/components/shared-tool-controls/CharacterOsPicker', {
  defaultExport: (props: { onApply: (patch: Record<string, unknown>) => void }) =>
    React.createElement(
      'div',
      { 'data-testid': 'stub-os-picker' },
      React.createElement(
        'button',
        {
          type: 'button',
          'data-testid': 'pick-b',
          onClick: () =>
            props.onApply({
              activeCharacterId: 'bea',
              activeCharacterDescriptor: 'Bea desc',
              ipAdapterFaceUrl: '/bea.png',
            }),
        },
        'Bea'
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          'data-testid': 'pick-none',
          onClick: () =>
            props.onApply({
              activeCharacterId: undefined,
              activeCharacterDescriptor: undefined,
              ipAdapterFaceUrl: undefined,
            }),
        },
        'None'
      )
    ),
});
mock.module('@/components/ShotScaleControl', {
  namedExports: { SubjectShotScaleControl: () => null },
});
mock.module('@/lib/character/os', {
  namedExports: {
    loadCharacters: () => [
      { id: 'mia', name: 'Mia' },
      { id: 'bea', name: 'Bea' },
    ],
  },
});

let CastStillBodyComp: React.ComponentType<Record<string, unknown>>;
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

describe('CastStillSection & CastStillBody (Round 148)', async () => {
  const { createRoot } = await import('react-dom/client');
  CastStillBodyComp = (await import('./CastStillBody')).default as React.ComponentType<
    Record<string, unknown>
  >;
  const { default: CastStillSection } = await import('./CastStillSection');

  beforeEach(() => {
    mockShared = {
      activeCharacterId: 'mia',
      activeCharacterDescriptor: 'Mia desc',
      ipAdapterFaceUrl: '/mia.png',
    };
    mockToolSettings = {
      sceneMode: 'solo',
      hints: 'sunset portrait',
      hintSource: 'manual',
      batchCount: 5,
    };
    mockSoloBatchCount = 2;
    queueCalls.length = 0;
    bodyMounts = 0;
  });

  after(() => {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: origAct });
  });

  it('starts closed, stays mounted across tab switches (active true -> false -> true)', async () => {
    let setActive!: (v: boolean) => void;
    function Host() {
      const [active, _setActive] = useState(true);
      setActive = _setActive;
      return React.createElement(CastStillSection, { castId: 'mia', castName: 'Mia', active });
    }
    const container = makeNode('div', doc);
    const root = createRoot(container as never);
    await act(async () => {
      root.render(React.createElement(Host));
    });
    assert.equal(findByTestId(container, 'cast-still-body'), null);
    assert.equal(bodyMounts, 0);

    await act(async () => {
      clickNode(findByTestId(container, 'cast-still-toggle')!);
    });
    assert.ok(findByTestId(container, 'cast-still-body'));

    await act(async () => {
      setActive(false);
    });
    assert.ok(findByTestId(container, 'cast-still-body'));
    assert.equal(findByTestId(container, 'cast-still-section')?.getAttribute('class'), 'hidden');

    await act(async () => {
      setActive(true);
    });
    assert.ok(findByTestId(container, 'cast-still-body'));
    assert.notEqual(findByTestId(container, 'cast-still-section')?.getAttribute('class'), 'hidden');
    await act(async () => {
      root.unmount();
    });
  });

  it('picker (CharacterOsPicker) updates descriptor/face on B and clears all on None', async () => {
    const container = makeNode('div', doc);
    const root = createRoot(container as never);
    await act(async () => {
      root.render(React.createElement(CastStillBodyComp, { castPicker: true }));
    });
    await act(async () => {
      clickNode(findByTestId(container, 'pick-b')!);
    });
    assert.equal(mockShared.activeCharacterId, 'bea');
    assert.equal(mockShared.activeCharacterDescriptor, 'Bea desc');
    assert.equal(mockShared.ipAdapterFaceUrl, '/bea.png');

    await act(async () => {
      clickNode(findByTestId(container, 'pick-none')!);
    });
    assert.equal(mockShared.activeCharacterId, undefined);
    assert.equal(mockShared.activeCharacterDescriptor, undefined);
    assert.equal(mockShared.ipAdapterFaceUrl, undefined);
    await act(async () => {
      root.unmount();
    });
  });

  it('wrong active Cast on a Cast page shows notice and refuses Queue', async () => {
    mockShared = { activeCharacterId: 'bea' };
    const container = makeNode('div', doc);
    const root = createRoot(container as never);
    await act(async () => {
      root.render(React.createElement(CastStillBodyComp, { castId: 'mia', castName: 'Mia' }));
    });
    const notice = findByTestId(container, 'cast-still-wrong-cast');
    assert.ok(notice);
    assert.match(textOf(notice), /Another Cast is active/);
    assert.equal(findByTestId(container, 'stub-queue-btn')?.getAttribute('data-variant'), 'secondary');

    await act(async () => {
      clickNode(findByTestId(container, 'stub-queue-btn')!);
    });
    assert.equal(queueCalls.length, 0);
    await act(async () => {
      root.unmount();
    });
  });

  it('duo shows batchCount ?? 3, Team kit & Batch count; compose hides Write several & shows Merge style', async () => {
    mockToolSettings = { sceneMode: 'duo', hints: 'duo words', hintSource: 'manual', batchCount: 7 };
    const container = makeNode('div', doc);
    const root = createRoot(container as never);
    await act(async () => {
      root.render(React.createElement(CastStillBodyComp, { castId: 'mia', castName: 'Mia' }));
    });
    assert.match(textOf(findByTestId(container, 'cast-still-write-several')!), /Write several \(7\)/);
    assert.ok(findByTestId(container, 'cast-still-team-kit'));
    assert.ok(findByTestId(container, 'cast-still-batch-count'));
    assert.equal(findByTestId(container, 'cast-still-merge-style'), null);

    mockToolSettings = { sceneMode: 'compose', hints: 'compose words', hintSource: 'manual' };
    await act(async () => {
      root.render(React.createElement(CastStillBodyComp, { castId: 'mia', castName: 'Mia' }));
    });
    assert.equal(findByTestId(container, 'cast-still-write-several'), null);
    assert.ok(findByTestId(container, 'cast-still-team-kit'));
    assert.ok(findByTestId(container, 'cast-still-merge-style'));
    assert.equal(findByTestId(container, 'cast-still-batch-count'), null);

    mockToolSettings = { sceneMode: 'solo', hints: 'x', hintSource: 'random' };
    await act(async () => {
      root.render(React.createElement(CastStillBodyComp, { castId: 'mia', castName: 'Mia' }));
    });
    assert.equal(findByTestId(container, 'cast-still-words'), null);
    await act(async () => {
      root.unmount();
    });
  });

  it('keeps /characters?make=still on the desk page on phones while /characters still goes to /m', () => {
    assert.equal(
      phoneViewRedirect({
        pathname: '/characters',
        search: '?make=still',
        userAgent: IPHONE_UA,
        viewCookie: null,
      }),
      null
    );
    assert.notEqual(
      phoneViewRedirect({
        pathname: '/characters',
        search: '',
        userAgent: IPHONE_UA,
        viewCookie: null,
      }),
      null
    );
  });
});
