/**
 * A score, a music or ambience file, a logo, a LUT or a shot's picture that comes in after a wait
 * sets only its own fields: options changed meanwhile stay. The real controls, on Cut's real hook
 * and on a page that keeps its options in state (the Cast pages); the waits are held by the test.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, memo, useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_CUT_TOOL_CACHE } from '../lib/film/cut-room';
import { loadToolSettings, saveToolSettings } from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';
import type { FilmCutOptionsValue } from './FilmCutOptionsControls';

type Props = Record<string, (event?: unknown) => void>;

/** As much of a page as React needs to draw the controls; their handlers are called directly. */
class FakeNode extends EventTarget {
  static all = new Set<FakeNode>();
  nodeType = 1;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  style = { setProperty() {} };
  options: FakeNode[] = [];
  nodeName: string;
  tagName: string;
  constructor(name = 'DIV') {
    super();
    this.nodeName = this.tagName = name.toUpperCase();
    FakeNode.all.add(this);
  }
  get ownerDocument() {
    return document;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  set textContent(_text: string) {
    this.childNodes = [];
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  contains() {
    return false;
  }
  appendChild(node: FakeNode) {
    return this.insertBefore(node, null);
  }
  insertBefore(node: FakeNode, next: FakeNode | null) {
    node.parentNode?.removeChild(node);
    const at = next ? this.childNodes.indexOf(next) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: FakeNode) {
    this.childNodes = this.childNodes.filter(child => child !== node);
    node.parentNode = null;
    return node;
  }
  // The logo's canvas.
  getContext() {
    return null;
  }
  toDataURL() {
    return 'data:image/png;base64,AA==';
  }
}
const propsOf = (node: FakeNode) =>
  Object.entries(node).find(([key]) => key.startsWith('__reactProps$'))?.[1] as Props | undefined;
const byTestId = (id: string): Props => {
  const found = [...FakeNode.all].find(
    node => node.parentNode && (propsOf(node)?.['data-testid'] as unknown) === id
  );
  assert.ok(found, `${id} is on the page`);
  return propsOf(found)!;
};
const pick = (id: string, file: unknown) =>
  byTestId(id).onChange!({ target: { files: [file], value: '' } });

let waits: Record<string, PromiseWithResolvers<unknown>> = {};
const waitFor = (id: string) => (waits[id] = Promise.withResolvers()).promise;
const finish = (id: string, answer: unknown) => waits[id]!.resolve(answer);

const SHOT = { key: 'x:a', title: 'Lamp', url: '/lamp.png', kind: 'still' } as const;
const CUBE = `LUT_3D_SIZE 2\n${'0.5 0.5 0.5\n'.repeat(8)}`;
const picture = { name: 'mark.png', type: 'image/png' };
const bitmap = { width: 2, height: 2, close() {} };

type Job = {
  name: string;
  start: () => void;
  finish: () => void;
  set: (options: FilmCutOptionsValue) => unknown;
  made: unknown;
};
const JOBS: Job[] = [
  {
    name: 'Score this film',
    start: () => byTestId('t-score').onClick!(),
    finish: () => finish('score', { url: '/score.mp3', label: 'Score' }),
    set: options => [options.audioBedUrl, options.audioBedName],
    made: ['/score.mp3', 'Score'],
  },
  {
    name: 'a music file',
    start: () => pick('t-audio-bed-file', { name: 'song.mp3' }),
    finish: () => finish('song.mp3', { url: '/song.mp3', label: 'song.mp3' }),
    set: options => [options.audioBedUrl, options.audioBedName],
    made: ['/song.mp3', 'song.mp3'],
  },
  {
    name: 'an ambience file',
    start: () => pick('t-ambience-file', { name: 'rain.mp3' }),
    finish: () => finish('rain.mp3', { url: '/rain.mp3', label: 'rain.mp3' }),
    set: options => [options.sound?.ambienceUrl, options.sound?.ambienceName],
    made: ['/rain.mp3', 'rain.mp3'],
  },
  {
    name: 'a logo',
    start: () => pick('t-logo-file', picture),
    finish: () => finish('bitmap', bitmap),
    set: options => [options.logoUrl, options.logoName],
    made: ['data:image/png;base64,AA==', 'mark.png'],
  },
  {
    name: 'a LUT file',
    start: () => pick('t-lut-file', { name: 'warm.cube', size: 9, text: () => waitFor('cube') }),
    finish: () => finish('cube', CUBE),
    set: options => options.lut?.name,
    made: 'warm.cube',
  },
  {
    name: 'a picture over a shot',
    start: () => pick('t-shot-overlay-editor-x:a-pip-file', picture),
    finish: () => finish('bitmap', bitmap),
    set: options => options.shotEdits?.shots?.[SHOT.key]?.pipUrl,
    made: 'data:image/png;base64,AA==',
  },
];

let createRoot: typeof import('react-dom/client').createRoot;
let Controls: typeof import('./FilmCutOptionsControls').default;
let useCut: typeof import('../hooks/useCutRoom').useCutRoom;
let root: ReturnType<typeof createRoot> | null = null;
/** Moves the clock on, so an edit is an Undo step of its own (they merge within 700 ms). */
let ahead = 0;

type Setter = Parameters<typeof import('./FilmCutOptionsControls').default>[0]['onChange'];
type Page = { options: FilmCutOptionsValue; setOptions: Setter; undo?: () => void };
let page: Page;
const useStatePage = (): Page => {
  const [options, setOptions] = useState<FilmCutOptionsValue>({ crossfadeSec: 0, audioBedUrl: '' });
  return { options, setOptions };
};
const HOSTS: Record<string, () => Page> = {
  Cut: () => useCut(),
  'a page with its options in state': useStatePage,
};
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));
async function open(usePage: () => Page) {
  function Host() {
    const now = usePage();
    useEffect(() => {
      page = now;
    });
    return createElement(Controls, {
      value: now.options,
      onChange: now.setOptions,
      testIdPrefix: 't',
      shots: [SHOT],
      scoreBrief: { mood: 'calm' } as never,
    });
  }
  root = createRoot(new FakeNode() as never);
  await act(async () => root!.render(createElement(Host)));
  await settle();
  await act(async () => byTestId('t-shot-overlay-x:a').onClick!());
}
/** What a person does meanwhile: credits, the ambience's level, and the shot's caption. */
const edit = () =>
  act(async () => {
    ahead += 1000;
    page.setOptions({
      ...page.options,
      credits: 'Made at home',
      sound: { ...page.options.sound, ambienceLevel: 0.3 },
      shotEdits: { ...page.options.shotEdits, shots: { [SHOT.key]: { caption: 'Tea' } } },
    });
  });
const edited = (options: FilmCutOptionsValue) => [
  options.credits,
  options.sound?.ambienceLevel,
  options.shotEdits?.shots?.[SHOT.key]?.caption,
];
const EDITED = ['Made at home', 0.3, 'Tea'];
const done = async (...jobs: Job[]) => {
  ahead += 1000;
  await act(async () => jobs.forEach(job => job.finish()));
  await settle();
};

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
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/cut', search: '', href: 'http://localhost/cut' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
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
    createElement: (name: string) => new FakeNode(name),
    createElementNS: (_ns: string, name: string) => new FakeNode(name),
    createTextNode: () => Object.assign(new FakeNode('#text'), { nodeType: 3 }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    BroadcastChannel: undefined,
    createImageBitmap: () => waitFor('bitmap'),
    fetch: async () => new Response('{}'),
  });
  const now = Date.now.bind(Date);
  Date.now = () => now() + ahead;

  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/cut',
      useSearchParams: () => new URLSearchParams(),
    },
  });
  mock.module('../lib/film/score', {
    namedExports: {
      ...(await import('../lib/film/score')),
      requestFilmScore: () => waitFor('score'),
    },
  });
  mock.module('../lib/film/audio-bed', {
    namedExports: {
      ...(await import('../lib/film/audio-bed')),
      resolveFilmAudioBedFromFile: (file: { name: string }) => waitFor(file.name),
    },
  });
  // A shot's ⋯ menu, drawn open. (memo: a mock's default must be an object to sit beside names.)
  const drawnOpen = ({ children }: { children?: ReactNode }) => children;
  mock.module('./ui/ShotCardMenu', {
    namedExports: { ShotCardMenuGroup: drawnOpen, SHOT_CARD_MENU_ITEM_CLASS: '' },
    defaultExport: memo(drawnOpen),
  });
  ({ createRoot } = await import('react-dom/client'));
  Controls = (await import('./FilmCutOptionsControls')).default;
  useCut = (await import('../hooks/useCutRoom')).useCutRoom;
});

async function close() {
  await act(async () => root?.unmount());
  root = null;
}
after(close);

for (const [name, usePage] of Object.entries(HOSTS)) {
  describe(`Options that come in after a wait, on ${name}`, () => {
    beforeEach(async () => {
      await close();
      FakeNode.all.clear();
      window.localStorage.clear();
      resetBrowserStorageCache();
      waits = {};
      saveToolSettings('cut', { sources: ['day'], extras: [] });
      await open(usePage);
    });

    for (const job of JOBS) {
      it(`${job.name}: what was changed meanwhile stays`, async () => {
        await act(async () => job.start());
        await edit();
        await done(job);
        assert.deepEqual(job.set(page.options), job.made);
        assert.deepEqual(edited(page.options), EDITED);
        if (!page.undo) return;
        const stored = () => loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options!;
        assert.deepEqual([job.set(stored()), edited(stored())], [job.made, EDITED]);
        // One Undo takes back what came in, and nothing else.
        await act(async () => page.undo!());
        assert.notDeepEqual(job.set(page.options), job.made);
        assert.deepEqual(edited(page.options), EDITED);
      });
    }

    it('two that come in at once are both kept', async () => {
      const two = [JOBS[3]!, JOBS[4]!];
      await act(async () => two.forEach(job => job.start()));
      await done(...two);
      for (const job of two) assert.deepEqual(job.set(page.options), job.made);
    });

    for (const by of ['chosen', 'removed']) {
      it(`a track ${by} by hand while the film is scored: the score takes its place`, async () => {
        const [score, music] = [JOBS[0]!, JOBS[1]!];
        await act(async () => score.start());
        await act(async () => music.start());
        await done(music);
        if (by === 'removed') {
          ahead += 1000;
          await act(async () => byTestId('t-audio-bed-clear').onClick!());
        }
        const own = music.set(page.options);
        assert.deepEqual(own, by === 'removed' ? ['', undefined] : music.made);
        await done(score);
        assert.deepEqual(score.set(page.options), score.made);
        if (!page.undo) return;
        await act(async () => page.undo!());
        assert.deepEqual(music.set(page.options), own);
      });
    }
  });
}
