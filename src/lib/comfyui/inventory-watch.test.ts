import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createInventoryWatch,
  INVENTORY_FOCUS_MIN_GAP_MS,
  inventoryRecheckDelayMs,
  type InventoryWatchState,
} from './inventory-watch';
import type { ComfyInventoryRead } from './object-info-cache';
import type { ComfyUiModelLists } from './object-info';

const withFibo = { unets: ['fibo'] } as unknown as ComfyUiModelLists;
const withoutFibo = { unets: ['other'] } as unknown as ComfyUiModelLists;
const needs = (models: ComfyUiModelLists) => models.unets.includes('fibo');

/** A watch on fake timers: `answers` are returned in turn (the last one repeats). */
function harness(answers: ComfyInventoryRead[], opts: { hidden?: () => boolean } = {}) {
  let clock = 0;
  const timers: Array<{ at: number; run: () => void; id: number }> = [];
  let nextId = 1;
  /** Each ask: 'cache' (page cache allowed), 'page' (past it), 'server' (past the server's too). */
  const reads: Array<'cache' | 'page' | 'server'> = [];
  const states: InventoryWatchState[] = [];
  const watch = createInventoryWatch({
    read: async ({ fresh, forceServer }) => {
      reads.push(forceServer ? 'server' : fresh ? 'page' : 'cache');
      return answers[Math.min(reads.length - 1, answers.length - 1)]!;
    },
    needs,
    onState: state => states.push(state),
    now: () => clock,
    setTimer: (run, ms) => {
      const id = nextId++;
      timers.push({ at: clock + ms, run, id });
      return id;
    },
    clearTimer: id => {
      const at = timers.findIndex(timer => timer.id === id);
      if (at >= 0) timers.splice(at, 1);
    },
    ...(opts.hidden ? { isHidden: opts.hidden } : {}),
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    watch,
    reads,
    states,
    settle,
    pendingDelays: () => timers.map(timer => timer.at - clock),
    /** Move the clock to the next timer and run it. */
    async tick() {
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      assert.ok(next, 'a recheck is scheduled');
      clock = next.at;
      next.run();
      await settle();
    },
    advance(ms: number) {
      clock += ms;
    },
  };
}

describe('inventoryRecheckDelayMs', () => {
  it('backs off 15 s, 30 s, 60 s, then every 5 minutes', () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 9].map(inventoryRecheckDelayMs),
      [15_000, 30_000, 60_000, 300_000, 300_000, 300_000]
    );
  });
});

describe('createInventoryWatch', () => {
  it('asks once from the cache and stops when the answer has what is needed', async () => {
    const h = harness([{ state: 'ok', models: withFibo }]);
    h.watch.start();
    await h.settle();
    assert.deepEqual(h.reads, ['cache']);
    assert.deepEqual(h.states.at(-1), { kind: 'ready', has: true });
    assert.deepEqual(h.pendingDelays(), []);
  });

  it('asks again past the cache while ComfyUI is offline, and offers once it answers (#116)', async () => {
    const h = harness([
      { state: 'offline', detail: 'object_info timed out' },
      { state: 'offline' },
      { state: 'ok', models: withFibo },
    ]);
    h.watch.start();
    await h.settle();
    assert.deepEqual(h.states.at(-1), {
      kind: 'unreadable',
      reason: 'offline',
      detail: 'object_info timed out',
    });
    assert.deepEqual(h.pendingDelays(), [15_000]);
    await h.tick();
    assert.deepEqual(h.pendingDelays(), [30_000]);
    await h.tick();
    assert.deepEqual(h.reads, ['cache', 'server', 'server']);
    assert.deepEqual(h.states.at(-1), { kind: 'ready', has: true });
    assert.deepEqual(h.pendingDelays(), []);
  });

  it('asks again when the inventory came back without what is needed', async () => {
    const h = harness([
      { state: 'ok', models: withoutFibo },
      { state: 'ok', models: withoutFibo },
      { state: 'ok', models: withoutFibo },
      { state: 'ok', models: withoutFibo },
      { state: 'ok', models: withFibo },
    ]);
    h.watch.start();
    await h.settle();
    assert.deepEqual(h.states.at(-1), { kind: 'ready', has: false });
    const delays: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      delays.push(h.pendingDelays()[0]!);
      await h.tick();
    }
    assert.deepEqual(delays, [15_000, 30_000, 60_000, 300_000]);
    assert.deepEqual(h.states.at(-1), { kind: 'ready', has: true });
  });

  it("the 5-minute asks go past the page's cache only, the early ones past the server's too", async () => {
    const h = harness([{ state: 'ok', models: withoutFibo }]);
    h.watch.start();
    await h.settle();
    for (let i = 0; i < 5; i += 1) await h.tick();
    assert.deepEqual(h.reads, ['cache', 'server', 'server', 'server', 'page', 'page']);
    assert.deepEqual(h.pendingDelays(), [300_000]);
  });

  it('holds the 5-minute asks while the tab is hidden, and resumes when it shows', async () => {
    let hidden = false;
    const h = harness([{ state: 'ok', models: withoutFibo }], { hidden: () => hidden });
    h.watch.start();
    await h.settle();
    await h.tick();
    await h.tick();
    hidden = true;
    await h.tick();
    assert.equal(h.reads.length, 4);
    assert.deepEqual(h.pendingDelays(), [], 'no 5-minute ask while hidden');
    // Shown again soon after the last ask: the focus recheck is skipped, the 5-minute ask resumes.
    hidden = false;
    h.watch.recheck('focus');
    assert.deepEqual(h.pendingDelays(), [300_000]);
    // Hidden then shown long after: asked at once, past the page's cache only (after the first
    // minute a focus uses the server's own change check); Retry still goes past both.
    hidden = true;
    await h.tick();
    assert.deepEqual(h.pendingDelays(), []);
    h.advance(3_600_000);
    hidden = false;
    h.watch.recheck('focus');
    await h.settle();
    h.watch.recheck('retry');
    await h.settle();
    assert.deepEqual(h.reads, ['cache', 'server', 'server', 'server', 'page', 'page', 'server']);
  });

  it('rechecks at once on Retry and on focus, but not on a focus right after an ask', async () => {
    const h = harness([{ state: 'error', detail: 'HTTP 429' }, { state: 'ok', models: withFibo }]);
    h.watch.start();
    await h.settle();
    h.watch.recheck('focus');
    await h.settle();
    assert.equal(h.reads.length, 1, 'a focus within the gap is skipped');
    h.advance(INVENTORY_FOCUS_MIN_GAP_MS);
    h.watch.recheck('focus');
    await h.settle();
    assert.deepEqual(h.reads, ['cache', 'server']);
    assert.deepEqual(h.states.at(-1), { kind: 'ready', has: true });

    const r = harness([{ state: 'offline' }, { state: 'ok', models: withFibo }]);
    r.watch.start();
    await r.settle();
    r.watch.recheck('retry');
    assert.deepEqual(r.states.at(-1), { kind: 'checking' });
    await r.settle();
    assert.deepEqual(r.states.at(-1), { kind: 'ready', has: true });
    assert.deepEqual(r.pendingDelays(), [], 'the backoff timer was cancelled');
  });

  it('says which saved address the server refused', async () => {
    const h = harness([
      { state: 'ok', models: withFibo, refusedAddress: 'http://10.0.0.9:8188' },
    ]);
    h.watch.start();
    await h.settle();
    assert.deepEqual(h.states.at(-1), {
      kind: 'ready',
      has: true,
      refusedAddress: 'http://10.0.0.9:8188',
    });
  });

  it('does nothing more once stopped', async () => {
    const h = harness([{ state: 'offline' }]);
    h.watch.start();
    await h.settle();
    h.watch.stop();
    assert.deepEqual(h.pendingDelays(), []);
    h.watch.recheck('retry');
    await h.settle();
    assert.equal(h.reads.length, 1);
  });
});
