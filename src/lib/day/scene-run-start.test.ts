/**
 * Start on a Scene run (hooks/day-planner/useSceneRun.ts) sends the run's bundle, then asks the
 * server to start it. A second Start while the first is still on its way is ignored: two quick
 * clicks once sent two bundles and two starts, and the second click's save(running), built from
 * the run before the first start, could land after the server's patches and leave the page
 * saying "running" for good.
 *
 * The hook is rendered once with react-dom/server to get its `start` (its effects don't run
 * there; `start` reads the run it was given). fetch is a stand-in that answers when told.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { useSceneRun } from '@/hooks/day-planner/useSceneRun';
import type { SceneRun } from '@/lib/day/scene-run';

type Hook = ReturnType<typeof useSceneRun>;
type Pending = { url: string; resolve: (response: Response) => void };

const realFetch = globalThis.fetch;
let posts: string[] = [];
let pending: Pending[] = [];

beforeEach(() => {
  posts = [];
  pending = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') posts.push(url);
    return new Promise<Response>(resolve => pending.push({ url, resolve }));
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** Answer every request waiting now (and those they lead to) with `status`, until none is left. */
async function answerAll(status = 200) {
  for (let round = 0; round < 10; round += 1) {
    await flush();
    const now = pending;
    pending = [];
    if (!now.length) return;
    for (const request of now) {
      request.resolve(new Response(JSON.stringify({}), { status }));
    }
  }
}

function render(run: SceneRun): { hook: Hook; saved: SceneRun[] } {
  const saved: SceneRun[] = [];
  const page = {
    run,
    castScenes: [],
    updateRun: (next: SceneRun) => saved.push(next),
    applyServerPatch: () => {},
  } as unknown as Parameters<typeof useSceneRun>[1];
  const vm = { captureRunBundle: () => ({ run: { id: run.id } }) } as unknown as Parameters<
    typeof useSceneRun
  >[0];
  let hook: Hook | undefined;
  function Probe() {
    hook = useSceneRun(vm, page);
    return null;
  }
  renderToString(createElement(Probe));
  assert.ok(hook);
  return { hook, saved };
}

const prepared = (): SceneRun =>
  ({
    id: 'run-double-start',
    castId: 'cast-1',
    label: 'A run',
    items: [],
    maxTakes: 4,
    maxMinutes: 60,
    skipKept: false,
    state: 'prepared',
    log: [],
  }) as unknown as SceneRun;

const bundlePosts = () => posts.filter(url => url === '/api/scene-runs/bundle').length;
const startPosts = () => posts.filter(url => url === '/api/scene-runs/server').length;

describe('Start on a Scene run', () => {
  it('sends one bundle and one start when clicked twice quickly', async () => {
    const { hook, saved } = render(prepared());
    hook.start();
    hook.start();
    await answerAll();
    assert.equal(bundlePosts(), 1);
    assert.equal(startPosts(), 1);
    assert.deepEqual(
      saved.map(run => run.state),
      ['running']
    );
  });

  it('can be clicked again once a start the server refused has come back', async () => {
    const { hook } = render(prepared());
    hook.start();
    await answerAll(500);
    assert.equal(bundlePosts(), 1);
    assert.equal(startPosts(), 0);
    hook.start();
    await answerAll();
    assert.equal(bundlePosts(), 2);
    assert.equal(startPosts(), 1);
  });
});
