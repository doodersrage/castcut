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
import { whenBrowserStorageReady } from '../storage/browser-storage';
import {
  galleryEntryIsFilm,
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
  'Rooms, Location pictures and dressed plates made by a job keep their own copy, so they can’t be traced to a Gallery file yet. Deleting the file doesn’t break them.';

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

/** Places kept only in this browser, which the server's answer can't name (Play: seasons, #691). */
export type GalleryLocalUsageSource = () => GalleryUseRecord[];

const localSources: GalleryLocalUsageSource[] = [];

export function registerGalleryLocalUsageSource(source: GalleryLocalUsageSource): void {
  if (!localSources.includes(source)) localSources.push(source);
}

/** The server's answer with this browser's own places; one that won't read makes it incomplete. */
function withLocalPlaces(answer: GalleryUsageState): GalleryUsageState {
  if (answer.status !== 'ready') return answer;
  const records = [...answer.records];
  let complete = answer.complete;
  for (const source of localSources) {
    try {
      records.push(...source());
    } catch {
      complete = false;
    }
  }
  return { ...answer, records, complete };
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
      // Before it has loaded, this browser's own places read as none, not as unknown.
      await whenBrowserStorageReady();
      next = withLocalPlaces(galleryUsageStateFrom(response.status, body, !pushed));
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

/** Why an answer may be missing places, in words; null when it is whole. */
export function galleryUsageCaveat(answer: GalleryUsageState): string | null {
  if (answer.status !== 'ready') return null;
  if (!answer.complete) return 'Part of the check didn’t run, so places may be missing.';
  if (answer.maybeBehind) {
    return 'Your latest changes may not have reached the server yet, so places may be missing.';
  }
  return null;
}

/**
 * Whether "Not used anywhere" may list files from this answer: only a whole one. Part of the
 * check not running (a source failed or wasn't loaded) would list every file it should have
 * found as unused. Changes not yet on the server still list (with the caveat): what the server
 * has is whole, only this page's last moments may be missing.
 */
export function galleryUsageListsUnused(answer: GalleryUsageState): boolean {
  return answer.status === 'ready' && answer.complete;
}

/**
 * What "Not used anywhere" lists: entries no place uses, finished films left out (they are the
 * result, not a part). Nothing while the answer isn't whole (galleryUsageListsUnused).
 */
export function galleryNotUsedEntries<T extends GalleryMatchableEntry>(
  entries: readonly T[],
  answer: GalleryUsageState
): T[] {
  if (!galleryUsageListsUnused(answer) || answer.status !== 'ready') return [];
  const index = galleryUsageIndex(entries, answer.records);
  return entries.filter(entry => !galleryEntryIsFilm(entry) && !index.has(entry.id));
}

/** The "Not used anywhere" filter's note (desk and phone say the same). */
export function galleryUnusedFilterNote(answer: GalleryUsageState): string {
  if (answer.status === 'unavailable') {
    return `Couldn’t check where files are used: ${answer.reason} Nothing is shown as unused.`;
  }
  if (answer.status !== 'ready') return 'Checking where files are used…';
  if (!answer.complete) return 'Part of the check didn’t run, so nothing is shown as unused.';
  const caveat = galleryUsageCaveat(answer);
  return (
    'Files no Shot, Cut version, film, plate or reference uses. Finished films aren’t listed.' +
    (caveat ? ` ${caveat}` : '')
  );
}

export type GalleryRemovePlan<T extends GalleryMatchableEntry = GalleryMatchableEntry> =
  /** Nothing uses them and the answer is whole: remove as before. */
  | { kind: 'clear' }
  /** Some are used: `used` lists each one's places. `caveat`: why places may be missing. */
  | { kind: 'used'; used: { entry: T; uses: GalleryUse[] }[]; caveat: string | null }
  /** The check couldn't be made (reason); `absent`: this app has none. */
  | { kind: 'unknown'; reason: string; absent: boolean }
  /** No use found, but the answer may be missing places (`caveat` says why). */
  | { kind: 'partial'; caveat: string };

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
  const caveat = galleryUsageCaveat(answer);
  const used = entries.flatMap(entry => {
    const uses = index.get(entry.id);
    return uses?.length ? [{ entry, uses }] : [];
  });
  if (used.length) return { kind: 'used', used, caveat };
  return caveat ? { kind: 'partial', caveat } : { kind: 'clear' };
}
