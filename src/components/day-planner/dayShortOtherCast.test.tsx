/**
 * When a Cast without a Short of their own is open and the board holds another Cast's moments,
 * DayShort says whose moments they are without moving, copying, or removing any (#778).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { createBlankCharacter, saveCharacters } from '@/lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE } from '@/lib/play/settings';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';

let DayShort: typeof import('./DayShort').DayShortPanel;
let useDayShort: typeof import('./DayShort').useDayShort;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root | null = null;
let view: ReturnType<typeof useDayShort>;

const show = (val: ReturnType<typeof useDayShort>) => {
  view = val;
};

function Probe(props: Parameters<typeof useDayShort>[0]) {
  const s = useDayShort(props);
  show(s);
  return createElement(DayShort, { short: s, leadName: props.character?.name });
}

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

before(async () => {
  const win = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    clearTimeout,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: win,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      nodeType: 1,
      style: {},
      options: [],
      setAttribute() {},
      removeAttribute() {},
      appendChild() {},
      removeChild() {},
      insertBefore() {},
      addEventListener() {},
      removeEventListener() {},
    }),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
  });
  Object.assign(win, { window: win, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/day',
      useSearchParams: () => new URLSearchParams(),
    },
  });
  const mod = await import('./DayShort');
  DayShort = mod.DayShortPanel;
  useDayShort = mod.useDayShort;
  ({ createRoot } = await import('react-dom/client'));
});

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
});

after(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
});

describe('DayShort says whose moments are on the board (#778)', () => {
  it('names the other Cast when the active Cast has no Short of their own', async () => {
    const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const bea = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    saveCharacters([alice, bea]);

    const slots = [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Tea.' }];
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
        createElement(Probe, {
          character: bea,
          toolSettings: {
            ...DEFAULT_DAY_TOOL_CACHE,
            stillsCharacterId: alice.id,
            shortLink: {
              scriptId: 'script-a',
              castId: alice.id,
              fingerprint: 'fp',
              syncedAt: 1,
            },
          } as never,
          slots: slots as never,
          stills: [],
          updateDay: () => {},
        })
      )
    );
    assert.equal(view.otherCastName, 'Alice');
    assert.equal(slots.length, 1);
  });

  it('says nothing when the moments belong to the active Cast', async () => {
    const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    saveCharacters([alice]);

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
    if (root) await act(async () => root!.unmount());
    root = createRoot(container as never);
    await act(async () =>
      root!.render(
        createElement(Probe, {
          character: alice,
          toolSettings: {
            ...DEFAULT_DAY_TOOL_CACHE,
            stillsCharacterId: alice.id,
          } as never,
          slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Tea.' }] as never,
          stills: [],
          updateDay: () => {},
        })
      )
    );
    assert.equal(view.otherCastName, null);
  });

  it('shows whose moments they are after a real Cast change (stillsCharacterId and shortLink empty)', async () => {
    const { swapDayForCast } = await import('@/lib/day/cast-park');
    const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const bea = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    saveCharacters([alice, bea]);

    const slots = [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Alice pours coffee.' },
    ];
    const aliceDay = {
      ...DEFAULT_DAY_TOOL_CACHE,
      stillsCharacterId: alice.id,
      shortLink: {
        scriptId: 'script-a',
        castId: alice.id,
        fingerprint: 'fp',
        syncedAt: 1,
      },
      slots,
      stills: [],
    };
    const swapped = { ...aliceDay, ...swapDayForCast(aliceDay as never, alice.id, bea.id) };
    assert.equal(swapped.stillsCharacterId, undefined);
    assert.equal(swapped.shortLink, undefined);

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
    if (root) await act(async () => root!.unmount());
    root = createRoot(container as never);
    await act(async () =>
      root!.render(
        createElement(Probe, {
          character: bea,
          toolSettings: swapped as never,
          slots: (swapped.slots ?? []) as never,
          stills: [],
          updateDay: () => {},
        })
      )
    );
    assert.equal(view.otherCastName, 'Alice');
  });
});
