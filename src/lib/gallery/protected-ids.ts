/**
 * Gallery entries that must survive Archive & purge / Clear all:
 * favorites, ≥4★, Cast look keeperEntryIds, stills matching Cast look plates, film takes that are
 * keepers on their Shot (take-marks.ts: 4★+ take stars, kept or approved), renders the
 * production uses (reference-sources.ts), a Cast's other pictures (character/gallery-uses.ts), and
 * the shots of a film that stays and can be cut again.
 */

import { looksOf, type CharacterRecord } from '../character/os';
import { castWithRecentlyRemoved } from '../character/cast-remove';
import { castPictureUses } from '../character/gallery-uses';
import { isBrowserStorageReady, isSavedWorkLoaded } from '../storage/browser-storage';
import { isCutRecipe } from '../video/cut-recipe';
import {
  capGalleryEntriesForLocalStorage,
  GALLERY_CAP_KEEPER_MIN_RATING,
  galleryEntryTimestamp,
  type GalleryCapEntry,
  type GalleryCapResult,
  type GalleryCapSpare,
  type GalleryCapSpares,
} from './cap';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { isIdentityMediaUrl } from './media-client';
import {
  collectGalleryReferenceValues,
  notifyUnreadReferenceListsOnce,
  readGalleryReferenceValues,
  unreadReferenceListsMessage,
} from './reference-sources';
import { filmRecipeRefs, galleryEntryIsFilm } from './usage';
import { galleryEntryIsTakeKeeper, galleryTakeKeeperKeys } from './take-marks';

export type GalleryProtectableEntry = GalleryCapEntry &
  Pick<ComfyGalleryEntry, 'images' | 'durableOriginalPath' | 'durableOriginalPaths'> &
  Partial<Pick<ComfyGalleryEntry, 'promptId' | 'cutRecipe' | 'characterId'>>;

/** Normalize a URL or filename into match tokens (full string, basename, id:…). */
export function galleryMediaMatchTokens(value: string | null | undefined): string[] {
  const trimmed = value?.trim();
  if (!trimmed) {
    return [];
  }
  const tokens = new Set<string>();
  const lower = trimmed.toLowerCase();
  tokens.add(lower);

  const mediaMatch = trimmed.match(/\/api\/gallery\/media\/([^/?#]+)/i);
  if (mediaMatch?.[1]) {
    let entryId = mediaMatch[1];
    try {
      entryId = decodeURIComponent(entryId);
    } catch {
      // keep raw
    }
    const idLower = entryId.toLowerCase();
    if (idLower !== 'identity' && idLower !== 'persist' && !isIdentityMediaUrl(trimmed)) {
      tokens.add(`id:${idLower}`);
    }
  }

  const filenameMatch = trimmed.match(/[?&]filename=([^&]+)/i);
  if (filenameMatch?.[1]) {
    let filename = filenameMatch[1];
    try {
      filename = decodeURIComponent(filename.replace(/\+/g, ' '));
    } catch {
      // keep raw
    }
    const fn = filename.trim().toLowerCase();
    if (fn) {
      tokens.add(fn);
    }
  }

  const pathOnly = trimmed.split('?')[0] ?? '';
  const base = pathOnly.split('/').pop()?.trim();
  if (base && base.includes('.')) {
    let decoded = base;
    try {
      decoded = decodeURIComponent(base);
    } catch {
      // keep raw
    }
    tokens.add(decoded.toLowerCase());
  } else if (base && !base.includes('/') && trimmed === base) {
    // bare filename without extension still useful (Comfy input names)
    tokens.add(base.toLowerCase());
  }

  return [...tokens];
}

function addTokens(target: Set<string>, value: string | null | undefined): void {
  for (const token of galleryMediaMatchTokens(value)) {
    target.add(token);
  }
}

function collectPlateTokensFromReference(
  target: Set<string>,
  reference: CharacterRecord['reference'] | undefined
): void {
  if (!reference) {
    return;
  }
  addTokens(target, reference.originalUrl);
  addTokens(target, reference.isolatedUrl);
  addTokens(target, reference.originalFilename);
  addTokens(target, reference.isolatedFilename);
}

function collectPlateTokensFromIpAdapter(
  target: Set<string>,
  ip: CharacterRecord['ipAdapter'] | undefined
): void {
  if (!ip) {
    return;
  }
  addTokens(target, ip.imageUrl);
  addTokens(target, ip.comfyUrl);
  addTokens(target, ip.imageFilename);
  for (const filename of ip.imageFilenames ?? []) {
    addTokens(target, filename);
  }
}

/** Tokens from Cast character + look plates (URLs, filenames, durable media ids). */
export function collectCastPlateMediaTokens(characters: CharacterRecord[]): Set<string> {
  const tokens = new Set<string>();
  for (const character of characters) {
    collectPlateTokensFromReference(tokens, character.reference);
    collectPlateTokensFromIpAdapter(tokens, character.ipAdapter);
    for (const look of looksOf(character)) {
      collectPlateTokensFromReference(tokens, look.reference);
      collectPlateTokensFromIpAdapter(tokens, look.ipAdapter);
      for (const keeperId of look.keeperEntryIds ?? []) {
        const id = keeperId.trim();
        if (id) {
          tokens.add(`id:${id.toLowerCase()}`);
        }
      }
    }
  }
  return tokens;
}

/** Explicit look keeper entry ids across the Cast roster. */
export function collectCastKeeperEntryIds(characters: CharacterRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const character of characters) {
    for (const look of looksOf(character)) {
      for (const keeperId of look.keeperEntryIds ?? []) {
        const id = keeperId.trim();
        if (id) {
          ids.add(id);
        }
      }
      // A posed Keep's standing picture is Day and Story's plate (fitting/keeper-stand-in.ts).
      for (const standIn of Object.values(look.keeperStandIns ?? {})) {
        const id = standIn?.entryId?.trim();
        if (id) {
          ids.add(id);
        }
      }
    }
  }
  return ids;
}

/** An entry's own match tokens: `id:<id>` and its files' names (usage.ts matches by these too). */
export function galleryEntryMatchTokens(
  entry: Pick<
    GalleryProtectableEntry,
    'id' | 'images' | 'durableOriginalPath' | 'durableOriginalPaths'
  >
): string[] {
  const tokens = new Set<string>([`id:${entry.id.toLowerCase()}`]);
  for (const image of entry.images ?? []) {
    addTokens(tokens, image.filename);
  }
  addTokens(tokens, entry.durableOriginalPath);
  for (const path of entry.durableOriginalPaths ?? []) {
    addTokens(tokens, path ?? undefined);
  }
  return [...tokens];
}

/** Match tokens for the values the production holds (prompt ids, entry ids, media URLs). */
export function galleryReferenceTokens(values: Iterable<string>): Set<string> {
  const tokens = new Set<string>();
  for (const value of values) addTokens(tokens, value);
  return tokens;
}

/** The entry is one the production uses: by prompt id, entry id, or its media. */
export function galleryEntryIsReferenced(
  entry: GalleryProtectableEntry,
  referenceTokens: Set<string>
): boolean {
  if (referenceTokens.size === 0) return false;
  const promptId = entry.promptId?.trim().toLowerCase();
  if (promptId && referenceTokens.has(promptId)) return true;
  if (referenceTokens.has(entry.id.toLowerCase())) return true;
  return galleryEntryMatchTokens(entry).some(token => referenceTokens.has(token));
}

/** Ids of the entries the production uses now (the registered sources, read once). */
export function collectGalleryReferencedEntryIds(
  entries: readonly GalleryProtectableEntry[]
): Set<string> {
  const tokens = galleryReferenceTokens(collectGalleryReferenceValues());
  return new Set(
    entries.filter(entry => galleryEntryIsReferenced(entry, tokens)).map(entry => entry.id)
  );
}

export function galleryEntryMatchesCastPlate(
  entry: GalleryProtectableEntry,
  plateTokens: Set<string>
): boolean {
  if (plateTokens.size === 0) {
    return false;
  }
  for (const token of galleryEntryMatchTokens(entry)) {
    if (plateTokens.has(token)) {
      return true;
    }
  }
  return false;
}

export type GalleryProtectionReason =
  | 'favorite'
  | 'rating'
  | 'look-keeper'
  | 'cast-plate'
  | 'take-keeper'
  | 'in-production'
  /** The Scene data would not read, so whether it is a kept take is unknown: kept. */
  | 'take-unknown';

type GalleryProtectionOptions = {
  keeperEntryIds: Set<string>;
  plateTokens: Set<string>;
  referenceTokens?: Set<string>;
  /**
   * Keeper takes' ids (galleryTakeKeeperKeys). Null: they could not be read — every entry is
   * kept. Absent: takes aren't consulted.
   */
  takeKeeperKeys?: ReadonlySet<string> | null;
};

export function galleryEntryProtectionReason(
  entry: GalleryProtectableEntry,
  options: GalleryProtectionOptions
): GalleryProtectionReason | null {
  if (options.keeperEntryIds.has(entry.id)) {
    return 'look-keeper';
  }
  if (galleryEntryMatchesCastPlate(entry, options.plateTokens)) {
    return 'cast-plate';
  }
  if (options.takeKeeperKeys === null) {
    return 'take-unknown';
  }
  if (galleryEntryIsTakeKeeper(entry, options.takeKeeperKeys)) {
    return 'take-keeper';
  }
  if (options.referenceTokens && galleryEntryIsReferenced(entry, options.referenceTokens)) {
    return 'in-production';
  }
  if (entry.favorite) {
    return 'favorite';
  }
  if ((entry.reviewRating ?? 0) >= GALLERY_CAP_KEEPER_MIN_RATING) {
    return 'rating';
  }
  return null;
}

export function isGalleryArchiveProtected(
  entry: GalleryProtectableEntry,
  options: GalleryProtectionOptions
): boolean {
  return galleryEntryProtectionReason(entry, options) !== null;
}

/**
 * What the saved work says about these entries, read once: `isKeeper` is the rule above over the
 * Cast (with one just removed, while its Undo may still run), the production and the takes.
 */
let lastUnreadReferenceLists: string[] = [];

function readKeepers(characters: readonly CharacterRecord[]) {
  const cast = castWithRecentlyRemoved(characters);
  const uses = cast.flatMap(castPictureUses);
  const { values: refValues, failed } = readGalleryReferenceValues();
  const options: GalleryProtectionOptions = {
    keeperEntryIds: collectCastKeeperEntryIds(cast),
    plateTokens: collectCastPlateMediaTokens(cast),
    referenceTokens: galleryReferenceTokens([
      ...refValues,
      ...uses.flatMap(use => (use.givesWay ? [] : use.refs)),
    ]),
    takeKeeperKeys: galleryTakeKeeperKeys(),
  };
  const castIds = new Set(cast.map(character => character.id));
  return {
    failed,
    isKeeper: (entry: GalleryProtectableEntry) => isGalleryArchiveProtected(entry, options),
    filmCutTokens: galleryReferenceTokens(uses.flatMap(use => (use.givesWay ? use.refs : []))),
    /** A film Re-cut can cut again: it has its recipe, and its Cast page is still there. */
    canRecut: (entry: GalleryProtectableEntry) =>
      isCutRecipe(entry.cutRecipe) &&
      entry.cutRecipe.shots.length > 0 &&
      castIds.has(entry.characterId?.trim() ?? ''),
  };
}

/**
 * Partition gallery into protected keepers vs purgeable rest. A film's shots stay when the film
 * does and can still be cut again (#697); a film that goes takes no shots with it into the
 * keepers. `all`: the whole Gallery when `entries` is part of it: a film outside `entries` stays.
 */
export function partitionGalleryForArchivePurge<T extends GalleryProtectableEntry>(
  entries: T[],
  characters: CharacterRecord[],
  all: readonly GalleryProtectableEntry[] = entries
): { protected: T[]; purgeable: T[] } {
  // What is saved isn't read yet: which of them are used is unknown, so none may go.
  if (!isSavedWorkLoaded()) {
    lastUnreadReferenceLists = [];
    return { protected: entries, purgeable: [] };
  }
  const { failed, isKeeper, filmCutTokens, canRecut } = readKeepers(characters);
  if (failed.length > 0) {
    lastUnreadReferenceLists = failed;
    return { protected: entries, purgeable: [] };
  }
  lastUnreadReferenceLists = [];
  const keepers = new Set<GalleryProtectableEntry>(
    entries.filter(entry => isKeeper(entry) || galleryEntryIsReferenced(entry, filmCutTokens))
  );
  const leaving = new Set<string>(entries.flatMap(entry => (keepers.has(entry) ? [] : [entry.id])));
  const usedTokens = galleryReferenceTokens(
    all.flatMap(entry => (!leaving.has(entry.id) && canRecut(entry) ? filmRecipeRefs(entry) : []))
  );
  const protectedEntries: T[] = [];
  const purgeable: T[] = [];
  for (const entry of entries) {
    if (keepers.has(entry) || galleryEntryIsReferenced(entry, usedTokens)) {
      protectedEntries.push(entry);
    } else {
      purgeable.push(entry);
    }
  }
  return { protected: protectedEntries, purgeable };
}

/** What Purge rest and Archive & purge say when nothing may go. */
export function nothingToPurgeMessage(kept: number): string {
  if (kept === 0) return 'Gallery is empty.';
  if (lastUnreadReferenceLists.length > 0) {
    return unreadReferenceListsMessage(lastUnreadReferenceLists);
  }
  if (isSavedWorkLoaded()) {
    return `Nothing to purge — ${kept} keeper(s), plate(s) and renders in use stay.`;
  }
  return isBrowserStorageReady()
    ? "Your saved work couldn't be read, so nothing was removed. Reload the page and try again."
    : 'Your saved work is still loading, so nothing was removed. Try again in a moment.';
}

/**
 * What the size limit keeps first (`protectedIds`), and what it keeps while there is room
 * (`spares`, cap.ts): finished films, a film's shots and the clips of a Cast's film cut. Those can be nearly the
 * whole Gallery, and the limit must still make room for new renders.
 */
export function galleryCapProtection(
  entries: readonly GalleryProtectableEntry[],
  characters: readonly CharacterRecord[],
  loaded = readKeepers(characters)
): { failed: string[]; protectedIds: Set<string>; spares: GalleryCapSpares } {
  const { failed, isKeeper, filmCutTokens, canRecut } = loaded;
  if (failed.length > 0) return { failed, protectedIds: new Set(), spares: new Map() };
  const protectedIds = new Set(entries.filter(isKeeper).map(entry => entry.id));
  const byToken = new Map<string, GalleryCapSpare>();
  const note = (token: string, spare: GalleryCapSpare) => {
    const had = byToken.get(token);
    byToken.set(token, {
      at: Math.max(had?.at ?? 0, spare.at),
      held: Boolean(had?.held) || spare.held,
    });
  };
  for (const token of filmCutTokens) note(token, { at: 0, held: true });
  const spares = new Map<string, GalleryCapSpare>();
  for (const film of entries) {
    // A finished film keeps its place before loose renders, as the clips in a film cut do.
    if (galleryEntryIsFilm(film) && !protectedIds.has(film.id)) {
      spares.set(film.id, { at: galleryEntryTimestamp(film), held: true });
    }
    if (!canRecut(film)) continue;
    const spare = { at: galleryEntryTimestamp(film), held: protectedIds.has(film.id) };
    for (const token of galleryReferenceTokens(filmRecipeRefs(film))) note(token, spare);
  }
  if (byToken.size === 0) return { failed: [], protectedIds, spares };
  for (const entry of entries) {
    if (protectedIds.has(entry.id)) continue;
    const tokens = [entry.id, entry.promptId ?? ''].map(id => id.trim().toLowerCase());
    for (const token of [...tokens, ...galleryEntryMatchTokens(entry)]) {
      const spare = byToken.get(token);
      if (!spare) continue;
      const had = spares.get(entry.id);
      spares.set(entry.id, {
        at: Math.max(had?.at ?? 0, spare.at),
        held: Boolean(had?.held) || spare.held,
      });
    }
  }
  return { failed: [], protectedIds, spares };
}

/** The Gallery's size limit over the saved work. Nothing goes while that isn't loaded. */
export function capGalleryForSavedWork<T extends GalleryProtectableEntry>(
  entries: T[],
  max: number,
  characters: readonly CharacterRecord[]
): GalleryCapResult<T> {
  if (entries.length <= max || !isSavedWorkLoaded()) return { kept: entries, evicted: [] };
  const { failed, protectedIds, spares } = galleryCapProtection(entries, characters);
  if (failed.length > 0) {
    notifyUnreadReferenceListsOnce(failed);
    return { kept: entries, evicted: [] };
  }
  return capGalleryEntriesForLocalStorage(entries, max, protectedIds, spares);
}
