/**
 * The By film view's rows (Gallery item 2): the tree of one Cast (film-tree.ts) with each take
 * looked up in the Gallery by id, the filters applied, the holds respected. Pure: the phone and
 * desk views only draw what this returns.
 *
 * Rules the owner set (2026-12-10/11):
 * - a take shows only if its entry passes the filters; a Shot with no passing take is hidden;
 *   the header says how many of its takes show; the kept take is never silently dropped — a
 *   filter that hides it leaves a line saying so;
 * - a held, pending or unchecked take shows a plain "Held" tile: no picture, no words, no clip;
 *   a take whose entry is gone says so ("Picture not in the Gallery"), it never disappears;
 * - a take's clip with no Gallery entry (a server run's) is held until the server's held list
 *   has answered for its address — and stays held when that cannot be answered;
 * - a finished film is held when any of its shots is.
 */
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import type { FilmTreeShot, FilmTreeTake, FilmShotRef } from './film-tree';

export type FilmViewFilter = {
  /** At least this many stars (the take's own, else the entry's). */
  minStars?: 3 | 4;
  keptOnly?: boolean;
  hasClip?: boolean;
};

export const filmViewFilterActive = (filter: FilmViewFilter): boolean =>
  Boolean(filter.minStars || filter.keptOnly || filter.hasClip);

export type FilmEntryLookup = {
  /** Entries by id and by prompt id. */
  byKey: ReadonlyMap<string, ComfyGalleryEntry>;
  /** Prompt ids the adult check holds, withheld or has not passed (useHeldGalleryPromptIds). */
  held: ReadonlySet<string>;
};

export function filmEntryLookup(
  entries: readonly ComfyGalleryEntry[],
  held: ReadonlySet<string>
): FilmEntryLookup {
  const byKey = new Map<string, ComfyGalleryEntry>();
  for (const entry of entries) {
    byKey.set(entry.id, entry);
    if (entry.promptId && !byKey.has(entry.promptId)) byKey.set(entry.promptId, entry);
  }
  return { byKey, held };
}

export type TakeClipView =
  | { state: 'none' }
  | { state: 'entry'; entry: ComfyGalleryEntry }
  /** A clip with no Gallery entry: playable only once its address was asked about and is clear. */
  | { state: 'url'; url: string }
  | { state: 'held' }
  | { state: 'missing' };

export type TakeView = {
  take: FilmTreeTake;
  kept: boolean;
  /** `entry`: shown; `held`: a plain Held tile; `missing`: its picture is not in the Gallery. */
  state: 'entry' | 'held' | 'missing';
  entry?: ComfyGalleryEntry;
  stars?: number;
  clip: TakeClipView;
};

const keysOf = (take: FilmTreeTake): string[] =>
  [take.id, take.promptId].filter((key): key is string => Boolean(key?.trim()));

/** One take with its picture and clip found (or held, or missing). */
export function takeViewOf(
  take: FilmTreeTake,
  keptTakeId: string | undefined,
  lookup: FilmEntryLookup,
  clearedUrls: ReadonlySet<string> = new Set()
): TakeView {
  const keys = keysOf(take);
  const kept = keptTakeId === take.id;
  let clip: TakeClipView = { state: 'none' };
  if (take.clipPromptId) {
    const entry = lookup.byKey.get(take.clipPromptId);
    clip =
      lookup.held.has(take.clipPromptId) || (entry && lookup.held.has(entry.promptId))
        ? { state: 'held' }
        : entry
          ? { state: 'entry', entry }
          : take.clipUrl
            ? { state: 'url', url: take.clipUrl }
            : { state: 'missing' };
  } else if (take.clipUrl) {
    clip = { state: 'url', url: take.clipUrl };
  }
  // A clip with no entry plays only once the server said its address is clear.
  if (clip.state === 'url' && !clearedUrls.has(clip.url)) clip = { state: 'held' };
  const entry = keys.map(key => lookup.byKey.get(key)).find(Boolean);
  const isHeld =
    keys.some(key => lookup.held.has(key)) ||
    Boolean(entry && (lookup.held.has(entry.id) || lookup.held.has(entry.promptId)));
  // A held picture holds the clip made from it too.
  if (isHeld && clip.state !== 'none') clip = { state: 'held' };
  const stars = take.stars ?? entry?.reviewRating;
  const base = { take, kept, clip, ...(stars ? { stars } : {}) };
  if (isHeld) return { ...base, state: 'held' };
  if (!entry) return { ...base, state: 'missing' };
  return { ...base, state: 'entry', entry };
}

function passes(
  view: TakeView,
  filter: FilmViewFilter,
  galleryPass?: ReadonlySet<string>
): boolean {
  if (!filmViewFilterActive(filter) && !galleryPass) return true;
  // Held and missing takes cannot be judged against a filter: they show only with none.
  if (view.state !== 'entry') return false;
  // The Gallery's own filters (desk): only entries that pass them.
  if (galleryPass && view.entry && !galleryPass.has(view.entry.id)) return false;
  if (filter.keptOnly && !view.kept) return false;
  if (filter.minStars && (view.stars ?? 0) < filter.minStars) return false;
  if (filter.hasClip && view.clip.state === 'none') return false;
  return true;
}

export type ShotView = {
  shot: FilmTreeShot;
  /** The kept take, when shown. */
  kept: TakeView | null;
  /** The others shown, newest first. */
  others: TakeView[];
  shown: number;
  total: number;
  /** A filter hides the kept take: say so, never drop the marker. */
  keptHiddenByFilter: boolean;
  /** Takes a filter left out because they are held or missing (not judgeable). */
  notJudged: number;
  /** A filter (these or the Gallery's) is on for this view. */
  filtered: boolean;
};

export function shotViewOf(
  shot: FilmTreeShot,
  lookup: FilmEntryLookup,
  filter: FilmViewFilter,
  clearedUrls?: ReadonlySet<string>,
  /** The desk: ids of the entries that pass the Gallery's filters; unset when none is on. */
  galleryPass?: ReadonlySet<string>
): ShotView {
  const filtered = filmViewFilterActive(filter) || Boolean(galleryPass);
  const all = shot.takes.map(take => takeViewOf(take, shot.keptTakeId, lookup, clearedUrls));
  const shownViews = all.filter(view => passes(view, filter, galleryPass));
  const kept = shownViews.find(view => view.kept) ?? null;
  const others = shownViews.filter(view => !view.kept).sort((a, b) => b.take.at - a.take.at);
  const keptView = all.find(view => view.kept);
  return {
    shot,
    kept,
    others,
    shown: shownViews.length,
    total: all.length,
    keptHiddenByFilter: Boolean(keptView && !kept && filtered),
    notJudged: filtered ? all.filter(view => view.state !== 'entry').length : 0,
    filtered,
  };
}

/** A Shot shows when it has a take to show, or a filter hid its kept take (said, never dropped). */
export function shotVisible(view: ShotView, _filter?: FilmViewFilter): boolean {
  return !view.filtered || view.shown > 0 || view.keptHiddenByFilter;
}

export type FilmTileView = {
  id: string;
  entry: ComfyGalleryEntry | null;
  /** Held: any of its shots is held (a film inherits the hold), or the film itself is. */
  held: boolean;
};

/** The shots of a finished film as the tracing reads them. */
export function filmShotRefs(entry: ComfyGalleryEntry): FilmShotRef[] {
  return (entry.cutRecipe?.shots ?? []).map(shot => ({
    ...(shot.entryId ? { entryId: shot.entryId } : {}),
    ...(shot.stillEntryId ? { stillEntryId: shot.stillEntryId } : {}),
    ...(shot.url ? { url: shot.url } : {}),
  }));
}

/** A film is held when it or any of its shots' entries is held (one held shot holds the film). */
export function filmIsHeld(entry: ComfyGalleryEntry, held: ReadonlySet<string>): boolean {
  if (held.has(entry.id) || held.has(entry.promptId)) return true;
  return filmShotRefs(entry).some(
    ref =>
      (ref.entryId && held.has(ref.entryId)) || (ref.stillEntryId && held.has(ref.stillEntryId))
  );
}

/** The Cast's finished films: completed entries with a recipe. */
export function castFilms(
  entries: readonly ComfyGalleryEntry[],
  castId: string
): ComfyGalleryEntry[] {
  return entries
    .filter(
      entry =>
        entry.characterId === castId &&
        entry.status === 'completed' &&
        entry.cutRecipe?.shots?.length !== undefined &&
        entry.derivedKind === 'film'
    )
    .sort((a, b) => (b.completedAt ?? b.queuedAt) - (a.completedAt ?? a.queuedAt));
}

/**
 * The Cast's loose files: completed entries no Shot claims (as a take's still or clip), no
 * finished film, and not a version made from a claimed one (counted on its parent instead).
 * Newest first.
 */
export function looseEntries(
  entries: readonly ComfyGalleryEntry[],
  castId: string,
  claimed: ReadonlySet<string>
): { loose: ComfyGalleryEntry[]; versionsOf: Map<string, number> } {
  const isClaimed = (entry: ComfyGalleryEntry) =>
    claimed.has(entry.id) || claimed.has(entry.promptId);
  const versionsOf = new Map<string, number>();
  const loose: ComfyGalleryEntry[] = [];
  for (const entry of entries) {
    if (entry.characterId !== castId || entry.status !== 'completed' || entry.cutRecipe) continue;
    if (isClaimed(entry)) continue;
    const parent = entry.parentGalleryEntryId;
    if (parent && claimed.has(parent)) {
      versionsOf.set(parent, (versionsOf.get(parent) ?? 0) + 1);
      continue;
    }
    loose.push(entry);
  }
  loose.sort((a, b) => (b.completedAt ?? b.queuedAt) - (a.completedAt ?? a.queuedAt));
  return { loose, versionsOf };
}

/** Every id a take or clip answers to, for "claimed by a Shot". */
export function claimedKeys(shots: readonly FilmTreeShot[]): Set<string> {
  const out = new Set<string>();
  for (const shot of shots) {
    for (const take of shot.takes) {
      for (const key of [take.id, take.promptId, take.clipPromptId]) {
        if (key?.trim()) out.add(key.trim());
      }
    }
  }
  return out;
}
