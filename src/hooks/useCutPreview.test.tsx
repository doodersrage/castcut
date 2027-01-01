/**
 * Cut preview loading state (#1086):
 * - A stale "No shots in the cut." error from an empty first build clears once shots arrive.
 * - A cut that really has no shots still says "No shots in the cut.".
 * - Loading media reports { done, total } progress.
 * - Stills and narration lines time out after 60 s and are named in clipNotice.
 * - The stored cut is untouched.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { DEFAULT_FILM_CUT_OPTIONS } from '../components/FilmCutOptionsControls';
import { DEFAULT_CUT_TOOL_CACHE } from '../lib/film/cut-room';
import type { KeyedShot } from '../lib/film/cut-plan';
import { loadToolSettings, saveToolSettings } from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';

type PreviewResult = ReturnType<typeof import('./useCutPreview').useCutPreview>;

let lastPreview: PreviewResult | null = null;
let useCutPreview: typeof import('./useCutPreview').useCutPreview;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let container: EventTarget | null = null;

class FakeImage {
  crossOrigin = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 640;
  naturalHeight = 360;
  private _src = '';
  get src() {
    return this._src;
  }
  set src(value: string) {
    this._src = value;
    createdImages.push(this);
  }
}

class FakeAudio {
  preload = '';
  crossOrigin = '';
  loop = false;
  paused = true;
  volume = 1;
  currentTime = 0;
  duration = Number.NaN;
  dataset: Record<string, string> = {};
  onloadedmetadata: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private _src = '';
  constructor(src?: string) {
    if (src) this.src = src;
  }
  get src() {
    return this._src;
  }
  set src(value: string) {
    this._src = value;
    createdAudios.push(this);
  }
  removeAttribute(name: string) {
    if (name === 'src') this._src = '';
  }
  load() {}
  pause() {
    this.paused = true;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
}

let createdImages: FakeImage[] = [];
let createdAudios: FakeAudio[] = [];

const kept = new Map<string, string>();
const storage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};

const show = (now: PreviewResult) => void (lastPreview = now);
function Probe({ shots }: { shots: KeyedShot[] }) {
  show(
    useCutPreview({
      shots,
      value: { ...DEFAULT_FILM_CUT_OPTIONS },
      live: true,
    })
  );
  return null;
}

const flush = async (times = 6) => {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

before(async () => {
  // An open channel to other tabs keeps the test process running (as in newBoardQueues.test.tsx).
  Object.assign(globalThis, { BroadcastChannel: undefined });
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/cut', search: '', href: 'http://localhost/cut' },
    navigator,
    HTMLIFrameElement: class {},
    Image: FakeImage,
    Audio: FakeAudio,
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle = globalThis.setTimeout(fn, ms, ...args);
      if (handle && typeof handle === 'object' && 'unref' in handle) {
        (handle as { unref: () => void }).unref();
      }
      return handle;
    },
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle = globalThis.setInterval(fn, ms, ...args);
      if (handle && typeof handle === 'object' && 'unref' in handle) {
        (handle as { unref: () => void }).unref();
      }
      return handle;
    },
    clearInterval: (id?: ReturnType<typeof setInterval>) => globalThis.clearInterval(id),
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
      getContext: () => null,
      load() {},
      pause() {},
      style: {},
    }),
  });
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'Image', { value: FakeImage, configurable: true });
  Object.defineProperty(globalThis, 'Audio', { value: FakeAudio, configurable: true });
  Object.defineProperty(globalThis, 'fetch', {
    value: async () => new Response(JSON.stringify({ tracks: {} }), { status: 200 }),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
  });

  ({ useCutPreview } = await import('./useCutPreview'));
  ({ createRoot } = await import('react-dom/client'));
});

beforeEach(() => {
  createdImages = [];
  createdAudios = [];
  lastPreview = null;
  kept.clear();
  resetBrowserStorageCache();
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  mock.timers.reset();
});

after(() => {
  mock.timers.reset();
});

async function mount(shots: KeyedShot[]) {
  if (root) await act(async () => root?.unmount());
  container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: globalThis.document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(Probe, { shots })));
}

async function rerender(shots: KeyedShot[]) {
  await act(async () => root!.render(createElement(Probe, { shots })));
}

describe('useCutPreview loading state (#1086)', () => {
  it('clears "No shots in the cut." once shots arrive, while still reporting it when empty', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await mount([]);
      mock.timers.tick(0);
      await flush();
      assert.equal(lastPreview?.error, 'No shots in the cut.');

      const shots: KeyedShot[] = [
        { key: 's1', title: 'One', url: '/s1.png', kind: 'still', holdSec: 3 },
      ];
      await rerender(shots);
      mock.timers.tick(1);
      await flush();

      assert.equal(lastPreview?.building, true);
      assert.equal(lastPreview?.error, null);
      assert.deepEqual(
        (lastPreview as { loadProgress?: { done: number; total: number } | null } | null)
          ?.loadProgress,
        { done: 0, total: 1 }
      );
      assert.equal(createdImages.length, 1);
      createdImages[0]!.onload?.();
      await flush();
      assert.equal(lastPreview?.building, false);
      assert.equal(lastPreview?.error, null);
    } finally {
      mock.timers.reset();
    }
  });

  it('times out a still that never answers after 60 s and names the shot in clipNotice', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const beforeCut = { ...DEFAULT_CUT_TOOL_CACHE, order: ['s1'] };
      saveToolSettings('cut', beforeCut);
      const snapshot = JSON.stringify(loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE));

      const shots: KeyedShot[] = [
        { key: 's1', title: 'One', url: '/hung-still.png', kind: 'still', holdSec: 3 },
      ];
      await mount(shots);
      mock.timers.tick(0);
      await flush();
      assert.equal(createdImages.length, 1);
      assert.equal(lastPreview?.building, true);

      mock.timers.tick(60_000);
      await flush();

      assert.equal(lastPreview?.building, false);
      assert.match(lastPreview?.loaded?.clipNotice ?? '', /Shot 1 couldn't load its still/);
      assert.equal(
        JSON.stringify(loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE)),
        snapshot
      );
    } finally {
      mock.timers.reset();
    }
  });

  it('times out a narration line that never answers after 60 s and names the shot in clipNotice', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const shots: KeyedShot[] = [
        {
          key: 's2',
          title: 'Two',
          url: '/ok-still.png',
          kind: 'still',
          holdSec: 3,
          narrationUrl: '/hung-vo.wav',
        },
      ];
      await mount(shots);
      mock.timers.tick(0);
      await flush();
      assert.equal(createdImages.length, 1);
      createdImages[0]!.onload?.();
      await flush();
      assert.equal(createdAudios.length, 1);
      assert.equal(lastPreview?.building, true);

      mock.timers.tick(60_000);
      await flush();

      assert.equal(lastPreview?.building, false);
      assert.match(
        lastPreview?.loaded?.clipNotice ?? '',
        /Shot 1 couldn't load its narration line/
      );
    } finally {
      mock.timers.reset();
    }
  });

  it('loads 20 stills a few at a time (each taking 10 s): all load, none times out', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const shots: KeyedShot[] = Array.from({ length: 20 }, (_, i) => ({
        key: `s${i + 1}`,
        title: `Shot ${i + 1}`,
        url: `/slow-${i + 1}.png`,
        kind: 'still',
        holdSec: 2,
      }));
      await mount(shots);
      mock.timers.tick(0);
      await flush();
      assert.equal(createdImages.length, 4, 'only 4 stills start loading at once');

      for (let batch = 0; batch < 5; batch += 1) {
        mock.timers.tick(10_000);
        const start = batch * 4;
        for (let i = start; i < start + 4; i += 1) {
          createdImages[i]?.onload?.();
        }
        await flush();
      }

      assert.equal(createdImages.length, 20);
      assert.equal(lastPreview?.building, false);
      assert.equal(lastPreview?.loaded?.clipNotice ?? null, null);
    } finally {
      mock.timers.reset();
    }
  });

  it('retries a failed narration line on the next build instead of caching null', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const shots: KeyedShot[] = [
        {
          key: 'vo-retry',
          title: 'One',
          url: '/ok-still.png',
          kind: 'still',
          holdSec: 3,
          narrationUrl: '/flaky-vo.wav',
        },
      ];
      await mount(shots);
      mock.timers.tick(0);
      await flush();
      createdImages[0]!.onload?.();
      await flush();
      assert.equal(createdAudios.length, 1);
      createdAudios[0]!.onerror?.();
      await flush();
      assert.match(
        lastPreview?.loaded?.clipNotice ?? '',
        /Shot 1 couldn't load its narration line/
      );

      // Rebuild (new holdSec triggers signature change)
      await rerender([{ ...shots[0]!, holdSec: 4 }]);
      mock.timers.tick(450);
      await flush();
      assert.equal(lastPreview?.loadProgress, null, 'edits after first build show Updating…');
      assert.equal(createdAudios.length, 2, 'failed narration line was retried');
      createdAudios[1]!.onloadedmetadata?.();
      await flush();
      assert.equal(lastPreview?.loaded?.clipNotice ?? null, null);
    } finally {
      mock.timers.reset();
    }
  });
});
