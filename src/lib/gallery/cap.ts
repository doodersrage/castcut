import { galleryEntryIsTakeKeeper, galleryTakeKeeperKeys } from './take-marks';

export type GalleryCapEntry = Pick<
  import('./comfyui-gallery-entry').ComfyGalleryEntry,
  'id' | 'favorite' | 'reviewRating' | 'queuedAt' | 'completedAt'
> &
  Partial<Pick<import('./comfyui-gallery-entry').ComfyGalleryEntry, 'promptId'>>;

/** Ratings at or above this are treated as keepers, same as favorite. */
export const GALLERY_CAP_KEEPER_MIN_RATING = 4;

export function galleryEntryTimestamp(entry: GalleryCapEntry): number {
  return entry.completedAt ?? entry.queuedAt ?? 0;
}

/**
 * A favorite, a 4★+ entry, one of `protectedIds`, or a film take that is a keeper on its Shot
 * (`takeKeeperKeys`, take-marks.ts: 4★+ take stars, the kept take, or approved).
 */
export function isGalleryCapKeeper(
  entry: GalleryCapEntry,
  protectedIds?: ReadonlySet<string>,
  takeKeeperKeys?: ReadonlySet<string> | null
): boolean {
  if (protectedIds?.has(entry.id)) {
    return true;
  }
  if (galleryEntryIsTakeKeeper(entry, takeKeeperKeys)) {
    return true;
  }
  return Boolean(entry.favorite) || (entry.reviewRating ?? 0) >= GALLERY_CAP_KEEPER_MIN_RATING;
}

/**
 * An entry a film still uses, kept while there is room. `at`: when the newest film using it was
 * cut, so a film and its shots are kept or dropped together. `held`: that film is itself kept.
 */
export type GalleryCapSpare = { at: number; held: boolean };
export type GalleryCapSpares = ReadonlyMap<string, GalleryCapSpare>;

/** The share of the limit held spares leave for other renders, so new ones always have room. */
export const GALLERY_CAP_NEW_RENDER_SHARE = 0.1;

/** Entries that would be dropped if the local cap were applied now (or next trim). */
export function previewGalleryCapEviction<T extends GalleryCapEntry>(
  entries: T[],
  max: number,
  protectedIds?: ReadonlySet<string>,
  spares?: GalleryCapSpares
): T[] {
  if (max <= 0) {
    return [];
  }
  if (entries.length > max) {
    return capGalleryEntriesForLocalStorage(entries, max, protectedIds, spares).evicted;
  }
  const headroom = Math.max(8, Math.ceil(max * 0.05));
  const projectedMax = Math.max(1, max - headroom);
  if (entries.length <= projectedMax) {
    return [];
  }
  return capGalleryEntriesForLocalStorage(entries, projectedMax, protectedIds, spares).evicted;
}

export type GalleryCapResult<T extends GalleryCapEntry> = {
  kept: T[];
  evicted: T[];
};

export type GalleryCapWarningLevel = 'none' | 'notice' | 'urgent';

export function assessGalleryCapWarning(
  count: number,
  max: number
): { level: GalleryCapWarningLevel; message: string | null } {
  if (max <= 0 || count < max * 0.85) {
    return { level: 'none', message: null };
  }
  if (count >= max) {
    return {
      level: 'urgent',
      message: `Gallery at the ${max.toLocaleString()}-entry local cap. Unrated entries may be evicted on save — export or rate favorites to keep them.`,
    };
  }
  return {
    level: 'notice',
    message: `Gallery approaching the ${max.toLocaleString()}-entry local cap (${count.toLocaleString()} stored). Server sync keeps full history when PROMPT_DATA_DIR is enabled.`,
  };
}

/**
 * Trims `entries` down to `max` for local (browser) storage, preferring to
 * keep favorites / 4-5★ rated entries over plain unrated ones even when the
 * unrated ones are newer. Server storage should retain the full, untrimmed
 * list so `evicted` entries are never permanently lost — see
 * gallery-server-sync.ts.
 */
export function capGalleryEntriesForLocalStorage<T extends GalleryCapEntry>(
  entries: T[],
  max: number,
  protectedIds?: ReadonlySet<string>,
  spares?: GalleryCapSpares
): GalleryCapResult<T> {
  if (entries.length <= max || max < 0) {
    return { kept: entries, evicted: [] };
  }
  // Takes kept, approved or rated 4★+ on their Shot. When the Scene data would not read, which
  // takes are keepers is unknown: nothing is trimmed this time (the cap is a soft limit).
  const takeKeeperKeys = galleryTakeKeeperKeys();
  if (takeKeeperKeys === null) {
    return { kept: entries, evicted: [] };
  }

  const keepers: T[] = [];
  const rest: T[] = [];
  for (const entry of entries) {
    if (isGalleryCapKeeper(entry, protectedIds, takeKeeperKeys)) {
      keepers.push(entry);
    } else {
      rest.push(entry);
    }
  }

  const at = (entry: T) => Math.max(galleryEntryTimestamp(entry), spares?.get(entry.id)?.at ?? 0);
  const byNewest = (a: T, b: T) => galleryEntryTimestamp(b) - galleryEntryTimestamp(a);
  const byLastUse = (a: T, b: T) => at(b) - at(a);
  keepers.sort(byNewest);
  rest.sort(byLastUse);

  if (keepers.length >= max) {
    return {
      kept: keepers.slice(0, max),
      evicted: [...keepers.slice(max), ...rest],
    };
  }

  const restBudget = max - keepers.length;
  // Held spares first, but never into the share left for other renders.
  const others = rest.filter(entry => !spares?.get(entry.id)?.held);
  const share = Math.min(others.length, Math.ceil(max * GALLERY_CAP_NEW_RENDER_SHARE));
  const held = rest
    .filter(entry => spares?.get(entry.id)?.held)
    .slice(0, Math.max(0, restBudget - share));
  const heldIds = new Set(held.map(entry => entry.id));
  const pool = rest.filter(entry => !heldIds.has(entry.id));
  const keptRest = [...held, ...pool.slice(0, restBudget - held.length)];
  const evictedRest = pool.slice(restBudget - held.length);

  const kept = [...keepers, ...keptRest].sort(byNewest);
  return { kept, evicted: evictedRest };
}
