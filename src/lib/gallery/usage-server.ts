import 'server-only';

/**
 * Where a Gallery file is used, on the server (Gallery brief item 3, 2026-12-10). Reads one
 * account's saved data — the settings cache (Shots, Short, Story, Cut), the studio extras (Cast,
 * dressed plates, saved stories) and its Gallery rows — and turns it into place records
 * (usage.ts). The browser syncs all of it here (storage/auto-storage-sync.ts), so the answer
 * needs nothing that lives only in a browser.
 *
 * Built in (shared): finished films (a film entry's cut recipe) and Cast plates. A feature adds
 * its own places with {@link registerGalleryUsageSource} (Play: lib/play/gallery-usage-server.ts),
 * so the Gallery never imports it (docs/architecture-boundaries.md).
 *
 * For a page that counts (the Storage page): {@link galleryUsageForUser} gives the index and
 * the counts; the sources must be registered first (the Play route /api/gallery/usage does).
 */

import { looksOf, type CharacterRecord } from '../character/os';
import { isAuthEnabled } from '../auth/store';
import { readNamespaceStorage } from '../sqlite/namespace-storage';
import { isServerStorageEnabled } from '../storage/server-storage';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  galleryUsageCounts,
  galleryUsageIndex,
  type GalleryUsageCounts,
  type GalleryUse,
  type GalleryUseRecord,
} from './usage';

/** One account's saved data, as stored. */
export type GalleryUsageData = {
  /** The settings cache: `tools.scene`, `tools.day`, `tools.cut`, `tools.roleplay`… */
  settings: { tools?: Record<string, unknown> } | null;
  /** The studio extras: `characters`, `dressPlates`, `roleplayLibrary`… */
  extras: Record<string, unknown> | null;
  /** Its Gallery rows. */
  entries: readonly ComfyGalleryEntry[];
};

export type GalleryUsageSource = (data: GalleryUsageData) => GalleryUseRecord[];

const sources = new Map<string, GalleryUsageSource>();

/** Add a feature's places (one per id: registering again replaces it). */
export function registerGalleryUsageSource(id: string, source: GalleryUsageSource): void {
  sources.set(id, source);
}

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function filmTitle(film: ComfyGalleryEntry): string {
  return (
    trimmed(film.cutRecipe?.titleCard?.title) ||
    film.prompt?.replace(/\s+/g, ' ').trim().slice(0, 48) ||
    'A film'
  );
}

/** Finished films: every shot, sound bed and logo a film's cut recipe names. */
export function filmUseRecords(entries: readonly ComfyGalleryEntry[]): GalleryUseRecord[] {
  const out: GalleryUseRecord[] = [];
  for (const film of entries) {
    const recipe = film.cutRecipe;
    if (!recipe?.shots?.length) continue;
    const refs: string[] = [];
    for (const shot of recipe.shots) refs.push(trimmed(shot.entryId), trimmed(shot.url));
    refs.push(trimmed(recipe.audioBedUrl), trimmed(recipe.logo?.url));
    out.push({
      kind: 'film',
      label: `Film “${filmTitle(film)}”`,
      href: `/gallery?focus=${encodeURIComponent(film.id)}`,
      // A film never uses itself (its own id is not among its shots).
      refs: refs.filter(ref => ref && ref !== film.id),
    });
  }
  return out;
}

function plateRefs(
  reference: CharacterRecord['reference'] | undefined,
  ip: CharacterRecord['ipAdapter'] | undefined
): string[] {
  return [
    reference?.originalUrl,
    reference?.isolatedUrl,
    reference?.originalFilename,
    reference?.isolatedFilename,
    ip?.imageUrl,
    ip?.comfyUrl,
    ip?.imageFilename,
    ...(ip?.imageFilenames ?? []),
  ].map(trimmed);
}

/**
 * Cast plates: a Cast member's plate and each look's plate, its kept stills and posed Keeps'
 * standing pictures (the fields the cap and Archive & purge keep by, protected-ids.ts).
 */
export function castPlateUseRecords(characters: readonly CharacterRecord[]): GalleryUseRecord[] {
  const out: GalleryUseRecord[] = [];
  for (const character of characters) {
    if (!character || typeof character !== 'object' || !character.id) continue;
    const name = trimmed(character.name) || 'a Cast member';
    const href = `/characters/${encodeURIComponent(character.id)}`;
    const refs = plateRefs(character.reference, character.ipAdapter);
    for (const look of looksOf(character)) {
      refs.push(...plateRefs(look.reference, look.ipAdapter));
      for (const id of look.keeperEntryIds ?? []) refs.push(trimmed(id));
      for (const standIn of Object.values(look.keeperStandIns ?? {})) {
        refs.push(trimmed(standIn?.entryId));
      }
    }
    const named = refs.filter(Boolean);
    if (named.length) out.push({ kind: 'cast-plate', label: name, href, refs: named });
  }
  return out;
}

function charactersOf(extras: GalleryUsageData['extras']): CharacterRecord[] {
  const list = extras?.characters;
  return Array.isArray(list) ? (list as CharacterRecord[]) : [];
}

export type GalleryUsageRecordsResult = {
  records: GalleryUseRecord[];
  /** Sources that ran (`films`, `cast-plates`, then each registered id, e.g. `play`). */
  sources: string[];
  /** Sources whose data would not read (their places are missing from `records`). */
  failed: string[];
};

/**
 * Whether the answer covers every place: each source in `expected` ran, and none failed. A
 * caller that needs a feature's places (the Play route needs `play`) must check this, never
 * read a missing source as "not used".
 */
export function galleryUsageComplete(
  result: Pick<GalleryUsageRecordsResult, 'sources' | 'failed'>,
  expected: readonly string[]
): boolean {
  return result.failed.length === 0 && expected.every(id => result.sources.includes(id));
}

/** Every place record in `data`: the built-in ones, then each registered source's. */
export function galleryUseRecordsFrom(data: GalleryUsageData): GalleryUsageRecordsResult {
  const records: GalleryUseRecord[] = [];
  const ran: string[] = [];
  const failed: string[] = [];
  const run = (id: string, source: GalleryUsageSource) => {
    try {
      records.push(...source(data));
      ran.push(id);
    } catch {
      failed.push(id);
    }
  };
  run('films', ({ entries }) => filmUseRecords(entries));
  run('cast-plates', ({ extras }) => castPlateUseRecords(charactersOf(extras)));
  for (const [id, source] of sources) run(id, source);
  return { records, sources: ran, failed };
}

/**
 * One account's saved data from the server store, read only (never the storage route's reader,
 * which rewrites a settings copy holding scripts). `userId`: the signed-in user from the
 * session (storage/storage-user.ts resolveStorageUser); null with sign-in off — the shared
 * store, as the storage route keeps it then.
 */
export function readGalleryUsageData(userId: string | null): GalleryUsageData {
  const owner = (isAuthEnabled() ? userId?.trim() : null) || null;
  const settings = readNamespaceStorage<GalleryUsageData['settings']>('settings-cache', owner);
  const extras = readNamespaceStorage<GalleryUsageData['extras']>('studio-extras', owner);
  const entries = readNamespaceStorage<ComfyGalleryEntry[]>('comfy-gallery', owner);
  return {
    settings: settings && typeof settings === 'object' ? settings : null,
    extras: extras && typeof extras === 'object' ? extras : null,
    entries: Array.isArray(entries) ? entries : [],
  };
}

export type GalleryUsageUnavailable = { available: false; reason: string };

/** The place records for one account, or why they can't be read. */
export function galleryUseRecordsForUser(
  userId: string | null
): (GalleryUsageRecordsResult & { available: true }) | GalleryUsageUnavailable {
  if (!isServerStorageEnabled()) {
    return {
      available: false,
      reason: 'Server storage is off (PROMPT_DATA_DIR is not set), so saved work can’t be read.',
    };
  }
  try {
    return { available: true, ...galleryUseRecordsFrom(readGalleryUsageData(userId)) };
  } catch {
    return { available: false, reason: 'The saved work would not read.' };
  }
}

/** Each of the account's Gallery entries' uses, and the counts (the Storage page's numbers). */
export function galleryUsageForUser(userId: string | null):
  | {
      available: true;
      index: Map<string, GalleryUse[]>;
      /** Over the server's Gallery rows only: entries still only in a browser aren't counted. */
      counts: GalleryUsageCounts;
      sources: string[];
      failed: string[];
    }
  | GalleryUsageUnavailable {
  if (!isServerStorageEnabled()) return galleryUseRecordsForUser(userId) as GalleryUsageUnavailable;
  let data: GalleryUsageData;
  try {
    data = readGalleryUsageData(userId);
  } catch {
    return { available: false, reason: 'The saved work would not read.' };
  }
  const { records, sources: ran, failed } = galleryUseRecordsFrom(data);
  const index = galleryUsageIndex(data.entries, records);
  return {
    available: true,
    index,
    counts: galleryUsageCounts(data.entries, index),
    sources: ran,
    failed,
  };
}
