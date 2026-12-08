/**
 * The server's record of adult-check results (server-check-record design, option 1, 2026-12-08):
 * one row per picture, keyed by the sha256 of its bytes (sqlite/adult-check-records.ts), written
 * by server code only — the check worker (adult-check-worker-server.ts), the routes that run a
 * check on a file the server reads itself, and the administrator's Release. A page never writes
 * a row, and a page's "passed" never lifts a hold (adult-held.ts recordAdultHeldPush: tighten-only).
 *
 * This file is the pure half — the row's shape and normaliser, the decision a row gives for what
 * a picture needs, the queue order, when a picture goes to the administrator's "Held for you to
 * review" list, and the tighten-only merge of a page push into the held register. Shared by client
 * (display types) and server.
 */

import type {
  AdultHeldRecord,
  AdultHeldRegister,
  AdultMarked,
  GalleryAdultCheck,
  GalleryAdultCheckState,
} from '../gallery/adult-check';

/** withheld › pending › unchecked › passed (as adult-check.ts ranks marks). */
const RANK: Record<GalleryAdultCheckState, number> = {
  passed: 0,
  unchecked: 1,
  pending: 2,
  withheld: 3,
};

/** Which server process made a result: its boot id, pid and app version. */
export type AdultCheckBy = { instance: string; pid: number; version: string };

export type AdultClassifierResult = {
  flag: 'adult' | 'clean' | 'unknown';
  score?: number;
  at: number;
  by: AdultCheckBy;
};

export type AdultAgeResult = {
  /**
   * pass: every person read clearly adult. withhold: not clearly adult (the gate's 'age' fail).
   * unavailable: the check could not run (the LLM off, no vision model). no-answer: the model
   * answered nothing readable. The last two are "could not check" — never a pass.
   */
  verdict: 'pass' | 'withhold' | 'unavailable' | 'no-answer';
  reason?: string;
  model?: string;
  /**
   * 'page-reported': a page's pass from before the server's record, kept by the one-time rollout
   * (its file unchanged since the mark). Unset: the server's own check.
   */
  source?: 'page-reported';
  at: number;
  by: AdultCheckBy;
};

/** The administrator's decision about a picture held for review: who and when, for this content. */
export type AdultCheckRelease = { by: string; at: number };

export type AdultReviewState = {
  /** When it went to the list, and why it can't be checked. */
  at: number;
  why: string;
  released?: AdultCheckRelease;
};

/** One row of `adult_checks` (sha256 is the key). */
export type AdultCheckRow = {
  sha256: string;
  classifier?: AdultClassifierResult;
  age?: AdultAgeResult;
  /**
   * The explicit check's result (adult-off installs — feat/adult-off-explicit): kept as stored,
   * read through by this release, never written by it.
   */
  explicit?: Record<string, unknown>;
  review?: AdultReviewState;
  updatedAt: number;
};

/**
 * What a picture needs before it may leave: the picture check (classifier) alone, or the age
 * check too. A page can ask for the age check; nothing it says removes it — a classifier flag (or
 * no read) asks for it whatever was asked.
 */
export type AdultCheckNeed = 'classify' | 'age';

export type AdultRecordDecision =
  | { state: 'passed'; reason: string }
  | { state: 'withheld'; reason: string }
  | { state: 'pending'; reason: string };

const by = (raw: unknown): AdultCheckBy | null => {
  const value = raw as Partial<AdultCheckBy> | null;
  if (!value || typeof value !== 'object') return null;
  return {
    instance: typeof value.instance === 'string' ? value.instance.slice(0, 80) : '',
    pid: typeof value.pid === 'number' ? value.pid : 0,
    version: typeof value.version === 'string' ? value.version.slice(0, 40) : '',
  };
};

const text = (raw: unknown, max = 240) =>
  typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, max) : undefined;

const release = (raw: unknown): AdultCheckRelease | undefined => {
  const value = raw as Partial<AdultCheckRelease> | null;
  return value && typeof value.by === 'string' && value.by && typeof value.at === 'number'
    ? { by: value.by.slice(0, 200), at: value.at }
    : undefined;
};

export function normalizeAdultClassifierResult(raw: unknown): AdultClassifierResult | undefined {
  const value = raw as Partial<AdultClassifierResult> | null;
  if (!value || typeof value !== 'object') return undefined;
  if (value.flag !== 'adult' && value.flag !== 'clean' && value.flag !== 'unknown')
    return undefined;
  const made = by(value.by);
  if (!made || typeof value.at !== 'number') return undefined;
  return {
    flag: value.flag,
    ...(typeof value.score === 'number' && Number.isFinite(value.score)
      ? { score: value.score }
      : {}),
    at: value.at,
    by: made,
  };
}

export function normalizeAdultAgeResult(raw: unknown): AdultAgeResult | undefined {
  const value = raw as Partial<AdultAgeResult> | null;
  if (!value || typeof value !== 'object') return undefined;
  const verdict = value.verdict;
  if (
    verdict !== 'pass' &&
    verdict !== 'withhold' &&
    verdict !== 'unavailable' &&
    verdict !== 'no-answer'
  ) {
    return undefined;
  }
  const made = by(value.by);
  if (!made || typeof value.at !== 'number') return undefined;
  const reason = text(value.reason);
  const model = text(value.model, 120);
  return {
    verdict,
    ...(reason ? { reason } : {}),
    ...(model ? { model } : {}),
    ...(value.source === 'page-reported' ? { source: 'page-reported' as const } : {}),
    at: value.at,
    by: made,
  };
}

export function normalizeAdultReviewState(raw: unknown): AdultReviewState | undefined {
  const value = raw as Partial<AdultReviewState> | null;
  if (!value || typeof value !== 'object' || typeof value.at !== 'number') return undefined;
  const released = release(value.released);
  return {
    at: value.at,
    why: text(value.why) ?? 'it could not be checked',
    ...(released ? { released } : {}),
  };
}

/** A sha256 hex digest, or null. */
export function normalizeRecordSha256(raw: unknown): string | null {
  return typeof raw === 'string' && /^[0-9a-f]{64}$/.test(raw.trim().toLowerCase())
    ? raw.trim().toLowerCase()
    : null;
}

/** Is a classifier read one that asks for the age check ('adult', or no clear read)? */
const flagAsksAge = (flag: AdultClassifierResult['flag'] | undefined) =>
  flag === 'adult' || flag === 'unknown';

/**
 * What the server's own record says about a picture that needs `need`: passed only when every
 * check that applies has passed for this content (or the administrator released this content);
 * withheld when the age check said not clearly adult; otherwise pending with why.
 */
export function adultRecordDecision(
  row: AdultCheckRow | null | undefined,
  need: AdultCheckNeed
): AdultRecordDecision {
  if (row?.age?.verdict === 'withhold') {
    return { state: 'withheld', reason: row.age.reason ?? 'did not read as clearly adult' };
  }
  if (row?.review?.released) {
    return { state: 'passed', reason: 'released by the administrator' };
  }
  const classifier = row?.classifier;
  const ageAsked = need === 'age' || flagAsksAge(classifier?.flag);
  if (!ageAsked) {
    if (!classifier) return { state: 'pending', reason: 'waiting for the picture check' };
    return { state: 'passed', reason: 'the picture check read it clean' };
  }
  const age = row?.age;
  if (age?.verdict === 'pass') return { state: 'passed', reason: age.reason ?? 'read as adult' };
  if (age?.verdict === 'unavailable') {
    return { state: 'pending', reason: `waiting: ${age.reason ?? 'the vision model is off'}` };
  }
  if (age?.verdict === 'no-answer') {
    return { state: 'pending', reason: 'waiting: the vision model gave no readable answer' };
  }
  return { state: 'pending', reason: 'waiting for the vision model' };
}

/* ---- the queue ---- */

/** One picture waiting for the server's check (sqlite/adult-check-records.ts queue). */
export type AdultCheckQueueItem = {
  owner: string;
  /** The app's address of the file (`/api/comfyui/view?…` or `/api/gallery/media/<id>`). */
  ref: string;
  need: AdultCheckNeed;
  /** The Gallery entry and job it belongs to, when known (their register records are lifted). */
  entryId?: string;
  promptId?: string;
  reason?: string;
  /** Last time its owner used it in the app (it then goes first). */
  usedAt?: number;
  enqueuedAt: number;
  attempts: number;
  nextAt: number;
  lastWhy?: string;
  sha256?: string;
  /** Moved to the administrator's list (it is still tried, less often). */
  review?: boolean;
  /**
   * Decided by the server (kept so the page can tell "checked and passed" from "never seen"):
   * no longer due; queued again when a page holds it again.
   */
  done?: { state: 'passed' | 'withheld'; at: number };
};

/** An item used within this long goes first. */
export const ADULT_CHECK_IN_USE_MS = 15 * 60_000;
/** Could-not-check this many times, or this long: the administrator's list. */
export const ADULT_CHECK_REVIEW_TRIES = 8;
export const ADULT_CHECK_REVIEW_AFTER_MS = 6 * 60 * 60_000;
/** Waits between tries: 1, 2, 4 … minutes, at most an hour (in review: an hour). */
export function adultCheckRetryDelayMs(attempts: number, review = false): number {
  if (review) return 60 * 60_000;
  return Math.min(60 * 60_000, 60_000 * 2 ** Math.max(0, Math.min(attempts - 1, 6)));
}

/** Should a picture that still can't be checked go to the administrator's list? */
export function adultCheckReviewDue(
  item: Pick<AdultCheckQueueItem, 'attempts' | 'enqueuedAt' | 'review'>,
  now = Date.now()
): boolean {
  if (item.review) return false;
  return (
    item.attempts >= ADULT_CHECK_REVIEW_TRIES ||
    now - item.enqueuedAt >= ADULT_CHECK_REVIEW_AFTER_MS
  );
}

/**
 * The next picture to check among those due (nextAt ≤ now): one its owner is using now first;
 * then owners in turn (the one checked longest ago first — `lastOwner` is skipped while another
 * owner waits); then the oldest. Null when nothing is due.
 */
export function nextAdultCheckItem<T extends AdultCheckQueueItem>(
  items: readonly T[],
  now = Date.now(),
  lastOwner?: string | null
): T | null {
  const due = items.filter(item => !item.done && item.nextAt <= now);
  if (due.length === 0) return null;
  const inUse = (item: T) =>
    typeof item.usedAt === 'number' && now - item.usedAt <= ADULT_CHECK_IN_USE_MS;
  const used = due.filter(inUse);
  const pool = used.length ? used : due;
  const owners = new Set(pool.map(item => item.owner));
  const turn = lastOwner && owners.size > 1 ? pool.filter(item => item.owner !== lastOwner) : pool;
  return [...turn].sort((a, b) => {
    if (used.length) return (b.usedAt ?? 0) - (a.usedAt ?? 0);
    if (Boolean(a.review) !== Boolean(b.review)) return a.review ? 1 : -1;
    return a.enqueuedAt - b.enqueuedAt;
  })[0]!;
}

/** "checking 3 of 12" (null when nothing waits). */
export function adultCheckProgressLine(done: number, waiting: number): string | null {
  if (waiting <= 0) return null;
  const total = done + waiting;
  return `checking ${Math.min(done + 1, total)} of ${total}`;
}

/** A typical check, from recent durations (ms): the median, or a default before any ran. */
export const ADULT_CHECK_DEFAULT_MS = 20_000;
export function typicalAdultCheckMs(recent: readonly number[]): number {
  const sorted = recent.filter(ms => Number.isFinite(ms) && ms > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return ADULT_CHECK_DEFAULT_MS;
  return sorted[Math.floor(sorted.length / 2)]!;
}

/* ---- the held register: a page tightens, never loosens ---- */

/**
 * A pushed entry as the server records it: a take withheld only because its check could not run
 * (cause 'unchecked') is held as pending — held from leaving, readable by its owner, so the
 * server's check and the owner's re-check can read it (before, it was withheld from everyone and
 * nothing could ever look at it again).
 */
export function adultPushAsServerSees<T extends AdultMarked>(entry: T): T {
  const check = entry.adultCheck;
  if (check?.state === 'withheld' && check.cause === 'unchecked' && !check.inherited) {
    return { ...entry, adultCheck: { ...check, state: 'pending' } as GalleryAdultCheck };
  }
  return entry;
}

/**
 * The register after a page push, tighten-only: every record that was held stays held at least as
 * strictly (a page reporting "passed", or a weaker state, changes nothing); new holds are added.
 * Only server code (adult-held.ts liftAdultHeldByServer, the administrator's Release) lifts one.
 */
export function tightenedAdultHeldRegister(
  previous: AdultHeldRegister,
  candidate: AdultHeldRegister
): AdultHeldRegister {
  const entries: Record<string, AdultHeldRecord> = { ...candidate.entries };
  for (const [id, record] of Object.entries(previous.entries)) {
    const next = entries[id];
    if (!next) {
      entries[id] = record;
      continue;
    }
    if (RANK[next.s] < RANK[record.s]) {
      entries[id] = { ...next, s: record.s, ...(record.h && !next.h ? { h: record.h } : {}) };
    }
  }
  return { v: 1, entries };
}

/* ---- what the page and Settings read ---- */

/** The server's answer about one file (GET /api/adult-check/record). */
export type AdultRecordAnswer = {
  /** passed: nothing holds it. withheld / pending: held. review: held, on the administrator's list. */
  state: 'passed' | 'withheld' | 'pending' | 'review' | 'unknown';
  reason?: string;
  /** Its place in the queue ("checking 3 of 12" is the queue's, not this file's). */
  queued?: boolean;
};

/** Settings' summary (GET /api/adult-check/record?summary=1). */
export type AdultCheckSummary = {
  /** Waiting for the server's check (the requester's own; all of them for the administrator). */
  waiting: number;
  /** Why they wait, most common first. */
  reasons: Array<{ why: string; count: number }>;
  /** On the administrator's "Held for you to review" list. */
  review: number;
  progress: string | null;
  typicalSeconds: number;
  admin: boolean;
  /** The rollout setting (off by default): re-check page-reported passes too. */
  recheckPagePasses: boolean;
};

/** The setting kept in kv `adult-check-settings` (global): off unless set. */
export type AdultCheckSettings = { recheckPagePasses: boolean };

export function normalizeAdultCheckSettings(raw: unknown): AdultCheckSettings {
  const value = raw as Partial<AdultCheckSettings> | null;
  return { recheckPagePasses: value?.recheckPagePasses === true };
}

/**
 * One picture on the administrator's "Held for you to review" list. `source` says which check
 * held it: 'server-check' (this release — it couldn't be checked) — and, once
 * feat/adult-off-explicit joins, 'explicit' (confirmed explicit on an adult-off install). Every
 * source keys its items by content hash and records a release as who and when.
 */
export type HeldReviewItem = {
  source: 'server-check' | 'explicit';
  id: string;
  owner: string | null;
  kind: 'still' | 'clip';
  reason: string;
  at: number;
  /** The app's address of a preview, or null. */
  preview: string | null;
  released?: AdultCheckRelease;
};

/** What a held entry's stub sends the server: the address to read it from (never a verdict). */
export function adultCheckRefOf(entry: {
  images?: readonly { filename?: string; subfolder?: string; type?: string }[];
}): string | null {
  const first = entry.images?.[0];
  const filename = first?.filename?.trim();
  if (filename) {
    const params = new URLSearchParams({
      filename,
      subfolder: first?.subfolder?.trim() ?? '',
      type: first?.type?.trim() || 'output',
    });
    return `/api/comfyui/view?${params.toString()}`;
  }
  return null;
}
