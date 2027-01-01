/**
 * Short follows ?character= when the address changes while Short is open (#951).
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { createBlankCharacter, loadCharacters, saveCharacters } from '../../lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

const address = { pathname: '/day', search: '', href: 'http://localhost/day' };
const router = { push() {}, replace() {}, prefetch() {} };

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => address.pathname,
    useSearchParams: () => new URLSearchParams(address.search),
  },
});

type Hook = typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: Hook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: ReturnType<Hook>;
const show = (vm: ReturnType<Hook>) => void (short = vm);
function ShortPage() {
  show(useShort('day'));
  return null;
}

const pause = (ms = 20) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

const go = (href: string) => {
  const [pathname, query = ''] = href.split('?');
  Object.assign(address, {
    pathname,
    search: query ? `?${query}` : '',
    href: `http://localhost${href}`,
  });
  if (typeof window !== 'undefined') {
    Object.assign(window.location, { pathname, search: address.search, href: address.href });
  }
};

before(async () => {
  // An open channel to other tabs keeps the test process running (as in newBoardQueues.test.tsx).
  Object.assign(globalThis, { BroadcastChannel: undefined });
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { ...address },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    defaultView: view,
    documentElement: { style: {} },
    body: { appendChild() {}, removeChild() {} },
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      setAttribute() {},
      removeAttribute() {},
      style: {},
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
  });
  ({ useDayPlannerToolOrchestration: useShort } = await import(
    '../useDayPlannerToolOrchestration'
  ));
  ({ createRoot } = await import('react-dom/client'));
});

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  go('/day');
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
});

describe('Short follows ?character= while open (#951)', () => {
  it('opens Cast B when ?character=B arrives while Cast A is open, and ignores a missing Cast', async () => {
    const a = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const b = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    saveCharacters([a, b]);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: a.id });
    saveToolSettings('day', { ...DEFAULT_DAY_TOOL_CACHE });
    go(`/day?character=${a.id}`);

    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    root = createRoot(container as never);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, a.id);

    // Follow an in-app link to Cast B while Short stays mounted
    go(`/day?character=${b.id}`);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, b.id);

    // Follow a link to a Cast that doesn't exist: B stays open
    go('/day?character=does-not-exist');
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, b.id);

    // Same link twice: B stays open
    go(`/day?character=${b.id}`);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, b.id);

    // Both Cast records remain intact
    assert.equal(loadCharacters().length, 2);
    assert.equal(typeof loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE), 'object');
  });

  it('cancels the wait for an absent Cast C when a link to B follows (#951)', async () => {
    const a = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const b = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    const c = { ...createBlankCharacter('Cara'), id: 'cast-c' };
    saveCharacters([a, b]);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: a.id });
    go(`/day?character=${a.id}`);

    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    root = createRoot(container as never);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, a.id);

    // Link to C (not here yet), then link to B (here)
    go(`/day?character=${c.id}`);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(20);
    go(`/day?character=${b.id}`);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(20);
    assert.equal(short.character?.id, b.id);

    // Now C arrives late: the cancelled wait must NOT switch off B
    saveCharacters([a, b, c]);
    await pause(40);
    assert.equal(short.character?.id, b.id);
  });

  it('clears lastLinkCharacterId when visiting /day without a Cast so clicking B again works (#951)', async () => {
    const a = { ...createBlankCharacter('Alice'), id: 'cast-a' };
    const b = { ...createBlankCharacter('Bea'), id: 'cast-b' };
    saveCharacters([a, b]);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: a.id });
    go(`/day?character=${b.id}`);

    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    root = createRoot(container as never);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, b.id);

    // Address drops ?character=
    go('/day');
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(20);
    // Switch active Cast back to A manually
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: a.id });
    await pause(20);
    // Clicking B again must work
    go(`/day?character=${b.id}`);
    await act(async () => root!.render(createElement(ShortPage)));
    await pause(40);
    assert.equal(short.character?.id, b.id);
  });
});
