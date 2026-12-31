/**
 * Where a Gallery file is used (Gallery brief item 3, 2026-12-10): the places that hold a
 * Gallery entry — a Shot's take, a Shot's kept take, a master, a Cut version, a finished film, a
 * Cast plate, an outfit plate, a room, a reference — as records, and the entries each one names.
 *
 * Pure and shared: the records are read on the server (usage-server.ts) from the saved data; a
 * feature adds its places through a registered source, so the Gallery never imports it
 * (docs/architecture-boundaries.md). The client reads the answer through /api/gallery/usage
 * (usage-client.ts).
 *
 * A record names entries the way saved data does: an entry id, a prompt id, a media URL
 * (`/api/gallery/media/<id>…`, `/api/comfyui/view?filename=…`) or a file name. An entry matches
 * by its id, its prompt id, or one of its files (protected-ids.ts galleryMediaMatchTokens, the
 * same rule the cap and Archive & purge keep entries by).
 */

import { UI_LABELS } from '../app/ui-labels';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { galleryEntryMatchTokens, galleryMediaMatchTokens } from './protected-ids';

/** The places the owner listed, in the order the details show them. */
export const GALLERY_USE_KINDS = [
  'kept-take',
  'take',
  'master',
  'cut-version',
  'film',
  'cast-plate',
  'outfit-plate',
  'room',
  'reference',
] as const;

export type GalleryUseKind = (typeof GALLERY_USE_KINDS)[number];

/** One place an entry is used: what it is, its name, and where to open it. */
export type GalleryUse = {
  kind: GalleryUseKind;
  /** "Shot “Cafe”", "Cast plate of Mia", "Cut version 3" — words a person reads. */
  label: string;
  /** A page that shows it, when there is one. */
  href?: string;
};

/** A place and the values it names entries by (ids, prompt ids, URLs, file names). */
export type GalleryUseRecord = GalleryUse & { refs: readonly (string | null | undefined)[] };

export const GALLERY_USE_KIND_LABELS: Record<GalleryUseKind, string> = {
  'kept-take': 'Kept take',
  take: 'Take',
  master: 'Master',
  'cut-version': 'Cut version',
  film: 'Finished film',
  'cast-plate': UI_LABELS.plate,
  'outfit-plate': UI_LABELS.dressedPlate,
  room: 'Room',
  reference: 'Reference',
};

export type GalleryMatchableEntry = Pick<ComfyGalleryEntry, 'id' | 'images'> &
  Partial<
    Pick<
      ComfyGalleryEntry,
      'promptId' | 'durableOriginalPath' | 'durableOriginalPaths' | 'derivedKind' | 'cutRecipe'
    >
  >;

/**
 * A finished film: nothing in the film uses it (it is the result), so it is never "not used
 * anywhere" — the filter and the counts leave films out rather than offer them for clearing.
 */
export function galleryEntryIsFilm(entry: GalleryMatchableEntry): boolean {
  return entry.derivedKind === 'film' || Boolean(entry.cutRecipe);
}

/** Every file a film's recipe names: its shots, sound bed and logo (what a re-cut reads). */
export function filmRecipeRefs(film: Pick<GalleryMatchableEntry, 'id' | 'cutRecipe'>): string[] {
  const recipe = film.cutRecipe;
  if (!recipe?.shots?.length) return [];
  const refs = [
    ...recipe.shots.flatMap(shot => [shot.entryId, shot.url]),
    recipe.audioBedUrl,
    recipe.logo?.url,
  ].map(ref => (typeof ref === 'string' ? ref.trim() : ''));
  // A film never uses itself (its own id is not among its shots).
  return refs.filter(ref => ref && ref !== film.id);
}

function placeKey(use: GalleryUse): string {
  return `${use.kind}\u0000${use.label}\u0000${use.href ?? ''}`;
}

/**
 * Each entry's uses, by entry id: only entries used somewhere are in the map. One place naming
 * an entry twice (its still and its clip) is listed once; a kept take is not also listed as a
 * take of the same Shot (the source says it once).
 */
export function galleryUsageIndex(
  entries: readonly GalleryMatchableEntry[],
  records: readonly GalleryUseRecord[]
): Map<string, GalleryUse[]> {
  const byToken = new Map<string, GalleryUse[]>();
  for (const record of records) {
    const use: GalleryUse = {
      kind: record.kind,
      label: record.label,
      ...(record.href ? { href: record.href } : {}),
    };
    const tokens = new Set<string>();
    for (const ref of record.refs) {
      for (const token of galleryMediaMatchTokens(ref)) tokens.add(token);
    }
    for (const token of tokens) {
      const list = byToken.get(token) ?? [];
      list.push(use);
      byToken.set(token, list);
    }
  }
  const out = new Map<string, GalleryUse[]>();
  if (byToken.size === 0) return out;
  for (const entry of entries) {
    const found = new Map<string, GalleryUse>();
    const tokens = new Set(galleryEntryMatchTokens(entry));
    // Saved data names a take by its prompt id, or the entry by its bare id.
    tokens.add(entry.id.toLowerCase());
    const promptId = entry.promptId?.trim().toLowerCase();
    if (promptId) tokens.add(promptId);
    for (const token of tokens) {
      for (const use of byToken.get(token) ?? []) found.set(placeKey(use), use);
    }
    if (found.size > 0) out.set(entry.id, sortUses([...found.values()]));
  }
  return out;
}

/** Uses in the order the details list them: by kind, then name. */
export function sortUses(uses: readonly GalleryUse[]): GalleryUse[] {
  const rank = new Map(GALLERY_USE_KINDS.map((kind, index) => [kind, index]));
  return [...uses].sort(
    (a, b) => (rank.get(a.kind) ?? 99) - (rank.get(b.kind) ?? 99) || a.label.localeCompare(b.label)
  );
}

export type GalleryUsageCounts = {
  /** Entries looked at. */
  total: number;
  used: number;
  /** Entries no place uses, finished films left out: what "Not used anywhere" shows. */
  unused: number;
  /** Finished films (never counted as unused: they are the result, not a part). */
  films: number;
  /** Entries used by each kind of place (an entry used by two kinds counts in both). */
  byKind: Record<GalleryUseKind, number>;
};

/** Counts for a page that lists totals (the Storage page). */
export function galleryUsageCounts(
  entries: readonly GalleryMatchableEntry[],
  index: ReadonlyMap<string, readonly GalleryUse[]>
): GalleryUsageCounts {
  const byKind = Object.fromEntries(GALLERY_USE_KINDS.map(kind => [kind, 0])) as Record<
    GalleryUseKind,
    number
  >;
  let used = 0;
  let unused = 0;
  let films = 0;
  for (const entry of entries) {
    const uses = index.get(entry.id);
    if (!uses?.length) {
      if (galleryEntryIsFilm(entry)) films += 1;
      else unused += 1;
      continue;
    }
    used += 1;
    for (const kind of new Set(uses.map(use => use.kind))) byKind[kind] += 1;
  }
  return { total: entries.length, used, unused, films, byKind };
}

/** "Kept take · Shot “Cafe”" — one line per place, for a warning or a list. */
export function galleryUseLine(use: GalleryUse): string {
  return `${GALLERY_USE_KIND_LABELS[use.kind]} · ${use.label}`;
}
