/**
 * #606: page-rendered run fallback counts never block start or end, and Stop pressed while
 * waiting at the end keeps the run stopped instead of writing "done" over it.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import type { SceneRun } from '../../lib/day/scene-run';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/script',
    useSearchParams: () => new URLSearchParams(),
  },
});

const realFetch = globalThis.fetch;
let releaseHanging: Array<() => void> = [];
let countsRequests = 0;

function flushHanging(): void {
  const list = releaseHanging;
  releaseHanging = [];
  for (const done of list) done();
}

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
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/comfyui/castcut-nodes') {
      countsRequests += 1;
      return new Promise<Response>((resolve, reject) => {
        const done = () => resolve(Response.json({ appFallbacks: {} }));
        releaseHanging.push(done);
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  flushHanging();
  countsRequests = 0;
});

after(() => {
  flushHanging();
  globalThis.fetch = realFetch;
});

const scene1 = {
  id: 's1',
  name: 'Shot 1',
  slot: 'morning',
  prompt: 'A quiet room',
  takes: [],
};

function makePreparedRun(id: string): SceneRun {
  return {
    id,
    castId: 'cast-1',
    label: 'A run',
    items: [{ sceneId: 's1', include: true }],
    maxTakes: 4,
    maxMinutes: 60,
    skipKept: false,
    state: 'prepared',
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SceneRun;
}

async function mountRunner(options: {
  initialRun: SceneRun;
  castScenes: unknown[];
  /** Simulate a non-handOff run reaching `step.kind === 'done'` when `queueAll` starts `loop()`. */
  finishImmediately?: boolean;
  onSave?: (next: SceneRun) => void;
}) {
  const { createRoot } = await import('react-dom/client');
  const { useSceneRun } = await import('./useSceneRun');
  let current: SceneRun | null = options.initialRun;
  let active: { id: string } | null = null;
  const saved: SceneRun[] = [];
  let runner: ReturnType<typeof useSceneRun> | undefined;
  let rootRef: ReturnType<typeof createRoot> | null = null;
  let mounted = true;
  const vm = { toolSettings: {} } as unknown as Parameters<typeof useSceneRun>[0];

  const page = () =>
    ({
      run: current,
      castScenes: options.castScenes,
      active,
      inFlight: false,
      openScene: (sceneId: string) => {
        active = { id: sceneId };
        options.onSave?.({ ...current!, state: 'handed' } as SceneRun);
        // End the loop immediately once the first take has opened.
        if (current) {
          current = { ...current, state: 'paused' };
          rerender();
        }
        return true;
      },
      updateRun: (next: SceneRun | null) => {
        if (!next) {
          current = null;
          rerender();
          return;
        }
        saved.push(next);
        options.onSave?.(next);
        current =
          options.finishImmediately && next.state === 'running' && next.handOff
            ? {
                ...next,
                handOff: undefined,
                outcomes: { s1: { status: 'skipped', reason: 'done', at: 1 } } as never,
              }
            : next;
        rerender();
      },
      applyServerPatch: () => undefined,
    }) as unknown as Parameters<typeof useSceneRun>[1];

  const show = (now: ReturnType<typeof useSceneRun>) => void (runner = now);
  function Page() {
    show(useSceneRun(vm, page()));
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
  rootRef = root;
  const rerender = () => {
    if (!mounted) return;
    void act(() => rootRef?.render(createElement(Page)));
  };
  await act(async () => root.render(createElement(Page)));
  return {
    get runner() {
      return runner!;
    },
    get current() {
      return current;
    },
    saved,
    setRun: async (next: SceneRun) => {
      current = next;
      if (mounted) await act(async () => root.render(createElement(Page)));
    },
    unmount: async () => {
      mounted = false;
      await act(async () => root.unmount());
    },
  };
}

describe('page-run fallback counts timing and Stop (#606)', () => {
  it(
    'Stop pressed while waiting for end counts keeps the run stopped (no done line)',
    { timeout: 10000 },
    async () => {
      const h = await mountRunner({
        initialRun: makePreparedRun('run-stop'),
        castScenes: [scene1],
        finishImmediately: true,
      });
      try {
        await act(async () => {
          h.runner.queueAll();
        });
        // Wait briefly so loop() has started and is waiting on end counts (2 s timeout).
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 150));
        });
        assert.ok(countsRequests >= 2, `expected start+end counts requests, got ${countsRequests}`);
        // Press Stop while the end wait is in flight.
        await h.setRun({
          ...h.current!,
          state: 'paused',
          log: [...h.current!.log, { at: Date.now(), event: 'paused', detail: 'by you' }],
        });
        // Wait past the 2 s counts timeout.
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 2300));
        });
        assert.equal(h.current?.state, 'paused');
        const hasDone = h.saved.some(
          r => r.state === 'done' || r.log.some(entry => entry.event === 'done')
        );
        assert.equal(hasDone, false, 'should not write done after Stop');
      } finally {
        flushHanging();
        await h.unmount();
      }
    }
  );

  it(
    'counts hang and nobody stops: run is done within about 2 s with could-not-read line',
    { timeout: 10000 },
    async () => {
      const start = Date.now();
      const h = await mountRunner({
        initialRun: makePreparedRun('run-timeout'),
        castScenes: [scene1],
        finishImmediately: true,
      });
      try {
        await act(async () => {
          h.runner.queueAll();
        });
        for (let i = 0; i < 40 && h.current?.state !== 'done'; i += 1) {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 100));
          });
        }
        const elapsed = Date.now() - start;
        assert.equal(h.current?.state, 'done');
        assert.ok(elapsed < 4000, `expected done within ~2s, got ${elapsed}ms`);
        const doneEntry = [...(h.current?.log ?? [])].reverse().find(e => e.event === 'done');
        assert.ok(doneEntry, 'expected a done log entry');
        assert.match(doneEntry.detail ?? '', /could not be read/i);
      } finally {
        flushHanging();
        await h.unmount();
      }
    }
  );

  it(
    'counts at the start hang: the first take still starts at once',
    { timeout: 10000 },
    async () => {
      let loopProgressedAt: number | null = null;
      const start = Date.now();
      const h = await mountRunner({
        initialRun: makePreparedRun('run-start-fast'),
        castScenes: [scene1],
        finishImmediately: false,
        onSave: next => {
          if (loopProgressedAt === null && next.state === 'handed') {
            loopProgressedAt = Date.now() - start;
          }
        },
      });
      try {
        await act(async () => {
          h.runner.queueAll();
        });
        for (let i = 0; i < 15 && loopProgressedAt === null; i += 1) {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 50));
          });
        }
        assert.ok(countsRequests >= 1, 'expected start counts request');
        assert.notEqual(loopProgressedAt, null, 'first take should start while counts hang');
        assert.ok((loopProgressedAt ?? 9999) < 1000, `expected fast start, got ${loopProgressedAt}ms`);
      } finally {
        flushHanging();
        await h.unmount();
      }
    }
  );
});
