/**
 * Settings → Storage → Clear caches (App-wide item 3, option B): what may be cleared, and the rule
 * that picks it. Only things the app makes again on its own when they are needed:
 *
 * | cache        | where                                   | what goes                                  |
 * |--------------|-----------------------------------------|--------------------------------------------|
 * | film-cache   | data folder `film-cache/`               | the long-film pieces (`<sha256>.mp4/.mov`), and copies a stopped process left half-written |
 * | view-cache   | the thumbnail cache                     | all of it (rebuilt from ComfyUI on demand) |
 * | cut-renders  | data folder `cut-renders/`              | finished Cut renders past their week       |
 * | film-work    | data folder `film-work/`                | work folders no encode holds, untouched for {@link STALE_WORK_MIN_AGE_MS} |
 * | film-temp    | the OS temp folder's `prompt-studio-film/` | the same rule                           |
 *
 * Never a take, a film (`film-output/`), a Gallery copy, ComfyUI's output or input, a backup, an
 * export or any other saved data: nothing outside those folders is listed, so nothing else can be
 * picked. Work folders and temp files are passed over while any encode or job runs, since one may
 * be writing to them, and when "is anything running?" couldn't be answered.
 *
 * The page shows the sizes first; the clear runs as a server job after the person confirms, and
 * picks again then (cache-clear-server.ts). Admin only with sign-in on. Pure: shared by the
 * server and the page.
 */
import type { StorageViewer } from './usage';

export const STORAGE_CACHE_IDS = [
  'film-cache',
  'view-cache',
  'cut-renders',
  'film-work',
  'film-temp',
] as const;

export type StorageCacheId = (typeof STORAGE_CACHE_IDS)[number];

export function isStorageCacheId(value: unknown): value is StorageCacheId {
  return typeof value === 'string' && (STORAGE_CACHE_IDS as readonly string[]).includes(value);
}

/** A work folder or temp file untouched this long, held by no encode, may go. */
export const STALE_WORK_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** A half-written piece older than this was left by a stopped process (film-piece-cache.ts). */
export const STALE_PIECE_TMP_MS = 60 * 60 * 1000;

export const STORAGE_CACHE_INFO: Record<StorageCacheId, { label: string; note: string }> = {
  'film-cache': {
    label: 'Long-film piece cache',
    note: 'Pieces of long films kept so a recut renders only what changed. The next render of a long film makes them again.',
  },
  'view-cache': {
    label: 'Thumbnail cache',
    note: 'Smaller pictures for the Gallery and pickers. Made again from ComfyUI when a picture is shown.',
  },
  'cut-renders': {
    label: 'Cut room renders past their week',
    note: 'Finished renders from Cut’s render queue, kept a week to download. Renders waiting, running or under a week old stay.',
  },
  'film-work': {
    label: 'Film encode work folders left behind',
    note: 'Folders a film encode works in, normally removed when it ends; one stopped by a crash or restart stays. Only folders untouched for a day, while nothing is encoding.',
  },
  'film-temp': {
    label: 'Film and clip temp files',
    note: 'Scratch files in the system’s temp folder (clip finishing, voices, exports). Only files untouched for a day, while no job runs.',
  },
};

/** Why an item stays. */
export type CacheSkipReason = 'in-use' | 'recent' | 'job-running';

export const CACHE_SKIP_LABELS: Record<CacheSkipReason, string> = {
  'in-use': 'in use by an encode',
  recent: 'changed in the last day',
  'job-running': 'kept while a job runs',
};

export type CacheAmount = { items: number; bytes: number };

export type CachePreview = {
  id: StorageCacheId;
  label: string;
  note: string;
  /** What a clear would remove now. */
  clearable: CacheAmount;
  /** What stays, by reason (only reasons with something in them). */
  kept: Array<CacheAmount & { reason: CacheSkipReason }>;
  /** The folder couldn't be read: nothing is cleared from it. */
  unreadable?: string;
  /** Why work folders and temp files are all kept now (a job running, or couldn't check). */
  busy?: string;
};

export type CacheClearResult = {
  id: StorageCacheId;
  label: string;
  removed: number;
  freedBytes: number;
  /** Items that couldn't be removed (left as they were). */
  failed: number;
  kept: Array<CacheAmount & { reason: CacheSkipReason }>;
  unreadable?: string;
  busy?: string;
};

export type StorageClearJob = {
  id: string;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  caches: StorageCacheId[];
  results?: CacheClearResult[];
  error?: string;
};

/** One entry at the top of a work folder or the temp folder, as listed. */
export type WorkEntry = {
  name: string;
  bytes: number;
  /** Files inside (1 for a file). */
  files: number;
  /** The newest change time of it or anything inside it. */
  newestMs: number;
  /** Held by an encode running in this server (storage/work-folders-server.ts). */
  held: boolean;
};

export type WorkSelection = {
  selected: WorkEntry[];
  kept: Array<CacheAmount & { reason: CacheSkipReason }>;
};

/**
 * Which work folders and temp files may go: none held by an encode, none while a job runs (`busy`
 * non-null), none changed within `minAgeMs`. A held one is "in use" whatever else is true.
 */
export function selectStaleWork(
  entries: readonly WorkEntry[],
  options: { now: number; minAgeMs?: number; busy: string | null }
): WorkSelection {
  const minAge = options.minAgeMs ?? STALE_WORK_MIN_AGE_MS;
  const selected: WorkEntry[] = [];
  const kept = new Map<CacheSkipReason, CacheAmount>();
  const keep = (reason: CacheSkipReason, entry: WorkEntry) => {
    const amount = kept.get(reason) ?? { items: 0, bytes: 0 };
    amount.items += 1;
    amount.bytes += entry.bytes;
    kept.set(reason, amount);
  };
  for (const entry of entries) {
    if (entry.held) keep('in-use', entry);
    else if (options.busy !== null) keep('job-running', entry);
    // A time in the future (a clock change) reads as recent: kept.
    else if (!(options.now - entry.newestMs >= minAge)) keep('recent', entry);
    else selected.push(entry);
  }
  return { selected, kept: keptList(kept) };
}

const PIECE_NAME = /^[0-9a-f]{64}\.(mp4|mov)$/;

/**
 * The piece cache's files that may go: every finished piece (by its name, as film-piece-cache.ts
 * writes it) and a half-written copy older than {@link STALE_PIECE_TMP_MS}. Any other file in the
 * folder isn't the cache's and is left alone (not counted).
 */
export function selectPieceCacheFiles(
  files: ReadonlyArray<{ name: string; bytes: number; mtimeMs: number }>,
  now: number
): { selected: Array<{ name: string; bytes: number }>; kept: WorkSelection['kept'] } {
  const selected: Array<{ name: string; bytes: number }> = [];
  const kept = new Map<CacheSkipReason, CacheAmount>();
  for (const file of files) {
    if (PIECE_NAME.test(file.name)) {
      selected.push({ name: file.name, bytes: file.bytes });
    } else if (/^[0-9a-f]{64}\.(mp4|mov)\.\d+\.tmp$/.test(file.name)) {
      if (now - file.mtimeMs > STALE_PIECE_TMP_MS) {
        selected.push({ name: file.name, bytes: file.bytes });
      } else {
        const amount = kept.get('in-use') ?? { items: 0, bytes: 0 };
        amount.items += 1;
        amount.bytes += file.bytes;
        kept.set('in-use', amount);
      }
    }
  }
  return { selected, kept: keptList(kept) };
}

function keptList(kept: Map<CacheSkipReason, CacheAmount>): WorkSelection['kept'] {
  return (['in-use', 'job-running', 'recent'] as const)
    .filter(reason => kept.has(reason))
    .map(reason => ({ reason, ...kept.get(reason)! }));
}

/**
 * Who may clear: the caches are the whole install's, so the local user with sign-in off and an
 * admin with it on. Not the operator's token, nor any other account.
 */
export function storageClearAllowed(viewer: StorageViewer | null): boolean {
  if (!viewer) return false;
  if (viewer.kind === 'local') return true;
  return viewer.kind === 'user' && viewer.admin;
}

/** The ids a request named, known ones only, each once, in the page's order. */
export function normalizeCacheIds(raw: unknown): StorageCacheId[] {
  if (!Array.isArray(raw)) return [];
  const wanted = new Set(raw.filter(isStorageCacheId));
  return STORAGE_CACHE_IDS.filter(id => wanted.has(id));
}
