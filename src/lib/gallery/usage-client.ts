/**
 * The browser's side of "Where a file is used" (Gallery brief item 3, 2026-12-10): asks
 * /api/gallery/usage for the place records, after sending this page's latest saved work so the
 * answer sees the edit made a moment ago, and keeps the last answer for the Gallery's filter and
 * details. Matching the records to entries is usage.ts's, on this browser's own list — entries
 * not yet on the server are covered too.
 *
 * An answer that can't be had is said, never read as "not used": `unavailable` with a reason,
 * and a `complete: false` or `maybeBehind` answer is shown as possibly missing places.
 */
import {
  galleryUsageIndex,
  type GalleryMatchableEntry,
  type GalleryUse,
  type GalleryUseRecord,
} from './usage';

export type GalleryUsageState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'ready';
      records: GalleryUseRecord[];
      /** Every source ran (the film's places included) and none failed. */
      complete: boolean;
      /** This page's latest changes may not have reached the server (not yet pulled, or the push failed). */
      maybeBehind: boolean;
      at: number;
    }
  | {
      status: 'unavailable';
      reason: string;
      /** The app has no such check (Prompt Studio): the Gallery acts as it did before it. */
      absent?: boolean;
    };

/**
 * Rooms, Location pictures and dressed plates made by a job are uploaded to ComfyUI again under
 * a new name, and which Gallery file they came from isn't saved: they keep their own copy (a
 * delete doesn't break them) but can't be traced back to a file yet.
 */
export const GALLERY_USAGE_UNTRACED_NOTE =
  'Rooms, Location pictures and outfit plates made by a job keep their own copy, so they can’t be traced to a Gallery file yet. Deleting the file doesn’t break them.';

let state: GalleryUsageState = { status: 'idle' };
let inFlight: Promise<GalleryUsageState> | null = null;
const listeners = new Set<() => void>();

function set(next: GalleryUsageState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getGalleryUsageState(): GalleryUsageState {
  return state;
}

export function subscribeGalleryUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

type UsageResponse =
  | {
      available: true;
      complete?: boolean;
      records?: GalleryUseRecord[];
    }
  | { available: false; reason?: string };

/** Read a response body into a state (pure; exported for tests). */
export function galleryUsageStateFrom(
  status: number,
  body: unknown,
  maybeBehind: boolean,
  now = Date.now()
): GalleryUsageState {
  if (status === 404) {
    return {
      status: 'unavailable',
      reason: 'This app can’t check where files are used.',
      absent: true,
    };
  }
  if (status === 401)
    return { status: 'unavailable', reason: 'Sign in to check where files are used.' };
  const data = body as UsageResponse | null;
  if (status !== 200 || !data || typeof data !== 'object') {
    return { status: 'unavailable', reason: 'The check didn’t answer. Try again in a moment.' };
  }
  if (!data.available) {
    return { status: 'unavailable', reason: data.reason || 'Saved work couldn’t be read.' };
  }
  return {
    status: 'ready',
    records: Array.isArray(data.records) ? data.records : [],
    complete: data.complete === true,
    maybeBehind,
    at: now,
  };
}

async function pushFirst(): Promise<boolean> {
  try {
    const { pushSavedWorkNow } = await import('../storage/auto-storage-sync');
    return (await pushSavedWorkNow()).pushed;
  } catch {
    return false;
  }
}

/**
 * Ask the server now (one request at a time: a second caller shares the first). Sends this
 * page's saved work first, so the answer includes the latest changes.
 */
export function refreshGalleryUsage(): Promise<GalleryUsageState> {
  if (inFlight) return inFlight;
  if (state.status !== 'ready') set({ status: 'loading' });
  inFlight = (async () => {
    const pushed = await pushFirst();
    let next: GalleryUsageState;
    try {
      const response = await fetch('/api/gallery/usage', { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      next = galleryUsageStateFrom(response.status, body, !pushed);
    } catch {
      next = { status: 'unavailable', reason: 'The check didn’t answer. Try again in a moment.' };
    }
    set(next);
    return next;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export type GalleryRemovePlan<T extends GalleryMatchableEntry = GalleryMatchableEntry> =
  /** Nothing uses them and the answer is whole: remove as before. */
  | { kind: 'clear' }
  /** Some are used: `used` lists each one's places. `partial`: places may be missing. */
  | { kind: 'used'; used: { entry: T; uses: GalleryUse[] }[]; partial: boolean }
  /** The check couldn't be made (reason); `absent`: this app has none. */
  | { kind: 'unknown'; reason: string; absent: boolean }
  /** No use found, but the answer may be missing places. */
  | { kind: 'partial' };

/** What removing `entries` would touch, from an answer (pure; "couldn't check" is never "clear"). */
export function galleryRemovePlanFrom<T extends GalleryMatchableEntry>(
  entries: readonly T[],
  answer: GalleryUsageState
): GalleryRemovePlan<T> {
  if (answer.status !== 'ready') {
    return answer.status === 'unavailable'
      ? { kind: 'unknown', reason: answer.reason, absent: Boolean(answer.absent) }
      : { kind: 'unknown', reason: 'The check didn’t finish.', absent: false };
  }
  const index = galleryUsageIndex(entries, answer.records);
  const partial = !answer.complete || answer.maybeBehind;
  const used = entries.flatMap(entry => {
    const uses = index.get(entry.id);
    return uses?.length ? [{ entry, uses }] : [];
  });
  if (used.length) return { kind: 'used', used, partial };
  return partial ? { kind: 'partial' } : { kind: 'clear' };
}
