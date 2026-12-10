/**
 * A film take's own marks, as the Gallery sees them (Gallery item 5, PR 1, 2026-12-10): a Shot's
 * take is a Gallery entry (its id is the entry's prompt id), but its stars, Keep and Approve live
 * on the Scene, not on the entry. Play registers a source at app start
 * (docs/architecture-boundaries.md); the Gallery never imports the Scene code. With none
 * registered, no entry is a take and nothing changes.
 *
 * Two uses:
 * - protection: a take with 4★ or more, the Scene's kept take, or an approved take, stays through
 *   the local cap (cap.ts) and Archive & purge (protected-ids.ts), as a 4★ Gallery entry does;
 * - a rating given in the Gallery (desk, phone, Compare's winner, bulk) is written to the take
 *   too (comfyui-gallery.ts), so Shot shows it.
 *
 * Keys are the ids a take answers to: its id, its prompt id and its clip's prompt id. An entry
 * matches by its id or its prompt id.
 */

import { GALLERY_CAP_KEEPER_MIN_RATING } from './cap';

export type GalleryTakeMarks = {
  /** The take's own stars (1–5), when rated. */
  stars?: number;
  /** The Scene's kept take. */
  kept?: boolean;
  review?: 'approved' | 'rejected';
};

/** What a take source wrote: how many takes, or that it could not write. */
export type GalleryTakeRateResult = { written: number } | { failed: string };

export type GalleryTakeSource = {
  /** Every take's marks now, by each id it answers to. */
  marks: () => ReadonlyMap<string, GalleryTakeMarks>;
  /** Set the stars (null clears) of every take answering to one of `keys`. */
  rate: (keys: ReadonlySet<string>, stars: number | null) => GalleryTakeRateResult;
};

let source: GalleryTakeSource | null = null;

export function registerGalleryTakeSource(next: GalleryTakeSource | null): void {
  source = next;
}

/** The ids an entry may be a take under: its id and its prompt id. */
export function galleryTakeKeysOf(entry: { id: string; promptId?: string | null }): string[] {
  const keys = new Set<string>();
  for (const value of [entry.id, entry.promptId]) {
    const key = typeof value === 'string' ? value.trim() : '';
    if (key) keys.add(key);
  }
  return [...keys];
}

/** A take the film counts as a keeper: 4★ or more, kept, or approved. */
export function isGalleryTakeKeeper(marks: GalleryTakeMarks | undefined): boolean {
  if (!marks) return false;
  return (
    Boolean(marks.kept) ||
    marks.review === 'approved' ||
    (marks.stars ?? 0) >= GALLERY_CAP_KEEPER_MIN_RATING
  );
}

/**
 * The keys of every keeper take now. Null when the source's data would not read: the caller
 * then cannot tell, and says so (it never reads that as "no keepers"). Empty with no source.
 */
export function galleryTakeKeeperKeys(): Set<string> | null {
  if (!source) return new Set();
  let marks: ReadonlyMap<string, GalleryTakeMarks>;
  try {
    marks = source.marks();
  } catch {
    return null;
  }
  const keys = new Set<string>();
  for (const [key, mark] of marks) if (isGalleryTakeKeeper(mark)) keys.add(key);
  return keys;
}

export function galleryEntryIsTakeKeeper(
  entry: { id: string; promptId?: string | null },
  keeperKeys: ReadonlySet<string> | null | undefined
): boolean {
  if (!keeperKeys?.size) return false;
  return galleryTakeKeysOf(entry).some(key => keeperKeys.has(key));
}

/**
 * A Gallery rating written to the takes `entries` are (null clears the take's stars). Entries
 * that are no take write nothing (`written: 0`). `failed`: the Scene data would not save.
 */
export function rateGalleryTakes(
  entries: ReadonlyArray<{ id: string; promptId?: string | null }>,
  stars: number | null
): GalleryTakeRateResult {
  if (!source || entries.length === 0) return { written: 0 };
  const keys = new Set(entries.flatMap(galleryTakeKeysOf));
  if (keys.size === 0) return { written: 0 };
  try {
    return source.rate(keys, stars);
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}
