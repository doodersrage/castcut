/**
 * #1130: automatic sending of held Best jobs doesn't ask for ComfyUI's state round and round.
 * The real sender, health poll, useSystemTrayState and HeldBestAutoFlush, run by React on a page
 * with no elements; the server is a stand-in whose health answer takes 30 ms. No IndexedDB here:
 * the held list is read again from localStorage.
 *
 * Goes in src/components/. The stand-in page stays until the process ends: late timers need it.
 * After a poll, one more health read is allowed (the sender's own).
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { createElement, useEffect, useState } from 'react';
import type { RawHealthResponse } from '../lib/storage/shared-health-poll';

mock.module('../lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

const HELD_KEY = 'prompt-studio.held-max-jobs.v1';
const kept = new Map<string, string>();
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
let healthReads = 0;
let prompts: string[] = [];
let refuse = false;
/** Set: a health read waits for this before it answers. */
let healthGate: Promise<unknown> | null = null;

function setLocks(on: boolean) {
  const locks = {
    request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}),
  };
  const value = { userAgent: 'test', ...(on ? { locks } : {}) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
}

before(() => {
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/film', search: '', hash: '', href: 'http://localhost/film' },
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    // The polls are made by hand.
    setInterval: () => 1,
    clearTimeout,
    clearInterval: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  // No WebSocket: a send would open one to the ComfyUI on this machine.
  const values = {
    window: view,
    document: doc,
    BroadcastChannel: undefined,
    WebSocket: undefined,
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/api/health')) {
      healthReads += 1;
      await (healthGate ?? pause(30));
      return Response.json({ comfyui: { ok: true, queuePending: 0, queueRunning: 0 } });
    }
    if (/\/api\/comfyui($|\?)/.test(url) && init?.method === 'POST') {
      prompts.push((JSON.parse(String(init.body)) as { prompt: string }).prompt);
      if (refuse) return Response.json({ error: 'refused' }, { status: 500 });
      const promptId = `job-${prompts.length}`;
      return Response.json({ ok: true, promptId, comfyUrl: 'http://127.0.0.1:8188' });
    }
    return Response.json({});
  }) as typeof fetch;
});

async function page() {
  const { createRoot } = await import('react-dom/client');
  const { useSystemTrayState } = await import('../hooks/useSystemTrayState');
  const { default: HeldBestAutoFlush } = await import('./queue/HeldBestAutoFlush');
  const { scheduleAfterCommit } = await import('../lib/batch/schedule-after-commit');
  const { refreshSharedHealth, subscribeSharedHealth } =
    await import('../lib/storage/shared-health-poll');
  /** What AppStatusLine does with the health poll and the held list. */
  function Page() {
    const { heldJobs } = useSystemTrayState({ pollAssets: false });
    const [rawHealth, setRawHealth] = useState<RawHealthResponse>(null);
    useEffect(
      () => subscribeSharedHealth(data => scheduleAfterCommit(() => setRawHealth(data)), 20_000),
      []
    );
    return createElement(HeldBestAutoFlush, { rawHealth, heldJobs });
  }
  const root = createRoot(
    Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    }) as never
  );
  root.render(createElement(Page));
  return { root, poll: () => refreshSharedHealth({ force: true }) };
}

async function start(locks: boolean) {
  setLocks(locks);
  const held = await import('../lib/queue/held-max-queue');
  const flush = await import('../lib/queue/flush-held-best');
  const db = await import('../lib/gallery/db-store');
  const scope = await import('../lib/user/scope');
  const cache = await import('../lib/settings/cache');
  const storage = await import('../lib/storage/browser-storage');
  await db.awaitFullGalleryHydration();
  flush.resetHeldBestFlushState();
  held.clearHeldMaxJobs();
  prompts = [];
  refuse = false;
  healthGate = null;
  const generate = (prompt: string) =>
    held.holdMaxGenerateJob({ prompt, model: 'qwen-rapid-aio-sfw', tool: 'image', rating: '' });
  /** A held upscale of a take that is another account's. */
  const notMine = async () => {
    scope.setActiveUserScope(null);
    // One of this account's own too: with none, the old localStorage copy stands in.
    const take = { prompt: 'x', status: 'completed', queuedAt: 1 };
    db.setGalleryCache([
      { ...take, id: 'theirs', userId: 'u-a', promptId: 'p1' },
      { ...take, id: 'mine', userId: 'u-b', promptId: 'p2' },
    ] as never);
    scope.setActiveUserScope({ id: 'u-b', username: 'b' });
    await db.reloadGalleryForActiveUser();
    held.holdMaxGalleryEnhance({
      entry: { id: 'theirs', model: 'qwen-rapid-aio-sfw', tool: 'image' } as never,
      kind: 'upscale',
      qualityProfile: 'max',
    });
  };
  return { held, flush, cache, storage, generate, notMine };
}

type Setup = Awaited<ReturnType<typeof start>>;
const CASES: {
  name: string;
  hold: (s: Setup) => unknown;
  /** Done right after the page shows, before the first health answer. */
  shown?: (s: Setup) => unknown;
  /** Done once the page has settled, before the next poll. */
  then?: (s: Setup) => unknown;
  sent: string[];
  left: number;
}[] = [
  { name: 'no held job', hold: () => undefined, sent: [], left: 0 },
  {
    name: 'a job that failed',
    hold: s => {
      refuse = true;
      s.generate('fails');
    },
    sent: ['fails'],
    left: 1,
  },
  { name: 'a job that is kept', hold: s => s.notMine(), sent: [], left: 1 },
  {
    name: 'a kept job, then a new one',
    hold: s => s.notMine(),
    then: s => s.generate('new'),
    sent: ['new'],
    left: 1,
  },
  {
    name: 'a job another tab sent meanwhile',
    hold: s => {
      s.generate('sent there');
      healthGate = pause(300);
    },
    // Out of the stored list with nobody told here: this page still shows it.
    shown: s => {
      s.storage.writeBrowserValue(HELD_KEY, []);
      healthGate = null;
    },
    sent: [],
    left: 0,
  },
];

describe('automatic sending asks for health once more at most', () => {
  for (const locks of [true, false]) {
    for (const row of CASES) {
      it(`${row.name}, ${locks ? 'with' : 'without'} locks`, async () => {
        const setup = await start(locks);
        await row.hold(setup);
        healthReads = 0;
        const { root, poll } = await page();
        try {
          await pause(50);
          row.shown?.(setup);
          // A send waits about 2 s for the live preview first.
          await pause(3000);
          const first = healthReads;
          await row.then?.(setup);
          if (row.then) await pause(3000);
          healthReads = 0;
          await poll();
          await pause(1000);
          const later = healthReads;
          console.log(
            `READS ${row.name} | locks ${locks} | at the start: ${first} | 1 s after a poll: ${later}` +
              ` | sent ${JSON.stringify(prompts)} | held ${setup.held.listHeldMaxJobs().length}` +
              ` | reason ${setup.flush.getLastHeldBestFlushError()}`
          );
          assert.deepEqual(prompts, row.sent);
          assert.equal(setup.held.listHeldMaxJobs().length, row.left);
          assert.ok(first <= 3, `${first} health reads at the start`);
          assert.ok(later <= 2, `${later} health reads after one poll`);
        } finally {
          root.unmount();
          setup.held.clearHeldMaxJobs();
          await pause(100);
        }
      });
    }
  }
});

// Takes 20 s: the sender's own limit is 15 s. HELD_SLOW=1 runs it.
describe('a health read that ends after the limit', { skip: !process.env.HELD_SLOW }, () => {
  it('sends nothing on it, and the job goes at the next good read', async () => {
    const setup = await start(true);
    setup.generate('late');
    let open = () => {};
    const { root, poll } = await (async () => {
      healthGate = null;
      const shown = page();
      // The page's first read answers; the sender's own doesn't.
      await pause(25);
      healthGate = new Promise<void>(done => (open = done));
      return shown;
    })();
    try {
      await pause(15_500);
      const during = [...prompts];
      const busy = await setup.flush.flushHeldBestJobs(undefined, { auto: false });
      console.log('LATE before the answer', during, '| a manual press then:', busy.message);
      healthGate = null;
      open();
      await pause(300);
      await poll();
      await pause(3500);
      console.log('LATE after the answer', prompts, 'held', setup.held.listHeldMaxJobs().length);
      assert.deepEqual(during, []);
      assert.deepEqual(prompts, ['late']);
    } finally {
      root.unmount();
    }
  });
});
