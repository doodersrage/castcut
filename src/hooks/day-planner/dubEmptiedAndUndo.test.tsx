/**
 * Real-hook tests for #849:
 * - Emptied dubbed line stays empty at next Dub (no clip queued for it)
 * - Emptied dubbed reply stays empty at next Dub (line is still dubbed)
 * - When every dubbed line is emptied, As written still brings originals back
 * - Undo brings a corrected dubbed line back after a Dub
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

const address = { pathname: '/day', search: '', href: 'http://localhost/day' };
const router = { push() {}, replace() {}, prefetch() {} };
const sentLines: string[][] = [];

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

before(async () => {
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/dub-lines') && init?.body) {
      const body = JSON.parse(String(init.body)) as { lines: string[]; language: string };
      sentLines.push(body.lines);
      return new Response(
        JSON.stringify({
          lines: body.lines.map(line => `[${body.language}] ${line}`),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}');
  }) as typeof fetch;

  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { ...address },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    clearTimeout,
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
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
  await import('../../lib/play/features');
  ({ useDayPlannerToolOrchestration: useShort } = await import(
    '../useDayPlannerToolOrchestration'
  ));
  ({ createRoot } = await import('react-dom/client'));
});

function seed(slots: unknown[]) {
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  saveCharacters([alice]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: alice.id });
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 2,
    stillsCharacterId: alice.id,
    slots,
    stills: [],
  } as never);
}

async function mount() {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://localhost',
    ownerDocument: document,
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(ShortPage)));
  await pause(30);
}

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  sentLines.length = 0;
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('Dub keeps emptied lines empty and Undo restores corrections (#849)', () => {
  it('emptied dubbed line stays empty at next Dub', async () => {
    seed([
      {
        id: 'morning',
        label: 'Morning',
        location: 'kitchen',
        sceneHints: 'Tea.',
        line: undefined,
        lineOriginal: 'Hello.',
        lineLanguage: 'French',
      },
      {
        id: 'night',
        label: 'Night',
        location: 'bedroom',
        sceneHints: 'Sleep.',
        line: 'Bonne nuit.',
        lineOriginal: 'Good night.',
        lineLanguage: 'French',
      },
    ]);
    await mount();
    let note = '';
    await act(async () => {
      note = await short.dubDay('German');
    });
    await pause(30);
    assert.deepEqual(sentLines, [['Good night.']]);
    assert.equal(short.slots.find(s => s.id === 'morning')?.line, undefined);
    assert.equal(short.slots.find(s => s.id === 'morning')?.lineOriginal, 'Hello.');
    assert.equal(short.slots.find(s => s.id === 'night')?.line, '[German] Good night.');
    assert.match(note, /Undo brings your changes back \(not the clips\)\./);
  });

  it('emptied dubbed reply stays empty while line is still dubbed', async () => {
    seed([
      {
        id: 'morning',
        label: 'Morning',
        location: 'kitchen',
        sceneHints: 'Tea.',
        line: 'Bonjour.',
        lineOriginal: 'Hello.',
        replyLine: undefined,
        replyOriginal: 'Hi.',
        lineLanguage: 'French',
      },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'Sleep.' },
    ]);
    await mount();
    await act(async () => {
      await short.dubDay('Spanish');
    });
    await pause(30);
    assert.deepEqual(sentLines, [['Hello.']]);
    assert.equal(short.slots.find(s => s.id === 'morning')?.line, '[Spanish] Hello.');
    assert.equal(short.slots.find(s => s.id === 'morning')?.replyLine, undefined);
    assert.equal(short.slots.find(s => s.id === 'morning')?.replyOriginal, 'Hi.');
  });

  it('when every dubbed line is emptied, As written still brings originals back', async () => {
    seed([
      {
        id: 'morning',
        label: 'Morning',
        location: 'kitchen',
        sceneHints: 'Tea.',
        line: undefined,
        lineOriginal: 'Hello.',
        lineLanguage: 'French',
      },
      {
        id: 'night',
        label: 'Night',
        location: 'bedroom',
        sceneHints: 'Sleep.',
        line: undefined,
        lineOriginal: 'Good night.',
        lineLanguage: 'French',
      },
    ]);
    await mount();
    await act(async () => {
      await short.dubDay(null);
    });
    await pause(30);
    assert.equal(short.slots.find(s => s.id === 'morning')?.line, 'Hello.');
    assert.equal(short.slots.find(s => s.id === 'night')?.line, 'Good night.');
    assert.equal(short.slots.find(s => s.id === 'morning')?.lineLanguage, undefined);
  });

  it('Undo brings a corrected dubbed line back after a Dub', async () => {
    seed([
      {
        id: 'morning',
        label: 'Morning',
        location: 'kitchen',
        sceneHints: 'Tea.',
        line: 'My better French line.',
        lineOriginal: 'Hello.',
        lineLanguage: 'French',
      },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'Sleep.' },
    ]);
    await mount();
    await act(async () => {
      await short.dubDay('German');
    });
    await pause(30);
    assert.equal(short.slots.find(s => s.id === 'morning')?.line, '[German] Hello.');
    await act(async () => {
      short.undoPlan();
    });
    await pause(30);
    assert.equal(short.slots.find(s => s.id === 'morning')?.line, 'My better French line.');
  });
});
