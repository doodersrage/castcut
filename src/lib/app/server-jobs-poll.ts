/**
 * One shared poller for the server's long jobs (App-wide item 2, PR 2): how many are going, for
 * the app frame's jobs chip and tray (ActiveJobsChip, SystemTray). Like shared-health-poll.ts,
 * every subscriber shares one fetch and one timer.
 *
 * Shared code names no endpoint: a feature registers its source (Castcut's Play registers
 * GET /api/jobs and how to count its answer, lib/play/features.ts). With none registered (the
 * classic Studio app) nothing is fetched and the count stays unknown.
 *
 * When it asks:
 * - every 30 s when nothing is going (idle);
 * - every 10 s while a job is queued or running;
 * - every 4 s while a subscriber has the jobs panel open;
 * - never while the page is hidden; once when it is shown again.
 * Each ask sends the last ETag (a 304 costs next to nothing). A 429 waits for its Retry-After
 * (at least the idle time); the fastest rate, 15 a minute, stays well under the 120 a minute
 * per user the server allows.
 *
 * Its answer has three states (no silent fallbacks): counts, or `unknown` until the first answer
 * and after a refusal or failure (the count it had is kept, marked stale, after a failed ask).
 * `unknown` says whether an ask failed (`failed`), so a view can tell "checking" from "could not
 * check"; neither is shown as zero.
 *
 * A source may also list the jobs (PR 3 and 4: the tray's "On the server" section, the Queue
 * page's): a fixed shape, {@link ServerJobRow}, that carries a fixed label and never a prompt,
 * script text, file name, URL, picture or raw error.
 */

/** How many of the server's jobs are going, as the registered source counts them. */
export type ServerJobsCounts = {
  /** Queued, running or waiting for a person. */
  live: number;
  /** Queued or running (the poll is quicker while any are). */
  active: number;
  /** Waiting for a person (the autopilot's review point…). */
  waiting: number;
  /** Live jobs by kind (the chip leaves out what the page already counts). */
  byKind: Record<string, number>;
};

/** Where a job is (`waiting`: for a person; `stopped`: ended before its end). */
export type ServerJobState =
  'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'cancelled';

/** One of the server's jobs, as a view lists it (the registered source builds these). */
export type ServerJobRow = {
  /** Stable for this job, and nothing else. */
  key: string;
  /** The source's kind (the tray leaves out clip jobs it lists itself: `clip`). */
  kind: string;
  /** What it is, from the source's fixed list. */
  label: string;
  state: ServerJobState;
  /** 0–1 when known, else null. */
  progress: number | null;
  /** When it started (ms), when known. */
  startedAt: number | null;
  /** Stopped because the server restarted while it ran. */
  restarted?: boolean;
  /** Whose it is (an administrator's view of someone else's job). */
  user?: string;
};

export type ServerJobsSnapshot =
  /** `failed`: the last ask was refused or failed (else: not answered yet). */
  | { state: 'unknown'; failed?: true }
  /**
   * `stale`: the last ask failed; these are the counts from the one before.
   * `jobs`: the jobs themselves, when the source lists them.
   */
  | { state: 'known'; counts: ServerJobsCounts; jobs?: readonly ServerJobRow[]; stale?: boolean };

export type ServerJobsSource = {
  /** Where to ask (same origin). */
  url: string;
  /** The counts in an answer's JSON; null when it isn't one. */
  count: (body: unknown) => ServerJobsCounts | null;
  /** The jobs in an answer's JSON (newest live first, as the server orders them). */
  list?: (body: unknown) => ServerJobRow[] | null;
};

/** Unknown (one object: what the server renders, and the start). */
export const SERVER_JOBS_UNKNOWN: ServerJobsSnapshot = Object.freeze({ state: 'unknown' as const });
const UNKNOWN = SERVER_JOBS_UNKNOWN;
const UNKNOWN_FAILED: ServerJobsSnapshot = Object.freeze({
  state: 'unknown' as const,
  failed: true as const,
});

export const SERVER_JOBS_IDLE_MS = 30_000;
export const SERVER_JOBS_ACTIVE_MS = 10_000;
export const SERVER_JOBS_OPEN_MS = 4_000;
/** Shown again, or subscribed again, sooner than this after an ask: no second ask. */
export const SERVER_JOBS_MIN_GAP_MS = 2_000;

/** How long until the next ask. */
export function serverJobsDelayMs(input: {
  open: boolean;
  snapshot: ServerJobsSnapshot;
  /** A 429's Retry-After, in ms. */
  retryAfterMs?: number;
}): number {
  const base = input.open
    ? SERVER_JOBS_OPEN_MS
    : input.snapshot.state === 'known' && input.snapshot.counts.active > 0
      ? SERVER_JOBS_ACTIVE_MS
      : SERVER_JOBS_IDLE_MS;
  return input.retryAfterMs != null ? Math.max(input.retryAfterMs, SERVER_JOBS_IDLE_MS) : base;
}

type Timer = unknown;

export type ServerJobsPollerDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  setTimeout: (run: () => void, ms: number) => Timer;
  clearTimeout: (timer: Timer) => void;
  /** Whether the page is shown. */
  visible: () => boolean;
  /** Call `run` when the page is shown or hidden; returns how to stop. */
  onVisibilityChange: (run: () => void) => () => void;
};

type Listener = { open: boolean; onChange: (snapshot: ServerJobsSnapshot) => void };

const sameCounts = (a: ServerJobsCounts, b: ServerJobsCounts) =>
  a.live === b.live &&
  a.active === b.active &&
  a.waiting === b.waiting &&
  JSON.stringify(a.byKind) === JSON.stringify(b.byKind);

/** A poller (one per page; tests make their own with stand-in deps). */
export function createServerJobsPoller(deps: ServerJobsPollerDeps) {
  let source: ServerJobsSource | null = null;
  const listeners = new Map<symbol, Listener>();
  let snapshot: ServerJobsSnapshot = UNKNOWN;
  let etag: string | null = null;
  let timer: Timer | null = null;
  let inFlight: Promise<void> | null = null;
  let lastAskAt = -Infinity;
  let retryAfterMs: number | undefined;
  let stopVisibility: (() => void) | null = null;

  const anyOpen = () => [...listeners.values()].some(listener => listener.open);

  function publish(next: ServerJobsSnapshot): void {
    const same =
      next.state === snapshot.state &&
      (next.state === 'unknown'
        ? next.failed === (snapshot as { failed?: true }).failed
        : snapshot.state === 'known' &&
          next.stale === snapshot.stale &&
          sameCounts(next.counts, snapshot.counts) &&
          JSON.stringify(next.jobs) === JSON.stringify(snapshot.jobs));
    // The same counts keep the same object (useSyncExternalStore compares it).
    if (same) return;
    snapshot = next;
    for (const listener of listeners.values()) listener.onChange(snapshot);
  }

  function clear(): void {
    if (timer != null) deps.clearTimeout(timer);
    timer = null;
  }

  function schedule(): void {
    clear();
    if (!source || listeners.size === 0 || !deps.visible()) return;
    const wait = serverJobsDelayMs({ open: anyOpen(), snapshot, retryAfterMs });
    const due = Math.max(0, lastAskAt + wait - deps.now());
    timer = deps.setTimeout(() => {
      timer = null;
      void ask();
    }, due);
  }

  async function askOnce(from: ServerJobsSource): Promise<void> {
    lastAskAt = deps.now();
    retryAfterMs = undefined;
    let response: Response;
    try {
      response = await deps.fetch(from.url, {
        headers: etag ? { 'If-None-Match': etag } : {},
        cache: 'no-store',
      });
    } catch {
      // Not reached: what it had, marked stale; unknown (could not check) if it had nothing.
      publish(snapshot.state === 'known' ? { ...snapshot, stale: true } : UNKNOWN_FAILED);
      return;
    }
    if (response.status === 304 && snapshot.state === 'known') {
      if (snapshot.stale) {
        const { counts, jobs } = snapshot;
        publish(jobs ? { state: 'known', counts, jobs } : { state: 'known', counts });
      }
      return;
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : SERVER_JOBS_IDLE_MS;
      publish(snapshot.state === 'known' ? { ...snapshot, stale: true } : UNKNOWN_FAILED);
      return;
    }
    if (!response.ok) {
      // Refused (signed out…) or failed: nothing known, and nothing kept from before.
      etag = null;
      publish(UNKNOWN_FAILED);
      return;
    }
    const body = await response.json().catch(() => null);
    const counts = from.count(body);
    const jobs = from.list ? from.list(body) : undefined;
    if (!counts || jobs === null) {
      etag = null;
      publish(UNKNOWN_FAILED);
      return;
    }
    etag = response.headers.get('etag');
    publish(jobs ? { state: 'known', counts, jobs } : { state: 'known', counts });
  }

  function ask(): Promise<void> {
    if (inFlight) return inFlight;
    const from = source;
    if (!from) return Promise.resolve();
    inFlight = askOnce(from).finally(() => {
      inFlight = null;
      schedule();
    });
    return inFlight;
  }

  function onVisibility(): void {
    if (!deps.visible()) {
      clear();
      return;
    }
    if (deps.now() - lastAskAt >= SERVER_JOBS_MIN_GAP_MS) void ask();
    else schedule();
  }

  function start(): void {
    stopVisibility ??= deps.onVisibilityChange(onVisibility);
    if (deps.visible() && deps.now() - lastAskAt >= SERVER_JOBS_MIN_GAP_MS && !inFlight) {
      void ask();
    } else {
      schedule();
    }
  }

  function stop(): void {
    clear();
    stopVisibility?.();
    stopVisibility = null;
  }

  return {
    /** Register where to ask (a feature, once). Replaces any before; null takes it away. */
    setSource(next: ServerJobsSource | null): void {
      source = next;
      etag = null;
      publish(UNKNOWN);
      if (source && listeners.size > 0) start();
      else stop();
    },

    hasSource: () => source != null,

    /**
     * Follow the counts. `open`: this subscriber shows the jobs (asks every 4 s; subscribe again
     * when it opens or closes). Returns how to stop following.
     */
    subscribe(onChange: (snapshot: ServerJobsSnapshot) => void, options: { open?: boolean } = {}) {
      const key = Symbol('server-jobs-subscriber');
      listeners.set(key, { open: options.open === true, onChange });
      if (source) start();
      return () => {
        listeners.delete(key);
        if (listeners.size === 0) stop();
        else schedule();
      };
    },

    snapshot: (): ServerJobsSnapshot => snapshot,

    /** Ask now (after starting or cancelling a job), at most once per {@link SERVER_JOBS_MIN_GAP_MS}. */
    refresh(): Promise<void> {
      if (!source || deps.now() - lastAskAt < SERVER_JOBS_MIN_GAP_MS) return Promise.resolve();
      return ask();
    },
  };
}

export type ServerJobsPoller = ReturnType<typeof createServerJobsPoller>;

/** The page's one poller (on globalThis: a dev reload of this module still finds it). */
export function serverJobsPoller(): ServerJobsPoller {
  const holder = globalThis as { __castcutServerJobsPoller?: ServerJobsPoller };
  return (holder.__castcutServerJobsPoller ??= createServerJobsPoller({
    fetch: (url, init) => fetch(url, init),
    now: () => Date.now(),
    setTimeout: (run, ms) => window.setTimeout(run, ms),
    clearTimeout: timer => window.clearTimeout(timer as number),
    visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    onVisibilityChange: run => {
      if (typeof document === 'undefined') return () => undefined;
      document.addEventListener('visibilitychange', run);
      return () => document.removeEventListener('visibilitychange', run);
    },
  }));
}

/** A feature's source for the server's jobs (Castcut's Play: GET /api/jobs). */
export function registerServerJobsSource(source: ServerJobsSource): void {
  if (typeof window === 'undefined') return;
  serverJobsPoller().setSource(source);
}

/**
 * The server's live jobs the page doesn't count already: a clip tool this browser started is in
 * its own tray list (clip-jobs-tracker.ts) and on the server's, so those are counted once. Zero
 * while unknown (nothing is made up; the tray says nothing of the server then).
 */
export function serverJobsNotCountedHere(
  snapshot: ServerJobsSnapshot,
  here: { runningClipJobs: number }
): number {
  if (snapshot.state !== 'known') return 0;
  const clips = snapshot.counts.byKind.clip ?? 0;
  return Math.max(0, snapshot.counts.live - Math.min(clips, here.runningClipJobs));
}
