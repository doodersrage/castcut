'use client';

/**
 * A Cast bundle (.tar): the Cast file's record, Story and Day plan, plus the pictures the plain
 * Cast file leaves behind — every look's plate and face, earlier plates, dress plates, packshots
 * (ComfyUI files, under their own names) — and its films (optionally its stills too) with their
 * Gallery entries and kept copies. The archive and the chunked restore are the Pictures backup's
 * (media-backup-server.ts); this adds which files, and adding the Cast from its data file.
 */
import { importedEntryAdultMark } from '../gallery/picture-check';
import {
  getCharacter,
  loadCharacters,
  looksOf,
  lookPlateKey,
  slugCharacterName,
  upsertCharacter,
  type CharacterRecord,
} from '../character/os';
import { castFileDay, castFileName, placeImportedCast, type CastFileDay } from './transfer';
import { loadComfyGallery, saveComfyGallery } from '../gallery/comfyui-gallery';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { loadComfyUiSettings } from '../comfyui/settings';
import type { DayDressPlateEntry } from '../day/dress-plate-cache';
import { loadDressPlates, replaceDressPlates } from '../day/dress-plate-store';
import { isSharedPlateUrl, plateUrl } from '../gallery/shared-plate';
import { collectComfyFileRefs, type ComfyFileRef } from '../storage/media-backup-refs';
import {
  restoreNotWrittenMessage,
  restorePicturesBackup,
  type MediaRestoreProgress,
  type MediaRestoreStatus,
  waitForBackupResult,
  BACKUP_KEEP_OPEN,
} from '../storage/media-backup-client';
import { isAssembledFilmEntry } from '../media/kind';
import {
  adultEntriesThatMayLeave,
  adultHeldLeftOutMessage,
  serverNamedEntriesNote,
} from '../gallery/adult-check';
import { DEFAULT_DAY_TOOL_CACHE } from '../play/settings';
import {
  getRoleplayLibrarySession,
  roleplayLibraryIdForCharacter,
  upsertRoleplayLibrarySession,
  type RoleplayLibrarySession,
} from '../story/roleplay-library';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '../settings/cache';
import { loadDayBoard } from '../day/day-board-client';

export const CAST_BUNDLE_KIND = 'castcut-cast-bundle';
export const CAST_BUNDLE_VERSION = 1;

export type CastBundleData = {
  kind: typeof CAST_BUNDLE_KIND;
  version: number;
  exportedAt: number;
  /** The whole record, file names and all: the bundle carries those files. */
  character: CharacterRecord;
  stories: RoleplayLibrarySession[];
  day?: CastFileDay;
  galleryEntries: ComfyGalleryEntry[];
  dressPlates: DayDressPlateEntry[];
};

/**
 * The Cast's Gallery entries a bundle carries: its films, and its stills when asked — never one
 * the adult check hasn't passed, nor one made from such a take (adult-check.ts).
 */
export function castBundleEntries(
  gallery: ComfyGalleryEntry[],
  characterId: string,
  includeStills: boolean
): ComfyGalleryEntry[] {
  return adultEntriesThatMayLeave(
    castBundleCandidates(gallery, characterId, includeStills),
    gallery
  );
}

/** The Cast's entries a bundle would carry before the adult check's say. */
function castBundleCandidates(
  gallery: ComfyGalleryEntry[],
  characterId: string,
  includeStills: boolean
): ComfyGalleryEntry[] {
  return gallery.filter(
    entry =>
      entry.characterId === characterId &&
      entry.status === 'completed' &&
      (includeStills || isAssembledFilmEntry(entry))
  );
}

/** Dress plates made from any of the Cast's plates, current or earlier (keyed by the plate). */
export function castBundleDressPlates(
  plates: DayDressPlateEntry[],
  character: CharacterRecord
): DayDressPlateEntry[] {
  const names = new Set<string>();
  for (const look of looksOf(character)) {
    for (const entry of [look, ...(look.plateHistory ?? [])]) {
      const reference = entry.reference;
      for (const value of [
        reference?.isolatedFilename,
        reference?.originalFilename,
        reference?.isolatedUrl,
        reference?.originalUrl,
        entry.ipAdapter?.imageFilename,
        lookPlateKey(entry),
      ]) {
        if (value?.trim()) names.add(value.trim());
      }
    }
  }
  return plates.filter(plate => {
    const source = plate.key.split('|')[1]?.trim() ?? '';
    return Boolean(source) && [...names].some(name => source === name || source.endsWith(name));
  });
}

/**
 * Kept copies the Cast's data shows through `/api/gallery/media/<id>` — its look plates
 * (`cast-plate-…`), earlier plates, dress plates — besides its Gallery entries.
 */
export function galleryMediaIdsIn(value: unknown): string[] {
  const ids = new Set<string>();
  for (const match of JSON.stringify(value ?? null).matchAll(
    /\/api\/gallery\/media\/([A-Za-z0-9._-]{1,128})/g
  )) {
    // A name all Casts' plates had holds any one of them: the picture's own file goes instead.
    if (!isSharedPlateUrl(match[0])) ids.add(match[1]!);
  }
  return [...ids];
}

/** The ComfyUI files of pictures saved with an address all Casts' plates had (shared-plate.ts). */
export function sharedPlateFilesIn(value: unknown): ComfyFileRef[] {
  const own: string[] = [];
  JSON.stringify(value ?? null, function (this: Record<string, unknown>, key, child: unknown) {
    if (typeof child === 'string' && isSharedPlateUrl(child)) {
      const name = this[key.replace(/Url$/, 'Filename')] ?? this.filename;
      if (typeof name === 'string') own.push(plateUrl(child, name));
    }
    return child;
  });
  return collectComfyFileRefs({ own });
}

/** Counts for the export panel. */
export function castBundleCounts(characterId: string): { films: number; stills: number } {
  const entries = castBundleEntries(loadComfyGallery(), characterId, true);
  const films = entries.filter(entry => isAssembledFilmEntry(entry)).length;
  return { films, stills: entries.length - films };
}

function castDayPlan(character: CharacterRecord): CastFileDay | undefined {
  const day = loadDayBoard();
  const activeId = loadSettingsCache().shared.activeCharacterId?.trim();
  const dayOwner = day.stillsCharacterId?.trim() || activeId;
  return dayOwner === character.id ? castFileDay(day) : castFileDay(day.parkedDays?.[character.id]);
}

export async function downloadCastBundle(
  characterId: string,
  options: { includeStills: boolean }
): Promise<CastBundleDone> {
  const character = getCharacter(characterId);
  if (!character) throw new Error('That Cast character is not on this device.');
  const sessionId = roleplayLibraryIdForCharacter(character.id);
  const story = sessionId ? getRoleplayLibrarySession(sessionId) : null;
  const gallery = loadComfyGallery();
  const galleryEntries = castBundleEntries(gallery, character.id, options.includeStills);
  const heldEntries =
    castBundleCandidates(gallery, character.id, options.includeStills).length -
    galleryEntries.length;
  const dressPlates = castBundleDressPlates(loadDressPlates(), character);
  const data: CastBundleData = {
    kind: CAST_BUNDLE_KIND,
    version: CAST_BUNDLE_VERSION,
    exportedAt: Date.now(),
    character,
    stories: story ? [story] : [],
    ...(castDayPlan(character) ? { day: castDayPlan(character) } : {}),
    galleryEntries,
    dressPlates,
  };
  // The record's pictures, the dress plates, and the ComfyUI files of entries the Gallery kept no
  // copy of (a film or a kept still travels as its copy; its `images` only name it).
  // `galleryEntries` is not a key the collector skips.
  const comfyFiles = collectComfyFileRefs({
    character,
    dressPlates,
    storyPlates: sharedPlateFilesIn(data.stories),
    galleryEntries: galleryEntries
      .filter(entry => !entry.durableOriginalPath?.trim())
      .map(entry => ({ images: entry.images })),
  });
  const response = await fetch('/api/storage/media-backup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      comfyFiles,
      galleryEntryIds: [
        ...new Set([
          ...galleryEntries.map(entry => entry.id),
          ...galleryMediaIdsIn({ character, dressPlates, stories: data.stories }),
        ]),
      ],
      castData: JSON.stringify(data),
      filename: castFileName(character.name).replace(/\.json$/i, '') + '-bundle',
      comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    url?: string;
    error?: string;
    /** Files the server left out: the adult check hasn't passed them. */
    adultHeldLeftOut?: number;
    /** Pictures it can send. */
    comfyFiles?: number;
    /** What the server said it left out: how many, and why. */
    message?: string;
  };
  if (!response.ok || !body.url) throw new Error(body.error ?? `HTTP ${response.status}`);
  const link = document.createElement('a');
  link.href = body.url;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return {
    entries: galleryEntries.length,
    pictures: body.comfyFiles ?? comfyFiles.length,
    url: body.url,
    adultHeldLeftOut: heldEntries + (body.adultHeldLeftOut ?? 0),
    ...(body.message
      ? { serverLeftOut: body.adultHeldLeftOut ?? 0, serverMessage: body.message }
      : {}),
  };
}

/** What a bundle download did. */
export type CastBundleDone = {
  entries: number;
  /** At most: what is really in it is known once it is written (castBundleResult). */
  pictures: number;
  url?: string;
  adultHeldLeftOut: number;
  /** Of those, how many the server left out, and its own note on them (count and reasons). */
  serverLeftOut?: number;
  serverMessage?: string;
};

/** What this page itself left out of it. */
function leftOutByPage(done: CastBundleDone): string[] {
  const count = done.adultHeldLeftOut - (done.serverMessage ? (done.serverLeftOut ?? 0) : 0);
  return count > 0 ? [adultHeldLeftOutMessage(count, 'item')] : [];
}

/** What is really in the bundle, once it is written; null when `signal` ended the wait. */
export async function castBundleResult(
  done: CastBundleDone,
  options: { signal?: AbortSignal; askMs?: number } = {}
): Promise<string | null> {
  const result = done.url ? await waitForBackupResult(done.url, options) : null;
  return result && [`Cast bundle: ${result}`, ...leftOutByPage(done)].join(' ');
}

/**
 * The note shown when a bundle download starts: what went, and what was left out — with the
 * server's reasons when it gave them (a film it can't check from its clips), never a silent drop.
 */
export function castBundleDoneNote(done: CastBundleDone): string {
  const went = `Download started: the Cast, up to ${done.pictures} pictures and ${done.entries} Gallery ${done.entries === 1 ? 'entry' : 'entries'}. Import it on the other install with Import a Cast file. ${BACKUP_KEEP_OPEN}`;
  return [went, ...leftOutByPage(done), ...(done.serverMessage ? [done.serverMessage] : [])].join(
    ' '
  );
}

/**
 * Media links name the install they came from (`comfyUrl=` on view links, an entry's
 * `comfyUrl`); on this install they must point at its own ComfyUI.
 */
export function withoutOldComfyHost<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value).replace(/([?&])comfyUrl=[^&"\\]*(&?)/g, (_match, lead, tail) =>
      tail ? lead : ''
    )
  ) as T;
}

function newCastId(): string {
  return `char-${crypto.randomUUID()}`;
}

export function parseCastBundleData(text: string | undefined): CastBundleData | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text) as Partial<CastBundleData>;
    if (data.kind !== CAST_BUNDLE_KIND || typeof data.version !== 'number') return null;
    if (data.version > CAST_BUNDLE_VERSION) return null;
    if (!data.character || typeof data.character.name !== 'string') return null;
    return {
      kind: CAST_BUNDLE_KIND,
      version: data.version,
      exportedAt: typeof data.exportedAt === 'number' ? data.exportedAt : 0,
      character: data.character,
      stories: Array.isArray(data.stories) ? data.stories : [],
      ...(data.day?.slots?.length ? { day: data.day } : {}),
      galleryEntries: Array.isArray(data.galleryEntries) ? data.galleryEntries : [],
      dressPlates: Array.isArray(data.dressPlates) ? data.dressPlates : [],
    };
  } catch {
    return null;
  }
}

export type CastBundleImportResult = {
  character: CharacterRecord;
  renamed: boolean;
  entries: number;
  dressPlates: number;
  /** Said when some of its pictures can only stay in this browser, or were not written ('' none). */
  note: string;
  status: MediaRestoreStatus;
  /** Pictures that did not arrive: already missing when exported, or failed here. */
  missing: string[];
};

/**
 * A bundle's Gallery entry as it is added here. A bundle is a file from outside: an adult mark
 * it carries (a 'passed' one too) can't be shown to be this app's own, so the picture is held for
 * the Gallery's adult re-check; with no mark, adult words — or none — hold it too
 * (adult-check-needed.ts). A withheld mark stays withheld.
 */
export function castBundleGalleryEntry(
  entry: ComfyGalleryEntry,
  characterId: string,
  comfyUrl: string
): ComfyGalleryEntry {
  const { adultCheck: carried, ...rest } = entry;
  // With neither, it is held while its picture is read (picture-check.ts).
  const adultCheck = importedEntryAdultMark({
    prompt: entry.prompt,
    workflowJson: entry.workflowJson,
    tool: entry.tool,
    adultCheck: carried ?? null,
  });
  return { ...rest, characterId, comfyUrl, ...(adultCheck ? { adultCheck } : {}) };
}

/** Add a Cast from a bundle's data, after its files were restored here. Never replaces a Cast. */
export function addCastFromBundle(raw: CastBundleData): {
  character: CharacterRecord;
  renamed: boolean;
  entries: number;
  dressPlates: number;
  note: string;
} {
  const data = withoutOldComfyHost(raw);
  const existing = loadCharacters();
  const placed = placeImportedCast(
    {
      kind: 'castcut-cast',
      version: 1,
      exportedAt: data.exportedAt,
      character: data.character,
      stories: data.stories,
      ...(data.day ? { day: data.day } : {}),
    },
    {
      idTaken: id => existing.some(entry => entry.id === id),
      nameTaken: name =>
        existing.some(entry => slugCharacterName(entry.name) === slugCharacterName(name)),
      newId: newCastId,
      sessionIdFor: id => roleplayLibraryIdForCharacter(id) ?? `cast-${id}`,
    }
  );
  upsertCharacter(placed.character);
  const character = getCharacter(placed.character.id) ?? placed.character;
  for (const story of placed.stories) upsertRoleplayLibrarySession(story);
  if (data.day) {
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    saveToolSettings('day', {
      ...day,
      parkedDays: {
        ...(day.parkedDays ?? {}),
        [character.id]: { ...data.day, stills: [], at: Date.now() },
      },
    });
  }
  // Empty: view links carry no comfyUrl= and use this server's own ComfyUI.
  const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
  const gallery = loadComfyGallery();
  const have = new Set(gallery.map(entry => entry.id));
  const added = data.galleryEntries
    .filter(entry => entry?.id && !have.has(entry.id))
    .map(entry => castBundleGalleryEntry(entry, character.id, comfyUrl ?? ''));
  if (added.length) saveComfyGallery([...added, ...gallery]);
  const plates = loadDressPlates();
  const plateKeys = new Set(plates.map(plate => plate.key));
  const newPlates = data.dressPlates.filter(plate => plate?.key && !plateKeys.has(plate.key));
  if (newPlates.length) replaceDressPlates([...plates, ...newPlates]);
  return {
    character,
    renamed: placed.renamed || character.name !== data.character.name,
    entries: added.length,
    dressPlates: newPlates.length,
    note: serverNamedEntriesNote(added),
  };
}

/** Upload a Cast bundle, unpack its files here, then add the Cast. */
export async function importCastBundle(
  file: File,
  onProgress: (progress: MediaRestoreProgress) => void
): Promise<CastBundleImportResult> {
  const status = await restorePicturesBackup(file, onProgress);
  if (status.state === 'failed') throw new Error(status.message ?? 'Could not unpack the bundle.');
  const data = parseCastBundleData(status.castData);
  if (!data) throw new Error('That file is not a Castcut Cast bundle.');
  const added = addCastFromBundle(data);
  const notWritten = restoreNotWrittenMessage(status);
  const leftOut = status.leftOutAtExport?.trim() ?? '';
  const hasMissingCount =
    typeof status.missingCountAtExport === 'number' && status.missingCountAtExport > 0;
  const missingAtExport = status.missingAtExport ?? [];
  const truncatedListNote =
    !hasMissingCount && missingAtExport.length >= 200
      ? 'The bundle lists at most 200 missing names, so the total may be higher.'
      : '';
  const extraNotes = [notWritten, leftOut, truncatedListNote].filter(Boolean).join(' ');
  return {
    ...added,
    note: `${added.note}${extraNotes ? ` ${extraNotes}` : ''}`,
    status,
    missing: [
      ...(hasMissingCount ? [] : missingAtExport),
      ...status.errors.map(error => error.split(':')[0] ?? error),
    ],
  };
}
