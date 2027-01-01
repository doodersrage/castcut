/**
 * Cut autopilot keeps its skipped-music / limit / stopped notes in the "cutting", final "is cut",
 * and final "stopped" status lines instead of replacing them (#838).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { CUT_EFFECTS_MAX } from '../../lib/video/cut-sound';

let note = '';
let makeMusicResult: { count: number; error?: string } = { count: 0 };
let setCutFilmCalled = false;

let useCutAutopilot: typeof import('./useCutAutopilot').useCutAutopilot;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
const show = (val: string) => {
  note = val;
};

type Vm = Parameters<typeof import('./useCutAutopilot').useCutAutopilot>[0]['vm'];

function Probe({ vm }: { vm: Vm }) {
  show(
    useCutAutopilot({
      vm,
      loaded: { shots: [{ key: 's1' }], durationSec: 10 } as never,
      feelingOf: () => 'warm',
    }) ?? ''
  );
  return null;
}

const pause = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));

before(async () => {
  const view = Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    location: { pathname: '/cut', search: '?autocut=1', href: 'http://localhost/cut?autocut=1' },
    navigator,
    HTMLIFrameElement: class {},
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
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });

  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/cut',
      useSearchParams: () => new URLSearchParams('autocut=1'),
    },
  });

  const realTempMusic = await import('../../lib/film/temp-music-client');
  mock.module('../../lib/film/temp-music-client', {
    namedExports: {
      ...realTempMusic,
      cutTempMusicCues: () => [
        { id: 'c1', label: 'Cue 1', atSec: 0, seconds: 5, feeling: 'warm' },
        { id: 'c2', label: 'Cue 2', atSec: 5, seconds: 5, feeling: 'calm' },
      ],
      makeTempMusic: async () => makeMusicResult,
    },
  });

  ({ createRoot } = await import('react-dom/client'));
  ({ useCutAutopilot } = await import('./useCutAutopilot'));
});

after(async () => {
  await act(async () => root?.unmount());
  root = null;
});

function makeVm(over: Partial<Vm> = {}): Vm {
  const effects = Array.from({ length: CUT_EFFECTS_MAX - 1 }, (_, i) => ({
    id: `sfx-${i}`,
    url: `/s${i}.wav`,
    name: `SFX ${i}`,
    atSec: i,
    level: 0.5,
  }));
  return {
    mounted: true,
    shots: [{ key: 's1', title: 'Shot 1', kind: 'clip', url: '/a.mp4' }],
    options: { sound: { effects } },
    setOptions() {},
    setEffect() {},
    clearTempMusicCues() {},
    cutFilm: async () => {
      setCutFilmCalled = true;
    },
    problems: null,
    resolveProblems: async () => {},
    cutDone: false,
    error: null,
    shortCheck: {},
    ...over,
  } as unknown as Vm;
}

describe('useCutAutopilot keeps skipped-music notes (#838)', () => {
  it('final "is cut" message still names how many music cues were skipped', async () => {
    note = '';
    setCutFilmCalled = false;
    makeMusicResult = { count: 1 };
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    root = createRoot(container as never);

    const baseVm = makeVm();
    await act(async () => root!.render(createElement(Probe, { vm: baseVm })));
    await pause(30);
    assert.equal(setCutFilmCalled, true);
    assert.match(note, /1 music cue didn’t fit/);

    await act(async () => root!.render(createElement(Probe, { vm: { ...baseVm, cutDone: { withDay: true, withStory: false, persisted: true } } })));
    assert.match(note, /the episode is cut/);
    assert.match(note, /1 music cue didn’t fit/);
  });

  it('final "stopped" message still names how many music cues were skipped', async () => {
    note = '';
    setCutFilmCalled = false;
    makeMusicResult = { count: 1 };
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    if (root) await act(async () => root!.unmount());
    root = createRoot(container as never);

    const baseVm = makeVm();
    await act(async () => root!.render(createElement(Probe, { vm: baseVm })));
    await pause(30);
    assert.equal(setCutFilmCalled, true);

    await act(async () =>
      root!.render(createElement(Probe, { vm: { ...baseVm, error: 'Disk full.' } }))
    );
    assert.match(note, /the cut stopped — Disk full\./);
    assert.match(note, /1 music cue didn’t fit/);
  });

  it('pictures from another Short: no film is made, and the note says to press Cut film', async () => {
    note = '';
    setCutFilmCalled = false;
    makeMusicResult = { count: 2 };
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    if (root) await act(async () => root!.unmount());
    root = createRoot(container as never);

    const vm = makeVm({ shortCheck: { otherWords: 'Its pictures are from another Short.' } as never });
    await act(async () => root!.render(createElement(Probe, { vm })));
    await pause(30);
    assert.equal(setCutFilmCalled, false);
    assert.match(note, /the film isn’t made\. Its pictures are from another Short\. Press Cut film/);
  });
});
