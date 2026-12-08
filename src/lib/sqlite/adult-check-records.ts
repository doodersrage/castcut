/**
 * The server's record of adult-check results and the pictures waiting for its check
 * (adult/adult-check-record.ts has the shapes and the decisions). Tables `adult_checks` (one row
 * per picture, by the sha256 of its bytes) and `adult_check_queue` (owner + the app address of the
 * file), schema step 10. Written by server code only: no route takes a row, a verdict or a
 * release from a page.
 *
 * Holds keys, addresses, verdicts and reasons — never a picture or a prompt.
 */

import { randomUUID } from 'node:crypto';
import {
  adultCheckRetryDelayMs,
  adultCheckReviewDue,
  normalizeAdultAgeResult,
  normalizeAdultCheckSettings,
  normalizeAdultClassifierResult,
  normalizeAdultReviewState,
  normalizeRecordSha256,
  type AdultAgeResult,
  type AdultCheckBy,
  type AdultCheckNeed,
  type AdultCheckQueueItem,
  type AdultCheckRow,
  type AdultCheckSettings,
  type AdultClassifierResult,
  type AdultReviewState,
} from '@/lib/adult/adult-check-record';
import { CURRENT_APP_VERSION } from '@/lib/app/version';
import { readKv, writeKv } from './kv';
import { decodeJson, encodeJson, getStudioDb } from './studio-db';

/** This server process (as server-jobs.ts names it), for the `by` of every result. */
export function adultCheckBy(): AdultCheckBy {
  const flag = globalThis as { __castcutServerBoot?: string };
  return {
    instance: (flag.__castcutServerBoot ??= randomUUID()),
    pid: process.pid,
    version: CURRENT_APP_VERSION,
  };
}

type RowColumns = {
  sha256: string;
  classifier_json?: string | null;
  age_json?: string | null;
  explicit_json?: string | null;
  review_json?: string | null;
  updated_at: number;
};

const parse = (json: string | null | undefined): unknown => {
  if (typeof json !== 'string' || !json) return null;
  try {
    return decodeJson<unknown>(json);
  } catch {
    return null;
  }
};

function rowOf(columns: RowColumns): AdultCheckRow {
  const classifier = normalizeAdultClassifierResult(parse(columns.classifier_json));
  const age = normalizeAdultAgeResult(parse(columns.age_json));
  const review = normalizeAdultReviewState(parse(columns.review_json));
  const explicit = parse(columns.explicit_json);
  return {
    sha256: columns.sha256,
    ...(classifier ? { classifier } : {}),
    ...(age ? { age } : {}),
    ...(explicit && typeof explicit === 'object'
      ? { explicit: explicit as Record<string, unknown> }
      : {}),
    ...(review ? { review } : {}),
    updatedAt: columns.updated_at,
  };
}

export function readAdultCheckRow(sha256: string): AdultCheckRow | null {
  const sha = normalizeRecordSha256(sha256);
  if (!sha) return null;
  const columns = getStudioDb().prepare('SELECT * FROM adult_checks WHERE sha256 = ?').get(sha) as
    RowColumns | undefined;
  return columns ? rowOf(columns) : null;
}

type Column = 'classifier_json' | 'age_json' | 'review_json';

function writeColumn(sha256: string, column: Column, value: unknown, now: number): void {
  const sha = normalizeRecordSha256(sha256);
  if (!sha) throw new Error('A sha256 is required.');
  getStudioDb()
    .prepare(
      `INSERT INTO adult_checks (sha256, ${column}, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(sha256) DO UPDATE SET ${column} = excluded.${column}, updated_at = excluded.updated_at`
    )
    .run(sha, value === undefined ? null : encodeJson(value), now);
}

/** The classifier's read of this content (server code only). */
export function recordAdultClassifier(
  sha256: string,
  read: Pick<AdultClassifierResult, 'flag' | 'score'>,
  now = Date.now()
): void {
  writeColumn(
    sha256,
    'classifier_json',
    {
      flag: read.flag,
      ...(typeof read.score === 'number' ? { score: read.score } : {}),
      at: now,
      by: adultCheckBy(),
    } satisfies AdultClassifierResult,
    now
  );
}

/**
 * The age check's answer about this content (server code only). A "could not check" never
 * replaces a pass or a withhold already recorded for the same bytes.
 */
export function recordAdultAge(
  sha256: string,
  result: Pick<AdultAgeResult, 'verdict' | 'reason' | 'model' | 'source'>,
  now = Date.now(),
  madeBy: AdultCheckBy = adultCheckBy()
): void {
  if (result.verdict === 'unavailable' || result.verdict === 'no-answer') {
    const known = readAdultCheckRow(sha256)?.age?.verdict;
    if (known === 'pass' || known === 'withhold') return;
  }
  writeColumn(
    sha256,
    'age_json',
    {
      verdict: result.verdict,
      ...(result.reason ? { reason: result.reason.slice(0, 240) } : {}),
      ...(result.model ? { model: result.model.slice(0, 120) } : {}),
      ...(result.source ? { source: result.source } : {}),
      at: now,
      by: madeBy,
    } satisfies AdultAgeResult,
    now
  );
}

/** Put this content on the administrator's list (kept as it is when it is there already). */
export function recordAdultReview(sha256: string, why: string, now = Date.now()): AdultReviewState {
  const known = readAdultCheckRow(sha256)?.review;
  if (known) return known;
  const review: AdultReviewState = { at: now, why: why.slice(0, 240) };
  writeColumn(sha256, 'review_json', review, now);
  return review;
}

/**
 * The administrator released this content: who and when, on its row (a file that later carries
 * the same name with other bytes is a new picture, checked again). Null when it isn't listed.
 */
export function releaseAdultReview(
  sha256: string,
  releasedBy: string,
  now = Date.now()
): AdultReviewState | null {
  const known = readAdultCheckRow(sha256)?.review;
  if (!known) return null;
  if (known.released) return known;
  const review: AdultReviewState = {
    ...known,
    released: { by: releasedBy.slice(0, 200), at: now },
  };
  writeColumn(sha256, 'review_json', review, now);
  return review;
}

/** Every listed row (held for review, released or not), newest first. */
export function readAdultReviewRows(limit = 500): AdultCheckRow[] {
  const rows = getStudioDb()
    .prepare(
      'SELECT * FROM adult_checks WHERE review_json IS NOT NULL ORDER BY updated_at DESC LIMIT ?'
    )
    .all(limit) as RowColumns[];
  return rows.map(rowOf);
}

/* ---- the queue ---- */

function normalizeQueueItem(raw: unknown, owner: string, ref: string): AdultCheckQueueItem | null {
  const value = raw as Partial<AdultCheckQueueItem> | null;
  if (!value || typeof value !== 'object') return null;
  const sha256 = normalizeRecordSha256(value.sha256);
  const str = (input: unknown, max = 300) =>
    typeof input === 'string' && input.trim() ? input.trim().slice(0, max) : undefined;
  const entryId = str(value.entryId);
  const promptId = str(value.promptId);
  const reason = str(value.reason, 240);
  const lastWhy = str(value.lastWhy, 240);
  return {
    owner,
    ref,
    need: value.need === 'classify' ? 'classify' : 'age',
    ...(entryId ? { entryId } : {}),
    ...(promptId ? { promptId } : {}),
    ...(reason ? { reason } : {}),
    ...(typeof value.usedAt === 'number' ? { usedAt: value.usedAt } : {}),
    enqueuedAt: typeof value.enqueuedAt === 'number' ? value.enqueuedAt : 0,
    attempts: typeof value.attempts === 'number' ? value.attempts : 0,
    nextAt: typeof value.nextAt === 'number' ? value.nextAt : 0,
    ...(lastWhy ? { lastWhy } : {}),
    ...(sha256 ? { sha256 } : {}),
    ...(value.review === true ? { review: true } : {}),
    ...(value.done &&
    (value.done.state === 'passed' || value.done.state === 'withheld') &&
    typeof value.done.at === 'number'
      ? { done: { state: value.done.state, at: value.done.at } }
      : {}),
  };
}

function writeQueueItem(item: AdultCheckQueueItem): void {
  const { owner, ref, ...rest } = item;
  getStudioDb()
    .prepare(
      `INSERT INTO adult_check_queue (owner, ref, json, next_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(owner, ref) DO UPDATE SET json = excluded.json, next_at = excluded.next_at`
    )
    .run(owner, ref, encodeJson(rest), item.nextAt);
}

export function readAdultCheckQueueItem(owner: string, ref: string): AdultCheckQueueItem | null {
  const row = getStudioDb()
    .prepare('SELECT json FROM adult_check_queue WHERE owner = ? AND ref = ?')
    .get(owner, ref) as { json?: string } | undefined;
  return row ? normalizeQueueItem(parse(row.json), owner, ref) : null;
}

/** Every waiting item (`owner`: only theirs; `done`: decided ones too). */
export function readAdultCheckQueue(
  owner?: string,
  options: { done?: boolean } = {}
): AdultCheckQueueItem[] {
  const rows = (
    owner === undefined
      ? getStudioDb().prepare('SELECT owner, ref, json FROM adult_check_queue').all()
      : getStudioDb()
          .prepare('SELECT owner, ref, json FROM adult_check_queue WHERE owner = ?')
          .all(owner)
  ) as Array<{ owner: string; ref: string; json?: string }>;
  return rows.flatMap(row => {
    const item = normalizeQueueItem(parse(row.json), row.owner, row.ref);
    return item && (options.done || !item.done) ? [item] : [];
  });
}

/** The app addresses the queue takes: a ComfyUI view path or a kept Gallery copy. */
export function normalizeQueueRef(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(raw, 'http://castcut.local');
  } catch {
    return null;
  }
  if (url.pathname === '/api/comfyui/view') {
    const filename = url.searchParams.get('filename')?.trim();
    if (!filename) return null;
    // Read from the configured ComfyUI, never an address the page names.
    const params = new URLSearchParams({
      filename,
      subfolder: url.searchParams.get('subfolder')?.trim() ?? '',
      type: url.searchParams.get('type')?.trim() || 'output',
    });
    return `/api/comfyui/view?${params.toString()}`;
  }
  const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(url.pathname);
  if (!media?.[1]) return null;
  const index = Number(url.searchParams.get('index'));
  return `/api/gallery/media/${media[1]}?variant=original${
    Number.isInteger(index) && index > 0 ? `&index=${index}` : ''
  }`;
}

/**
 * Queue a file for the server's check (kept as it is when queued already — the stricter need wins,
 * its ids are added). Returns the item, or null for an address the queue doesn't take.
 */
export function enqueueAdultCheck(
  input: {
    owner: string;
    ref: string;
    /** Unset: what it was queued with (the age check when it wasn't queued). */
    need?: AdultCheckNeed;
    entryId?: string | null;
    promptId?: string | null;
    reason?: string | null;
    used?: boolean;
  },
  now = Date.now()
): AdultCheckQueueItem | null {
  const ref = normalizeQueueRef(input.ref);
  if (!ref) return null;
  const known = readAdultCheckQueueItem(input.owner, ref);
  const entryId = input.entryId?.trim() || known?.entryId;
  const promptId = input.promptId?.trim() || known?.promptId;
  const reason = input.reason?.trim() || known?.reason;
  const item: AdultCheckQueueItem = {
    owner: input.owner,
    ref,
    need:
      known?.need === 'age' || input.need === 'age' || (!known && !input.need) ? 'age' : 'classify',
    ...(entryId ? { entryId } : {}),
    ...(promptId ? { promptId } : {}),
    ...(reason ? { reason: reason.slice(0, 240) } : {}),
    ...(input.used ? { usedAt: now } : known?.usedAt ? { usedAt: known.usedAt } : {}),
    enqueuedAt: known?.enqueuedAt ?? now,
    attempts: known?.attempts ?? 0,
    nextAt: known ? Math.min(known.nextAt, input.used ? now : known.nextAt) : now,
    ...(known?.lastWhy ? { lastWhy: known.lastWhy } : {}),
    ...(known?.sha256 ? { sha256: known.sha256 } : {}),
    ...(known?.review && !known.done ? { review: true } : {}),
  };
  // Decided before and held again by a page: checked again (a recorded result decides at once).
  if (known?.done) {
    item.attempts = 0;
    item.enqueuedAt = now;
    item.nextAt = now;
    delete item.lastWhy;
  }
  writeQueueItem(item);
  return item;
}

/** Its owner is using it now (it goes first). False when it isn't queued. */
export function markAdultCheckUsed(owner: string, ref: string, now = Date.now()): boolean {
  const normalized = normalizeQueueRef(ref);
  const item = normalized ? readAdultCheckQueueItem(owner, normalized) : null;
  if (!item) return false;
  writeQueueItem({ ...item, usedAt: now, nextAt: Math.min(item.nextAt, now) });
  return true;
}

/** Not a picture the server can check (or refused): off the queue, its holds stay as they are. */
export function removeAdultCheckItem(owner: string, ref: string): void {
  getStudioDb()
    .prepare('DELETE FROM adult_check_queue WHERE owner = ? AND ref = ?')
    .run(owner, ref);
}

/**
 * It could not be checked this time: tried again later; past the limits (adultCheckReviewDue) it
 * is marked for the administrator's list. Returns the item as saved.
 */
export function deferAdultCheckItem(
  item: AdultCheckQueueItem,
  why: string,
  sha256: string | null,
  now = Date.now()
): AdultCheckQueueItem {
  const attempts = item.attempts + 1;
  const review = item.review || adultCheckReviewDue({ ...item, attempts }, now);
  const next: AdultCheckQueueItem = {
    ...item,
    attempts,
    lastWhy: why.slice(0, 240),
    ...(sha256 ? { sha256 } : {}),
    ...(review ? { review: true } : {}),
    nextAt: now + adultCheckRetryDelayMs(attempts, review),
  };
  writeQueueItem(next);
  return next;
}

/** Decided items are kept this long (for the page's "checked and passed"), then pruned. */
export const ADULT_CHECK_DONE_KEEP_MS = 30 * 24 * 60 * 60_000;
const NEVER = Number.MAX_SAFE_INTEGER;
let finished = 0;

/** Decided: its result recorded and applied. Kept as done (never due) for the page to read. */
export function finishAdultCheckItem(
  item: AdultCheckQueueItem,
  state: 'passed' | 'withheld',
  sha256: string,
  now = Date.now()
): void {
  const { review: _review, lastWhy: _why, ...rest } = item;
  writeQueueItem({ ...rest, sha256, done: { state, at: now }, nextAt: NEVER });
  finished += 1;
  if (finished % 100 !== 1) return;
  for (const old of readAdultCheckQueue(undefined, { done: true })) {
    if (old.done && now - old.done.at > ADULT_CHECK_DONE_KEEP_MS) {
      removeAdultCheckItem(old.owner, old.ref);
    }
  }
}

/* ---- the setting ---- */

const SETTINGS_KEY = 'adult-check-settings';

export function readAdultCheckSettings(): AdultCheckSettings {
  try {
    return normalizeAdultCheckSettings(readKv<unknown>('global', SETTINGS_KEY));
  } catch {
    return normalizeAdultCheckSettings(null);
  }
}

export function writeAdultCheckSettings(settings: AdultCheckSettings): AdultCheckSettings {
  const normalized = normalizeAdultCheckSettings(settings);
  writeKv('global', SETTINGS_KEY, normalized);
  return normalized;
}
