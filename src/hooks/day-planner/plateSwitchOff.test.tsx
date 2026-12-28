/**
 * The plate's "Cut out background" switched off on a Shot saved while all Casts' plates had one
 * address (gallery/shared-plate.ts): the photo shown and kept is its own file, or the Cast's own
 * plate. The real hook runs here, on a page with no elements.
 */
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { act, createElement } from 'react';
import type { DayPlate } from '../../lib/day/plate';

const OLD_ADDRESS = '/api/gallery/media/session-plate-day?variant=original&v=5';
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let useDayPlateIsolate: typeof import('./useDayPlateIsolate').useDayPlateIsolate;

before(async () => {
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
    location: { pathname: '/roleplay', search: '', hash: '', href: 'http://localhost/roleplay' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const page = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: page });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  ({ useDayPlateIsolate } = await import('./useDayPlateIsolate'));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

const castPlate = {
  ...{ filename: 'mara-plate.png', imageUrl: '/api/gallery/media/cast-plate-mara', source: 'cast' },
} as DayPlate;

async function switchedOff(plateOriginalFilename?: string) {
  let patch: Record<string, unknown> = {};
  let hook: ReturnType<typeof useDayPlateIsolate> | null = null;
  function Page() {
    const plate = useDayPlateIsolate({
      ...{ mounted: false, characterId: 'mara', basePlate: castPlate },
      toolSettings: { isolateSubject: true, plateOriginalUrl: OLD_ADDRESS, plateOriginalFilename },
      updateToolSettings: () => undefined,
      updateSwitchesByHand: next => void (patch = next),
      setError: () => undefined,
    });
    hook = plate;
    return null;
  }
  const element = Object.assign(new EventTarget(), {
    ...{ nodeType: 1, nodeName: 'DIV', tagName: 'DIV', ownerDocument: document },
    namespaceURI: 'http://www.w3.org/1999/xhtml',
  });
  root = createRoot(element as unknown as Element);
  await act(async () => root!.render(createElement(Page)));
  await act(async () => new Promise(done => setTimeout(done, 20)));
  await act(async () => hook!.setIsolateSubject(false));
  const names = (url: unknown) => {
    const at = new URL(String(url), 'http://app');
    return at.searchParams.get('filename') ?? at.pathname.split('/').pop();
  };
  return {
    shown: names(hook!.platePreviewUrl),
    kept: names(patch.plateImageUrl),
    filename: patch.plateImageFilename,
  };
}

it('its own file is shown and kept', async () => {
  assert.deepEqual(await switchedOff('mara-photo.png'), {
    ...{ shown: 'mara-photo.png', kept: 'mara-photo.png', filename: 'mara-photo.png' },
  });
});

it('with no file name: the Cast’s own plate, by its own name', async () => {
  assert.deepEqual(await switchedOff(), {
    ...{ shown: 'cast-plate-mara', kept: 'cast-plate-mara', filename: 'mara-plate.png' },
  });
});
