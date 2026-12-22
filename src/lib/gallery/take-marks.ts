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
  /** The take's own note (Shot's, or a run's). */
  note?: string;
};

/** What a take source wrote: how many takes, or that it could not write. */
export type GalleryTakeRateResult = { written: number } | { failed: string };

/**
 * A change the Gallery makes to a take (Gallery item 5, PR 1 remainder), through the Scene's own
 * paths: `note` is written only while the take's note is still `expected` (the one the Gallery
 * showed), so a note a run wrote since is never written over; `keep` keeps the take on its Shot;
 * `review` rejects it (`rejected`) or puts it back (null). The kept take can't be rejected.
 */
export type GalleryTakeChange =
  | { kind: 'note'; note: string; expected: string }
  | { kind: 'keep' }
  | { kind: 'review'; review: 'rejected' | null };

/**
 * What a change did. `refused`: nothing written — `kept` the take is its Shot's kept take (keep
 * another first); `note-changed` its note is no longer the one shown (`note`: the note now);
 * `run-busy` a run is working on its Shot, which may write the note (set it once the run is done).
 */
export type GalleryTakeChangeResult =
  | { written: number }
  | { failed: string }
  | { refused: 'kept' | 'note-changed' | 'run-busy'; note?: string };

export type GalleryTakeSource = {
  /** Every take's marks now, by each id it answers to. */
  marks: () => ReadonlyMap<string, GalleryTakeMarks>;
  /** Set the stars (null clears) of every take answering to one of `keys`. */
  rate: (keys: ReadonlySet<string>, stars: number | null) => GalleryTakeRateResult;
  /** Make one change to every take answering to one of `keys` (all or none). */
  change?: (keys: ReadonlySet<string>, change: GalleryTakeChange) => GalleryTakeChangeResult;
};

let source: GalleryTakeSource | null = null;

export function registerGalleryTakeSource(next: GalleryTakeSource | null): void {
  source = next;
}

/**
 * Every take's marks now, by each id it answers to. Empty with no source (no entry is a take);
 * null when the source's data would not read.
 */
export function readGalleryTakeMarks(): ReadonlyMap<string, GalleryTakeMarks> | null {
  if (!source) return new Map();
  try {
    return source.marks();
  } catch {
    return null;
  }
}

/** The marks of the take `entry` is, or undefined when it is no take. */
export function galleryTakeMarksOf(
  entry: { id: string; promptId?: string | null },
  marks: ReadonlyMap<string, GalleryTakeMarks> | null | undefined
): GalleryTakeMarks | undefined {
  if (!marks?.size) return undefined;
  for (const key of galleryTakeKeysOf(entry)) {
    const found = marks.get(key);
    if (found) return found;
  }
  return undefined;
}

/**
 * One change to the take `entry` is (see {@link GalleryTakeChange}). An entry that is no take, or
 * no source that writes: `written: 0`.
 */
export function changeGalleryTake(
  entry: { id: string; promptId?: string | null },
  change: GalleryTakeChange
): GalleryTakeChangeResult {
  if (!source?.change) return { written: 0 };
  const keys = new Set(galleryTakeKeysOf(entry));
  if (keys.size === 0) return { written: 0 };
  try {
    return source.change(keys, change);
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

/** Said once when the Shots would not read: takes then show as plain pictures. */
export const GALLERY_TAKE_MARKS_UNREADABLE =
  "Shot marks couldn't be read — takes show as plain pictures, and no note can be set in the lightbox. Until they read again, ratings don't teach the prompt tools or start Refine or upscales, and a Compare winner isn't rated.";

/**
 * Which note the lightbox edits for `entry`: the take's (`take`), the entry's own review note
 * (`entry`), or none (`none`) while the Shots would not read (`marks` null) — then a take can't be
 * told from a plain picture, and its note must not land on the entry by mistake.
 */
export function galleryLightboxNoteTarget(
  entry: { id: string; promptId?: string | null },
  marks: ReadonlyMap<string, GalleryTakeMarks> | null
): 'take' | 'entry' | 'none' {
  if (marks === null) return 'none';
  return galleryTakeMarksOf(entry, marks) ? 'take' : 'entry';
}

/** What to tell the user about a change that wrote nothing; null when it wrote. */
export function galleryTakeChangeMessage(result: GalleryTakeChangeResult): string | null {
  if ('failed' in result) return `The take's Shot could not be updated: ${result.failed}`;
  if ('refused' in result) {
    if (result.refused === 'kept') return 'This is the kept take — keep another take first.';
    if (result.refused === 'run-busy')
      return 'A run is working on this shot and may write its note — set it once the run is done.';
    return "The take's note changed since it was shown — nothing was written over it.";
  }
  return result.written > 0 ? null : 'This picture is no longer a take on a Shot.';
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

/**
 * Does a rating of `entry` teach the prompt tools and start the rating steps (Gallery item 5,
 * PR 2)? Yes for every picture that is no film take. For a film take only with
 * `filmTakeRatingsTeach` on (off by default): rating a take then sets its stars (on the entry and
 * on its Shot) and starts none of the prompt tools' steps. The pose keeper stats and Play's
 * kept-pose learning (useComfyUiGallery's setReviewRating) still count its 4–5★, as before. While the Shots would not read, a take can't be told from a plain
 * picture, so nothing is taught.
 */
export function galleryRatingTeaches(
  entry: { id: string; promptId?: string | null },
  settings: { filmTakeRatingsTeach?: boolean }
): boolean {
  if (settings.filmTakeRatingsTeach === true) return true;
  const marks = readGalleryTakeMarks();
  if (marks === null) return false;
  return !galleryTakeMarksOf(entry, marks);
}

/** Is `entry` a film take now? (Unreadable Shots: treated as one, as above.) */
export function galleryEntryIsFilmTake(entry: { id: string; promptId?: string | null }): boolean {
  const marks = readGalleryTakeMarks();
  return marks === null || Boolean(galleryTakeMarksOf(entry, marks));
}
