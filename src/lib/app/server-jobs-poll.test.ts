/**
 * The shared poller for the server's long jobs (App-wide item 2, PR 2): one fetch for every
 * subscriber; 30 s idle, 10 s while a job is going, 4 s while the panel is open; nothing while
 * the page is hidden; ETag sent back; a 429 waits; unknown is its own state.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createServerJobsPoller,
  serverJobsDelayMs,
  serverJobsNotCountedHere,
  SERVER_JOBS_ACTIVE_MS,
  SERVER_JOBS_IDLE_MS,
  SERVER_JOBS_OPEN_MS,
  type ServerJobRow,
  type ServerJobsCounts,
  type ServerJobsSnapshot,
} from './server-jobs-poll';

const counts = (live: number, active = live, byKind: Record<string, number> = {}): ServerJobsCounts => ({
  live,
  active,
  waiting: live - active,
  byKind,
});

/** A stand-in page: a clock, timers run by hand, a visibility switch, a scripted server. */
function rig(answers: Array<() => Response | Promise<Response>>) {
  let now = 1_000_000;
  let visible = true;
  let onVisibility: (() => void) | null = null;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextTimer = 1;
  const asks: Array<{ url: string; etag: string | null }> = [];
  const poller = createServerJobsPoller({
    fetch: async (url, init) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      asks.push({ url, etag: headers['If-None-Match'] ?? null });
      const next = answers.shift();
      if (!next) throw new Error('no answer scripted');
      return next();
    },
    now: () => now,
    setTimeout: (run, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: id => {
      timers.delete(id as number);
    },
    visible: () => visible,
    onVisibilityChange: run => {
      onVisibility = run;
      return () => {
        onVisibility = null;
      };
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    poller,
    asks,
    /** The delay of the one timer waiting (null: none). */
    pending(): number | null {
      const [first] = [...timers.values()];
      return first ? first.at - now : null;
    },
    timerCount: () => timers.size,
    /** Move the clock on and run what is due. */
    async advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers.entries()]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
      await settle();
      await settle();
    },
    async setVisible(next: boolean) {
      visible = next;
      onVisibility?.();
      await settle();
      await settle();
    },
    settle: async () => {
      await settle();
      await settle();
    },
  };
}

const json = (body: unknown, etag = 'W/"a"') =>
  new Response(JSON.stringify(body), { status: 200, headers: { ETag: etag } });
const SOURCE = {
  url: '/api/jobs',
  count: (body: unknown) => {
    const value = body as { live?: number; active?: number } | null;
    return typeof value?.live === 'number' ? counts(value.live, value.active ?? value.live) : null;
  },
};

describe('how often the server’s jobs are asked for', () => {
  const known = (live: number, active: number): ServerJobsSnapshot => ({
    state: 'known',
    counts: counts(live, active),
  });
  it('30 s idle, 10 s while one is going, 4 s while the panel is open', () => {
    assert.equal(serverJobsDelayMs({ open: false, snapshot: { state: 'unknown' } }), SERVER_JOBS_IDLE_MS);
    assert.equal(serverJobsDelayMs({ open: false, snapshot: known(0, 0) }), 30_000);
    assert.equal(serverJobsDelayMs({ open: false, snapshot: known(2, 1) }), SERVER_JOBS_ACTIVE_MS);
    // Only waiting for a person: nothing moves until they answer.
    assert.equal(serverJobsDelayMs({ open: false, snapshot: known(1, 0) }), 30_000);
    assert.equal(serverJobsDelayMs({ open: true, snapshot: known(0, 0) }), SERVER_JOBS_OPEN_MS);
  });

  it('a 429 waits its Retry-After, never less than the idle time', () => {
    assert.equal(serverJobsDelayMs({ open: true, snapshot: known(1, 1), retryAfterMs: 5_000 }), 30_000);
    assert.equal(serverJobsDelayMs({ open: true, snapshot: known(1, 1), retryAfterMs: 90_000 }), 90_000);
  });

  it('at its fastest it stays well under the 120 a minute the server allows a user', () => {
    assert.ok(60_000 / SERVER_JOBS_OPEN_MS <= 15);
  });
});

describe('the shared poller', () => {
  it('nothing is asked without a source, or with nobody following', async () => {
    const page = rig([]);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    assert.equal(page.asks.length, 0);
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown' });
    stop();
    page.poller.setSource(SOURCE);
    await page.settle();
    assert.equal(page.asks.length, 0, 'registered, but nobody follows: nothing asked');
  });

  it('one ask for every subscriber; then every 30 s idle, every 10 s while one is going', async () => {
    const page = rig([() => json({ live: 0 }), () => json({ live: 1 }), () => json({ live: 1 })]);
    page.poller.setSource(SOURCE);
    const seen: ServerJobsSnapshot[] = [];
    const stopA = page.poller.subscribe(snapshot => seen.push(snapshot));
    const stopB = page.poller.subscribe(() => undefined);
    await page.settle();
    assert.equal(page.asks.length, 1, 'two subscribers, one ask');
    assert.deepEqual(page.poller.snapshot(), { state: 'known', counts: counts(0) });
    assert.equal(page.pending(), 30_000);
    await page.advance(30_000);
    assert.equal(page.asks.length, 2);
    assert.equal(page.pending(), 10_000, 'a job is going: every 10 s');
    await page.advance(10_000);
    assert.equal(page.asks.length, 3);
    assert.equal(seen.length, 2, 'told on a change only (0 → 1), not on the same answer');
    stopA();
    stopB();
    assert.equal(page.timerCount(), 0, 'nobody follows: the timer stops');
  });

  it('the panel open: every 4 s; closed again: back to its pace', async () => {
    const page = rig(Array.from({ length: 5 }, () => () => json({ live: 0 })));
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    const stopOpen = page.poller.subscribe(() => undefined, { open: true });
    await page.settle();
    assert.equal(page.asks.length, 1, 'opened right after an ask: not asked again at once');
    assert.equal(page.pending(), 4_000);
    await page.advance(4_000);
    assert.equal(page.asks.length, 2);
    stopOpen();
    assert.equal(page.pending(), 30_000);
    stop();
  });

  it('hidden: nothing asked; shown again: asked once, then its pace', async () => {
    const page = rig([() => json({ live: 1 }), () => json({ live: 0 })]);
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.setVisible(false);
    assert.equal(page.timerCount(), 0);
    // Opening the panel while hidden (another view subscribing) starts nothing either.
    const stopOpen = page.poller.subscribe(() => undefined, { open: true });
    await page.advance(120_000);
    assert.equal(page.timerCount(), 0);
    assert.equal(page.asks.length, 1, 'nothing while hidden');
    stopOpen();
    await page.setVisible(true);
    assert.equal(page.asks.length, 2, 'shown: asked at once');
    assert.equal(page.pending(), 30_000);
    stop();
  });

  it('sends its ETag back; a 304 keeps the counts', async () => {
    const page = rig([() => json({ live: 2 }, 'W/"x1"'), () => new Response(null, { status: 304 })]);
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.advance(10_000);
    assert.deepEqual(
      page.asks.map(ask => ask.etag),
      [null, 'W/"x1"']
    );
    assert.deepEqual(page.poller.snapshot(), { state: 'known', counts: counts(2) });
    stop();
  });

  it('a 429 waits its Retry-After and keeps the counts, marked stale', async () => {
    const page = rig([
      () => json({ live: 1 }),
      () => new Response('{}', { status: 429, headers: { 'Retry-After': '60' } }),
    ]);
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.advance(10_000);
    assert.deepEqual(page.poller.snapshot(), { state: 'known', counts: counts(1), stale: true });
    assert.equal(page.pending(), 60_000);
    stop();
  });

  it('refused, or an answer that isn’t one: unknown — never a made-up zero', async () => {
    const page = rig([
      () => json({ live: 3 }),
      () => new Response('{"error":"Sign in"}', { status: 401 }),
      () => json({ nonsense: true }),
    ]);
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.advance(10_000);
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown', failed: true });
    await page.advance(30_000);
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown', failed: true });
    assert.equal(page.asks[2]?.etag, null, 'no ETag kept from before the refusal');
    stop();
  });

  it('not reached: the last counts, marked stale', async () => {
    const page = rig([
      () => json({ live: 1 }),
      () => {
        throw new TypeError('fetch failed');
      },
    ]);
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.advance(10_000);
    assert.deepEqual(page.poller.snapshot(), { state: 'known', counts: counts(1), stale: true });
    stop();
  });

  it('not answered yet is not the same as could not check (both unknown, never zero)', async () => {
    const page = rig([
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response('{}', { status: 429, headers: { 'Retry-After': '1' } }),
      () => json({ live: 0 }),
    ]);
    page.poller.setSource(SOURCE);
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown' }, 'not asked yet');
    const seen: ServerJobsSnapshot[] = [];
    const stop = page.poller.subscribe(snapshot => seen.push(snapshot));
    await page.settle();
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown', failed: true }, 'not reached');
    await page.advance(30_000);
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown', failed: true }, 'busy (429)');
    assert.equal(seen.length, 1, 'the same failure twice: told once');
    await page.advance(30_000);
    assert.deepEqual(page.poller.snapshot(), { state: 'known', counts: counts(0) });
    stop();
  });

  it('refresh asks at most once in 2 s', async () => {
    const page = rig([() => json({ live: 0 }), () => json({ live: 1 })]);
    page.poller.setSource(SOURCE);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.poller.refresh();
    assert.equal(page.asks.length, 1);
    await page.advance(2_000);
    await page.poller.refresh();
    assert.equal(page.asks.length, 2);
    stop();
  });
});

describe('the server’s jobs the page doesn’t count already', () => {
  it('a clip tool this browser follows is counted once', () => {
    const snapshot: ServerJobsSnapshot = {
      state: 'known',
      counts: counts(3, 3, { clip: 1, writer: 2 }),
    };
    assert.equal(serverJobsNotCountedHere(snapshot, { runningClipJobs: 0 }), 3);
    assert.equal(serverJobsNotCountedHere(snapshot, { runningClipJobs: 1 }), 2);
    // Another tab's clip job: the server's has one, this page follows two (an old one).
    assert.equal(serverJobsNotCountedHere(snapshot, { runningClipJobs: 2 }), 2);
  });

  it('unknown: none (the tray says nothing of the server)', () => {
    assert.equal(serverJobsNotCountedHere({ state: 'unknown' }, { runningClipJobs: 0 }), 0);
  });
});

describe('the server’s jobs, listed (a source that lists them)', () => {
  const row = (key: string, state: ServerJobRow['state'], progress: number | null = null): ServerJobRow => ({
    key,
    kind: 'writer',
    label: 'Writing the episode',
    state,
    progress,
    startedAt: 1,
  });
  const LISTING = {
    ...SOURCE,
    list: (body: unknown) => {
      const value = body as { rows?: ServerJobRow[] } | null;
      return Array.isArray(value?.rows) ? value.rows : null;
    },
  };

  it('the rows come with the counts; a moving progress is a change, the same answer isn’t', async () => {
    const page = rig([
      () => json({ live: 1, rows: [row('a', 'running', 0.2)] }),
      () => json({ live: 1, rows: [row('a', 'running', 0.2)] }),
      () => json({ live: 1, rows: [row('a', 'running', 0.6)] }),
    ]);
    page.poller.setSource(LISTING);
    const seen: ServerJobsSnapshot[] = [];
    const stop = page.poller.subscribe(snapshot => seen.push(snapshot));
    await page.settle();
    assert.deepEqual(page.poller.snapshot(), {
      state: 'known',
      counts: counts(1),
      jobs: [row('a', 'running', 0.2)],
    });
    await page.advance(10_000);
    assert.equal(seen.length, 1, 'the same rows: not told again');
    await page.advance(10_000);
    assert.equal(seen.length, 2);
    const last = page.poller.snapshot();
    assert.equal(last.state === 'known' && last.jobs?.[0]?.progress, 0.6);
    stop();
  });

  it('rows that aren’t a list: could not check (not an empty list)', async () => {
    const page = rig([() => json({ live: 0, rows: 'x' })]);
    page.poller.setSource(LISTING);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    assert.deepEqual(page.poller.snapshot(), { state: 'unknown', failed: true });
    stop();
  });

  it('stale keeps the rows; the next 304 clears stale and keeps them', async () => {
    const page = rig([
      () => json({ live: 1, rows: [row('a', 'queued')] }, 'W/"r1"'),
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response(null, { status: 304 }),
    ]);
    page.poller.setSource(LISTING);
    const stop = page.poller.subscribe(() => undefined);
    await page.settle();
    await page.advance(10_000);
    assert.deepEqual(page.poller.snapshot(), {
      state: 'known',
      counts: counts(1),
      jobs: [row('a', 'queued')],
      stale: true,
    });
    await page.advance(10_000);
    assert.deepEqual(page.poller.snapshot(), {
      state: 'known',
      counts: counts(1),
      jobs: [row('a', 'queued')],
    });
    stop();
  });
});
