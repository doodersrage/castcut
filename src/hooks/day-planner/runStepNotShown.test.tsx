/**
 * A server run's steps on the page (useSceneRun, SceneRunControls): one the Gallery won't take is
 * said beside the run's state and tried again, never marked as applied.
 */
import assert from 'node:assert/strict';
import { after, before, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SceneRun } from '../../lib/day/scene-run';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/script',
    useSearchParams: () => new URLSearchParams(),
  },
});
let galleryFails = true;
let tried = 0;
mock.module('../../lib/gallery/comfyui-gallery-client', {
  namedExports: {
    persistCompletedGalleryMedia: async () => undefined,
    registerComfyGalleryJob: () => {
      tried += 1;
      if (galleryFails) throw new Error('made up: the Gallery is full');
    },
  },
});
mock.module('../../lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => null },
});

const running = {
  id: 'run-1',
  castId: 'cast-1',
  label: 'A run',
  items: [],
  maxTakes: 4,
  maxMinutes: 60,
  skipKept: false,
  state: 'running',
  onServer: true,
  position: 0,
  log: [],
  createdAt: 1,
  updatedAt: 1,
} as unknown as SceneRun;
const row = {
  seq: 1,
  at: 1,
  patch: { takes: [{ promptId: 'job-1', prompt: 'a lamp', status: 'completed' }], run: running },
};
const realFetch = globalThis.fetch;
before(() => {
  const kept = new Map<string, string>();
  const view = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    },
    location: { pathname: '/script', search: '', href: 'http://localhost/script' },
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
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/api/scene-runs/server') return Response.json({});
    const past = Number(url.searchParams.get('after'));
    return Response.json({ active: true, patches: past < 1 ? [row] : [] });
  }) as typeof fetch;
});
after(() => void (globalThis.fetch = realFetch));

it('a step the Gallery won’t take: said once, not marked as applied, and the next try applies it', async () => {
  const { createRoot } = await import('react-dom/client');
  const { useSceneRun } = await import('./useSceneRun');
  const { default: SceneRunControls } = await import('../../components/day-planner/SceneRunControls');
  const { appliedServerSeq, SERVER_RUN_NOT_SHOWN } = await import('../../lib/day/run-patches-client');
  const applied: unknown[] = [];
  const page = {
    run: running,
    castScenes: [],
    updateRun: () => undefined,
    applyServerPatch: (patch: unknown) => applied.push(patch),
  } as unknown as Parameters<typeof useSceneRun>[1];
  const vm = { toolSettings: {} } as unknown as Parameters<typeof useSceneRun>[0];
  let runner: ReturnType<typeof useSceneRun> | undefined;
  const show = (now: ReturnType<typeof useSceneRun>) => void (runner = now);
  function Page() {
    show(useSceneRun(vm, page));
    return null;
  }
  const box = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  const root = createRoot(box as unknown as HTMLElement);
  /** The line beside the run's state, as its controls draw it. */
  const said = () =>
    renderToStaticMarkup(
      createElement(SceneRunControls, {
        run: running,
        scenes: [],
        looping: false,
        stopping: null,
        onStart: () => undefined,
        onStop: () => undefined,
        serverRunNotShown: runner?.serverRunNotShown,
      })
    ).split(SERVER_RUN_NOT_SHOWN).length - 1;
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 120 && !done(); i += 1) {
      await act(async () => void (await new Promise(next => setTimeout(next, 100))));
    }
  };
  try {
    await act(async () => root.render(createElement(Page)));
    await until(() => tried >= 2);
    assert.equal(tried >= 2, true, 'tried again');
    assert.equal(said(), 1);
    assert.deepEqual([appliedServerSeq('run-1'), applied.length], [0, 0]);
    galleryFails = false;
    await until(() => applied.length > 0 && said() === 0);
    assert.deepEqual([appliedServerSeq('run-1'), applied.length, said()], [1, 1, 0]);
  } finally {
    await act(async () => root.unmount());
  }
});

it('Shot on the desk, where the run’s panel isn’t: said once under the run’s status', async () => {
  const { ShotRunPart } = await import('../../components/day-planner/SceneScriptAndRun');
  const { SERVER_RUN_NOT_SHOWN } = await import('../../lib/day/run-patches-client');
  const run = { ...running, items: [{ sceneId: 's1', include: true }] };
  const said = (serverRunNotShown: boolean, open: string) => {
    const drawn = renderToStaticMarkup(
      createElement(ShotRunPart, {
        vm: { toolSettings: {}, shared: {} },
        page: { run, active: { id: open }, castScenes: [] },
        runner: { serverRunNotShown },
      } as unknown as Parameters<typeof ShotRunPart>[0])
    );
    return [drawn.includes('shot-run-status'), drawn.split(SERVER_RUN_NOT_SHOWN).length - 1];
  };
  assert.deepEqual(said(true, 's1'), [true, 1]);
  assert.deepEqual(said(false, 's1'), [true, 0]);
  assert.deepEqual(said(true, 'not in the run'), [false, 1]);
});
