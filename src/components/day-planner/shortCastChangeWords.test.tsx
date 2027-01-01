/**
 * On Short, switching Cast starts the parked-board write once after SYNC_AFTER_MS (1500 ms), so
 * the first Cast's words reach their script within 2 seconds with nothing else saved after the
 * switch, and the second Cast's script is unchanged (#1031). Leaving Short before 1.5 s lets the
 * timer finish so the words still reach their script.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { createBlankCharacter, saveCharacters } from '@/lib/character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { saveDayAsShort, type DayShortLink } from '@/lib/day/scene-links';
import { loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { saveSharedSettings, saveToolSettings, loadSettingsCache } from '@/lib/settings/cache';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '@/lib/storage/browser-storage';
import { scriptsNotOnServer } from '@/lib/day/__tests__/scripts-not-on-server';

let useDayShortSync: typeof import('./useDayShortSync').useDayShortSync;
let createRoot: typeof import('react-dom/client').createRoot;
let root: Root | null = null;

const pause = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));

function Probe(props: Parameters<typeof useDayShortSync>[0]) {
  useDayShortSync(props);
  return null;
}

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

before(async () => {
  const view = Object.assign(new EventTarget(), {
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
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    scriptsNotOnServer(input, init) ?? new Response('{}')) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  ({ useDayShortSync } = await import('./useDayShortSync'));
});

beforeEach(() => {
  kept.clear();
  resetBrowserStorageCache();
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] } as never);
});

after(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  flushBrowserStorageNow();
});

function seedTwoCasts() {
  const a = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  const b = { ...createBlankCharacter('Bea'), id: 'cast-b' };
  saveCharacters([a, b]);

  const dayA = {
    ...DEFAULT_DAY_TOOL_CACHE,
    stillsCharacterId: a.id,
    slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Alice initial.' }],
    stills: [],
  };
  const savedA = saveDayAsShort({ day: dayA as never, castId: a.id, leadName: 'Alice' });
  assert.ok('scriptId' in savedA);

  const dayB = {
    ...DEFAULT_DAY_TOOL_CACHE,
    stillsCharacterId: b.id,
    slots: [{ id: 'morning', label: 'Morning', location: 'hall', sceneHints: 'Bea unchanged.' }],
    stills: [],
  };
  const savedB = saveDayAsShort({ day: dayB as never, castId: b.id, leadName: 'Bea' });
  assert.ok('scriptId' in savedB);

  // Park A with newer typed words; B is active now.
  const parkedA = {
    ...dayA,
    at: Date.now(),
    shortLink: savedA.link,
    slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'Alice final words.' }],
  };
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: b.id });
  saveToolSettings('day', {
    ...dayB,
    shortLink: savedB.link,
    parkedDays: { [a.id]: parkedA },
  } as never);
  return { a, b, dayA, dayB, linkA: savedA.link as DayShortLink, linkB: savedB.link as DayShortLink };
}

describe('useDayShortSync writes parked board after Cast change (#1031)', () => {
  it('writes first Cast’s parked words within 2 s after Cast change only, leaving second unchanged', async () => {
    const { a, b, dayA, dayB, linkA, linkB } = seedTwoCasts();
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    root = createRoot(container as never);

    // Mount on A, then switch to B with nothing else saved after it.
    await act(async () =>
      root!.render(
        createElement(Probe, {
          character: a,
          toolSettings: { ...dayA, shortLink: linkA } as never,
          slots: dayA.slots as never,
          stills: [],
          link: linkA,
          updateDay: () => {},
        })
      )
    );
    await act(async () =>
      root!.render(
        createElement(Probe, {
          character: b,
          toolSettings: { ...dayB, shortLink: linkB } as never,
          slots: dayB.slots as never,
          stills: [],
          link: linkB,
          updateDay: () => {},
        })
      )
    );

    await pause(1800);
    const scripts = loadSceneScriptStore().scripts;
    const scriptA = scripts.find(s => s.id === linkA.scriptId)!;
    const scriptB = scripts.find(s => s.id === linkB.scriptId)!;
    assert.match(scriptA.source, /Alice final words\./);
    assert.match(scriptB.source, /Bea unchanged\./);
    assert.doesNotMatch(scriptB.source, /Alice final words\./);
  });

  it('leaving Short within 1.5 s lets the parked-board write finish so the words still arrive', async () => {
    const { a, b, dayA, dayB, linkA, linkB } = seedTwoCasts();
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    if (root) await act(async () => root!.unmount());
    root = createRoot(container as never);

    await act(async () =>
      root!.render(
        createElement(Probe, {
          character: a,
          toolSettings: { ...dayA, shortLink: linkA } as never,
          slots: dayA.slots as never,
          stills: [],
          link: linkA,
          updateDay: () => {},
        })
      )
    );
    await act(async () =>
      root!.render(
        createElement(Probe, {
          character: b,
          toolSettings: { ...dayB, shortLink: linkB } as never,
          slots: dayB.slots as never,
          stills: [],
          link: linkB,
          updateDay: () => {},
        })
      )
    );
    await pause(200);
    await act(async () => root!.unmount());
    root = null;
    await pause(1600);

    const scriptA = loadSceneScriptStore().scripts.find(s => s.id === linkA.scriptId)!;
    assert.match(scriptA.source, /Alice final words\./);
  });
});
