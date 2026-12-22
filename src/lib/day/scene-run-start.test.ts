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
import { plateCutoutWait } from '@/lib/day/run-start-cutout';
import { pageAdultBundleSetting } from '@/lib/day/run-bundle';

type Hook = ReturnType<typeof useSceneRun>;
type Pending = { url: string; resolve: (response: Response) => void };

const realFetch = globalThis.fetch;
let posts: string[] = [];
let bodies: string[] = [];
let pending: Pending[] = [];

beforeEach(() => {
  posts = [];
  bodies = [];
  pending = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posts.push(url);
      bodies.push(typeof init.body === 'string' ? init.body : '');
    }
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

type Cutout = { isolateSubject?: boolean; isolatePending?: boolean; isolateBusy?: boolean };

function render(
  run: SceneRun,
  cutout: Cutout = {},
  capture: () => unknown = () => ({ run: { id: run.id } })
): { hook: Hook; saved: SceneRun[] } {
  const saved: SceneRun[] = [];
  const page = {
    run,
    castScenes: [],
    updateRun: (next: SceneRun) => saved.push(next),
    applyServerPatch: () => {},
  } as unknown as Parameters<typeof useSceneRun>[1];
  // The same object the hook reads through its vm ref: a test changes `cutout` and Start sees it.
  const vm = Object.assign(cutout, {
    captureRunBundle: capture,
  }) as unknown as Parameters<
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

  describe("with the plate's cut-out not ready", () => {
    const timings = { ...plateCutoutWait };
    beforeEach(() => Object.assign(plateCutoutWait, { limitMs: 200, intervalMs: 5, stuckMs: 60 }));
    afterEach(() => Object.assign(plateCutoutWait, timings));
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    it('waits for a cut-out in progress, then sends the run', async () => {
      const cutout: Cutout = { isolateSubject: true, isolatePending: true, isolateBusy: true };
      const { hook, saved } = render(prepared(), cutout);
      hook.start();
      await wait(30);
      await answerAll();
      // Nothing sent while the cut-out is being made: a run started now fails every shot.
      assert.equal(bundlePosts(), 0);
      assert.equal(startPosts(), 0);
      Object.assign(cutout, { isolatePending: false, isolateBusy: false });
      await wait(30);
      await answerAll();
      assert.equal(bundlePosts(), 1);
      assert.equal(startPosts(), 1);
      assert.deepEqual(
        saved.map(run => run.state),
        ['running']
      );
    });

    it('sends nothing when the cut-out is not ready within the limit, and says so', async () => {
      const { hook, saved } = render(prepared(), {
        isolateSubject: true,
        isolatePending: true,
        isolateBusy: true,
      });
      hook.start();
      await wait(300);
      await answerAll();
      assert.equal(bundlePosts(), 0);
      assert.equal(startPosts(), 0);
      assert.equal(saved.at(-1)?.state, 'prepared');
      assert.match(saved.at(-1)?.stopReason ?? '', /cut-out isn.t ready/);
    });

    it('sends nothing when the cut-out stopped without a cut-out (failed or never ran)', async () => {
      const { hook, saved } = render(prepared(), {
        isolateSubject: true,
        isolatePending: true,
        isolateBusy: false,
      });
      hook.start();
      await wait(150);
      await answerAll();
      assert.equal(bundlePosts(), 0);
      assert.equal(startPosts(), 0);
      // Start can't make a stopped cut-out go again: it says what does, not "Start tries again".
      const reason = saved.at(-1)?.stopReason ?? '';
      assert.match(reason, /cut-out didn.t finish/);
      assert.match(reason, /turn Cut out background off and on to try again, or leave it off/);
      assert.doesNotMatch(reason, /isn.t ready/);
    });

    it('sends nothing when the run is cancelled while Start waits for the cut-out', async () => {
      const cutout: Cutout = { isolateSubject: true, isolatePending: true, isolateBusy: true };
      const { hook, saved } = render({ ...prepared(), state: 'paused' } as SceneRun, cutout);
      hook.start();
      await wait(20);
      hook.stop('cancel');
      Object.assign(cutout, { isolatePending: false, isolateBusy: false });
      await wait(30);
      await answerAll();
      assert.equal(bundlePosts(), 0);
      assert.equal(startPosts(), 0);
      assert.equal(saved.at(-1)?.state, 'cancelled');
    });

    it('starts at once when Isolate is off, or the cut-out is done', async () => {
      for (const cutout of [
        { isolateSubject: false, isolatePending: true, isolateBusy: true },
        { isolateSubject: true, isolatePending: false, isolateBusy: false },
      ]) {
        posts = [];
        const { hook } = render(prepared(), cutout);
        hook.start();
        await answerAll();
        assert.equal(bundlePosts(), 1, JSON.stringify(cutout));
        assert.equal(startPosts(), 1, JSON.stringify(cutout));
      }
    });
  });
});

// Render the short mounts its runner (ShortRun) and starts the run at once, before that runner's
// Adult status (read from /api/health) has answered: the bundle said Adult off, and the server
// refused every take of an Adult Short on an install with Adult on (2026-12-12).
describe('Start on an adult run before the page’s Adult status loaded', () => {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const sentBundles = () =>
    posts
      .map((url, i) => (url === '/api/scene-runs/bundle' ? JSON.parse(bodies[i]).bundle : null))
      .filter(Boolean) as Array<{ settings: { intimateEnabled: boolean; intimateUnknown?: true } }>;

  it('waits for the status, then sends what the server said', async () => {
    const status = { enabled: false, ready: false, checked: false };
    const vmState: Cutout & { adultReady?: boolean } = { adultReady: false };
    const { hook } = render(prepared(), vmState, () => ({
      settings: { dayMood: 'intimate', ...pageAdultBundleSetting(status) },
      scenes: [],
    }));
    hook.start();
    await wait(50);
    // Nothing sent while the status loads.
    assert.equal(bundlePosts(), 0);
    Object.assign(status, { enabled: true, ready: true, checked: true });
    vmState.adultReady = true;
    await wait(300);
    await answerAll();
    assert.equal(bundlePosts(), 1);
    assert.equal(sentBundles()[0].settings.intimateEnabled, true);
    assert.equal(startPosts(), 1);
  });
});
