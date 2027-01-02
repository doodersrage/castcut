/**
 * The server's list of takes that may not leave the app (adult-check.ts AdultHeldRegister): kept
 * per owner in kv under a key no storage namespace reaches, so a page can neither read nor
 * overwrite it. Holds keys only — entry ids, job ids and file fingerprints — never a prompt, a
 * file name or a picture. Written by every gallery push (upsertGalleryEntries); read by every
 * route that sends media out.
 */

import { isAuthEnabled } from '../auth/store';
import {
  ADULT_STATE_RANK,
  LINK_RECORD,
  SERVER_RECORD_PREFIXES,
  adultEntryHoldId,
  ADULT_COMPUTED_HOLD_REASONS,
  ADULT_FILM_WAITS_REASONS,
  ADULT_REGISTER_UNREADABLE,
  adultFileKey,
  adultFilmLink,
  adultHeldIndexOf,
  adultHoldAllIndex,
  adultLegacyFilmKind,
  adultLegacyFilmRegister,
  adultMediaKeys,
  adultPictureCheckRecordId,
  adultReadLinkId,
  adultRefKeys,
  adultServerClipRecordId,
  emptyAdultHeldRegister,
  heldJobs,
  isGalleryEntryHidden,
  nextAdultHeldRegisterWithAsks,
  normalizeAdultDerivedLinks,
  normalizeAdultHeldRegister,
  normalizeAdultSha256,
  onlyWaitsForPictureRead,
  withAdultDerivedEntryKeys,
  withAdultDerivedLink,
  withAdultDerivedLinks,
  type AdultDerivedLinks,
  type AdultLinkSource,
  type AdultFilmRefs,
  type AdultHeldIndex,
  type AdultHeldMark,
  type AdultHeldRecord,
  type AdultHeldRegister,
  type AdultLegacyFilmRow,
  type AdultMarked,
  type AdultMediaRef,
  type AdultReleaseAsk,
  ADULT_HELD_REGISTER_MAX,
  isStricterAdultCheck,
  adultParentLookup,
  galleryRowAsRead,
} from '@/lib/gallery/adult-check';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { deleteKv, kvKeyExists, kvScopeForUser, writeKv } from './kv';
import { addServerNotice } from './server-notices';
import { engineOfViewPath } from '@/lib/engine/engine-view-type';
import { loadUsers } from './tables';
import {
  COMFY_OWNER_ADMIN,
  comfyFileOwnersByKey,
  comfyFileSoleOwner,
  comfyJobSoleOwner,
  comfyJobFromSavedData,
  comfyJobRecords,
  readComfyInputSha,
} from './comfy-file-owners';
import { readSubmittedGraph } from './submitted-graphs';
import { graphFileNames, graphJobSources } from '@/lib/comfyui/graph-file-names';
import { adultCheckSignals } from '@/lib/adult/adult-check-needed';
import {
  decodeJson,
  getStudioDb,
  inStudioWrite,
  studioDbInTransaction,
  studioDbStamp,
} from './studio-db';
import { linksRevision, noteNotRead, rememberNeed } from './db-changes';
import { pictureVersions, type PictureVersions } from './picture-versions';
import {
  entryConfirmed,
  entryConfirmedWith,
  entryUnsettled,
  jobGraphRating,
  serverVerdictGeneration,
  withOpenContentsReadOnce,
} from '@/lib/adult/server-verdict-server';

export const ADULT_HELD_KEY = 'adult-held-register';
/** What follows what (adult-check.ts AdultDerivedLinks): keys, and the sources to ask again. */
export const ADULT_LINKS_KEY = 'adult-derived-links';
/**
 * What a queued job (a generation graph, Fix an area, a Phantom shot) is made from, by its prompt
 * id, until its outputs are known and linked (recordAdultJobSources / linkAdultJobOutputs). One
 * shared row per job under `adult-job-sources:<prompt id>`; the single shared list this key named
 * before is still read for jobs queued then.
 */
export const ADULT_JOB_SOURCES_KEY = 'adult-job-sources';
/**
 * A job output that gets the picture check itself (its graph loaded what the app can't follow:
 * an address, an unknown loader): one shared row per file, `adult-own-check:<file key>`.
 */
export const ADULT_OWN_CHECK_KEY = 'adult-own-check';

/**
 * Gallery rows whose holds are still to be recorded (sqlite/gallery.ts storeNewRowsOnly), by id.
 * One row per owner, `{ v: 1, ids }`, gone once settled.
 */
export const ADULT_HOLDS_OWED_KEY = 'adult-holds-owed';

/** Which contents are one picture. Throws AdultRegisterUnreadable when that can't be read. */
function versionsForHolds(scope: string): PictureVersions {
  try {
    return pictureVersions();
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'query-failed', error);
  }
}

/** '' / null / '_global' (sign-in off) is the shared owner. */
function ownerScope(owner: string | null | undefined): string {
  const trimmed = owner?.trim() ?? '';
  return kvScopeForUser(trimmed === '_global' ? '' : trimmed);
}

/**
 * The register (or its links) could not be read: the query threw, or the row is there and won't
 * decode. A missing row is not this — it means nothing is held. Readers then hold everything
 * (adultHoldAllIndex); writers write nothing (a write after a failed read would replace the
 * owner's whole list with what this push alone holds).
 */
export class AdultRegisterUnreadable extends Error {
  readonly scope: string;
  readonly reason: 'query-failed' | 'undecodable';
  /** A Gallery save: its new rows could not be stored either (sqlite/gallery.ts). */
  galleryRowsLost = false;
  constructor(scope: string, reason: 'query-failed' | 'undecodable', cause?: unknown) {
    const why =
      reason === 'query-failed'
        ? `the database query failed${cause instanceof Error ? ` (${cause.message})` : ''}`
        : 'its stored row could not be decoded';
    super(`${ADULT_REGISTER_UNREADABLE}: ${why}`, cause === undefined ? undefined : { cause });
    this.name = 'AdultRegisterUnreadable';
    this.scope = scope;
    this.reason = reason;
  }
}

export function isAdultRegisterUnreadable(error: unknown): error is AdultRegisterUnreadable {
  return error instanceof AdultRegisterUnreadable;
}

/** Unreadable reads since the server started (the log line and the notice say how many). */
let unreadableReads = 0;
let lastLoggedReason = '';
const noticedKeys = new Set<string>();

/**
 * Never silent: a read that failed is logged with the count and the reason (the first, every
 * 100th, and whenever the reason changes — a Gallery grid asks hundreds of times a minute), and
 * one server notice a day says it to every page (sqlite/server-notices.ts; with sign-in, every
 * user's notices show it, the admin's included). Never throws.
 */
export function reportAdultRegisterUnreadable(error: unknown, where: string): void {
  unreadableReads += 1;
  const reason =
    error instanceof Error ? error.message : `${ADULT_REGISTER_UNREADABLE}: ${String(error)}`;
  const scope = isAdultRegisterUnreadable(error) ? error.scope : 'not known';
  const said = `${scope} ${reason}`;
  if (unreadableReads === 1 || unreadableReads % 100 === 0 || said !== lastLoggedReason) {
    lastLoggedReason = said;
    console.error(
      `[adult-held] ${reason} — ${unreadableReads} failed reads so far (${where}; list: ${scope})`
    );
  }
  const key = `adult-register-unreadable:${new Date().toISOString().slice(0, 10)}`;
  if (noticedKeys.has(key)) return;
  noticedKeys.add(key);
  try {
    addServerNotice({
      key,
      title: 'The adult check record could not be read',
      body:
        'Until it can be, no picture or clip leaves the app (films, packages, review links, ' +
        'ZIPs, backups and cloud uploads are refused), and the adult check marks are not ' +
        'updated. The server log says why.',
      tone: 'danger',
    });
  } catch {
    // addServerNotice logs its own failure.
  }
}

/**
 * A list that is stored but won't decode stays so until someone repairs it, and every account's
 * films, backups and exports wait for it: said once a day to administrators (without sign-in, to
 * the one user), with whose it is. Everyone's notice names nobody (server-notices.ts tells what no
 * one owns to administrators only). Never throws.
 */
function noticeBrokenList(error: unknown): void {
  if (!isAdultRegisterUnreadable(error) || error.reason !== 'undecodable') return;
  const key = `adult-list-broken:${error.scope}:${new Date().toISOString().slice(0, 10)}`;
  if (noticedKeys.has(key)) return;
  noticedKeys.add(key);
  try {
    const owner = ownerOfScope(error.scope);
    const user = owner ? loadUsers().find(each => each.id === owner) : null;
    const whose = !owner
      ? 'The adult check record this install shares'
      : user
        ? `The adult check record of the account “${user.username}”`
        : `A deleted account's adult check record (account id ${owner})`;
    addServerNotice({
      key,
      title: 'An adult check record is damaged',
      body:
        `${whose} can't be read. Until it is repaired, films, backups and exports wait for ` +
        'everyone. Copy the whole data folder before anything is repaired.',
      tone: 'danger',
    });
  } catch (failed) {
    console.error('[adult-held] whose list is damaged could not be said:', failed);
  }
}

/** Failed reads since the server started. */
export function adultRegisterUnreadableCount(): number {
  return unreadableReads;
}

/** A stored register row, decoded strictly: one that won't decode throws. */
function decodeAdultHeldRow(scope: string, json: unknown): AdultHeldRegister {
  if (typeof json !== 'string') throw new AdultRegisterUnreadable(scope, 'undecodable');
  let raw: unknown;
  try {
    raw = decodeJson<unknown>(json);
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'undecodable', error);
  }
  const entries = (raw as { entries?: unknown } | null)?.entries;
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !entries ||
    typeof entries !== 'object' ||
    Array.isArray(entries)
  ) {
    throw new AdultRegisterUnreadable(scope, 'undecodable');
  }
  return normalizeAdultHeldRegister(raw);
}

/** One kv row's json (undefined: no row). A query that throws is AdultRegisterUnreadable. */
function readRowStrict(scope: string, key: string): { json?: unknown } | undefined {
  try {
    return getStudioDb()
      .prepare('SELECT json FROM kv WHERE scope = ? AND key = ?')
      .get(scope, key) as { json?: unknown } | undefined;
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'query-failed', error);
  }
}

/** The database's stamp (studio-db.ts). One that can't be read: AdultRegisterUnreadable. */
function stampOf(scope: string): string {
  try {
    return studioDbStamp();
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'query-failed', error);
  }
}

/**
 * One write of this list: the rows are read, changed and written in one database transaction.
 */
function oneWrite<T>(owner: string | null | undefined, write: () => T): T {
  let started = false;
  try {
    return inStudioWrite(() => {
      started = true;
      return write();
    });
  } catch (error) {
    if (started) throw error;
    throw new AdultRegisterUnreadable(ownerScope(owner), 'query-failed', error);
  }
}

/**
 * Read on every media request (a Gallery grid asks for hundreds of thumbnails): kept in memory per
 * data folder and owner, with the stored text it was read from. Once anything was written to the
 * database, the row is read again and compared. A failure is never kept, nor what a
 * transaction still open has written.
 */
const cache = new Map<string, { stamp: string; json: unknown; register: AdultHeldRegister }>();
const cacheKey = (owner: string | null | undefined) =>
  `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${ownerScope(owner)}`;

/**
 * The owner's register. No row: nothing is held (empty). A query that throws, or a row that won't
 * decode: AdultRegisterUnreadable (never cached; never read as empty).
 */
export function readAdultHeldRegister(owner: string | null | undefined): AdultHeldRegister {
  const key = cacheKey(owner);
  const scope = ownerScope(owner);
  const stamp = stampOf(scope);
  const known = cache.get(key);
  if (known?.stamp === stamp) return known.register;
  const row = readRowStrict(scope, ADULT_HELD_KEY);
  const register =
    known && known.json === row?.json
      ? known.register
      : row === undefined
        ? emptyAdultHeldRegister()
        : decodeAdultHeldRow(scope, row.json);
  if (!studioDbInTransaction()) cache.set(key, { stamp, json: row?.json, register });
  return register;
}

/** Test hook: forget the registers read (and the failed-read count). */
export function resetAdultHeldRegisterCache(): void {
  cache.clear();
  legacyCache.clear();
  namedFilesCache.clear();
  unconfirmedCache.clear();
  unconfirmedRoots.clear();
  computedCache.clear();
  nothingOwed.clear();
  linksCache.clear();
  rowLinksCache.clear();
  graphFileKeys.clear();
  tiedCache.clear();
  jobFilesCache.clear();
  indexes.clear();
  legacyJobSources.clear();
  allOwners = null;
  galleryRowsSeen = null;
  unreadableReads = 0;
  lastLoggedReason = '';
  noticedKeys.clear();
}

/* ---- films the server can't check from their clips (adult-check.ts adultLegacyFilmHeld) ---- */

/** Bumped whenever the Gallery rows change (sqlite/gallery.ts): the films are worked out again. */
let galleryGeneration = 0;
let galleryRowsSeen: { stamp: string; rows: string } | null = null;

/**
 * galleryGeneration, compared with the stored rows. A
 * written row always gets the highest rowid (they are only ever replaced or deleted), so how many
 * there are and the last one written say whether any changed. Throws when they can't be read.
 */
function galleryRowsGeneration(): number {
  const stamp = studioDbStamp();
  if (galleryRowsSeen?.stamp === stamp) return galleryGeneration;
  const last = getStudioDb()
    .prepare(
      `SELECT (SELECT COUNT(*) FROM gallery_entries) AS count, rowid AS id, updated_at, json
       FROM gallery_entries ORDER BY rowid DESC LIMIT 1`
    )
    .get() as { count: number; id: number; updated_at: number; json: string } | undefined;
  const rows = last ? [last.count, last.id, last.updated_at, last.json].join(' ') : '';
  const changed = galleryRowsSeen?.rows !== rows;
  if (changed) galleryGeneration += 1;
  // Rows a transaction still open has written may be undone: looked at again after it.
  if (!studioDbInTransaction()) galleryRowsSeen = { stamp, rows };
  else if (changed) galleryRowsSeen = null;
  return galleryGeneration;
}
type LegacyFilms = {
  generation: number;
  /** By the Gallery rows alone. */
  register: AdultHeldRegister;
  /** Of those, the films the server may check itself (filmOwnCheck). */
  own: AdultLegacyFilmRow[];
  /** `register` with what that check says now, and what it said. */
  now?: { said: string; register: AdultHeldRegister };
};
const legacyCache = new Map<string, LegacyFilms>();

/**
 * The server's own check of a film whose clips left the Gallery (adult/film-own-check-server.ts
 * registers it when it loads; until then such a film stays held): null: it passed, with every file
 * in it; else why the film stays. Asked each time, as an answer about a file is no Gallery change.
 */
let filmOwnCheck: ((owner: string, film: AdultLegacyFilmRow) => string | null) | null = null;
export function onFilmOwnCheck(says: typeof filmOwnCheck): void {
  filmOwnCheck = says;
}

/** The held films of `known`, by what the server's own check of them says now. */
function withFilmOwnChecks(owner: string, known: LegacyFilms): AdultHeldRegister {
  if (known.own.length === 0 || !filmOwnCheck) return known.register;
  const said = known.own.map(film => filmOwnCheck!(owner, film));
  const all = JSON.stringify(said);
  if (known.now?.said === all) return known.now.register;
  const entries = { ...known.register.entries };
  known.own.forEach((film, at) => {
    const why = said[at];
    if (why === null) delete entries[film.id!];
    else entries[film.id!] = { ...entries[film.id!]!, r: why };
  });
  known.now = { said: all, register: { v: 1, entries } };
  return known.now.register;
}

/** The Gallery rows changed (a push, a removal): what is held as "could not check" is redone. */
export function noteGalleryRowsChanged(): void {
  galleryGeneration += 1;
  allOwners = null;
}

/**
 * Call it just before a write that asks about many files: what is worked out from the rows then
 * holds for the whole write, until a row changes. Inside a write that is the first to ask, nothing
 * could be kept, and every file asked about read all the rows again.
 * A mark changed in place (gallery.ts storeNewRowsOnly) is not seen until that write ends: ask
 * nothing about the rows after one.
 */
export function readGalleryRowsStateAhead(): void {
  try {
    galleryRowsGeneration();
  } catch {
    // The write finds out for itself, and says so.
  }
}

/** The Gallery's owner column: '' for the shared one. */
function galleryOwner(owner: string | null | undefined): string {
  const trimmed = owner?.trim() ?? '';
  return trimmed === '_global' ? '' : trimmed;
}

type RowsForHolds = {
  rows: readonly AdultLegacyFilmRow[];
  unread: readonly { id: string; promptId?: string }[];
};
/** The rows one ask reads more than once, by account. Gone when it ends, or anything is written. */
let decodedRows: { stamp: string; of: Map<string, RowsForHolds> } | null = null;

/** This owner's rows, and which of them can't be read. */
function galleryRowsForHolds(owner: string): RowsForHolds {
  if (studioDbInTransaction()) return readRowsForHolds(owner);
  const stamp = studioDbStamp();
  if (decodedRows?.stamp !== stamp) {
    const now = { stamp, of: new Map<string, RowsForHolds>() };
    decodedRows = now;
    setImmediate(() => {
      if (decodedRows === now) decodedRows = null;
    });
  }
  const { of } = decodedRows!;
  const found = of.get(owner) ?? readRowsForHolds(owner);
  // (An ask is about one account and the shared rows. All accounts: one after another.)
  if (of.size > 1 && !of.has(owner)) of.clear();
  of.set(owner, found);
  return found;
}
function decodedRow(json: unknown): AdultLegacyFilmRow | null {
  try {
    return typeof json === 'string' ? galleryRowAsRead(decodeJson<AdultLegacyFilmRow>(json)) : null;
  } catch {
    return null;
  }
}
function readRowsForHolds(owner: string): RowsForHolds {
  const stored = getStudioDb()
    .prepare('SELECT id, prompt_id, json FROM gallery_entries WHERE owner = ?')
    .all(owner) as Array<{ id: string; prompt_id?: string | null; json?: string }>;
  const rows: AdultLegacyFilmRow[] = [];
  const unread: { id: string; promptId?: string }[] = [];
  for (const row of stored) {
    // (What it is can't be told: said as unread.)
    const entry = decodedRow(row.json);
    if (entry?.id) rows.push(entry);
    else unread.push({ id: row.id, ...(row.prompt_id ? { promptId: row.prompt_id } : {}) });
  }
  return { rows, unread };
}

/** The rows a film's rule can judge: one that can't be read is refused at its own exits. */
function galleryRows(owner: string): readonly AdultLegacyFilmRow[] {
  return galleryRowsForHolds(owner).rows;
}

/** A Gallery row that names a file: which row, and what it says of itself. */
type NamingRow = {
  owner: string;
  id: string;
  job: string;
  /** Among the row's own pictures, not only in its extra keys. */
  listed: boolean;
  /** Its adult mark is more than a wait for the picture read. */
  marked: boolean;
  /** Its recipe has shots. */
  film: boolean;
};
const namedFilesCache = new Map<
  string,
  { generation: number; files: ReadonlyMap<string, readonly NamingRow[]> }
>();

/**
 * The rows of this owner's Gallery that name this file. Worked out again after any Gallery change.
 * A row that can't be read names nothing. Throws when the rows can't be read.
 */
function rowsNamingFile(owner: string, fileKey: string): readonly NamingRow[] {
  const cacheId = namingCacheId(owner);
  let known = namedFilesCache.get(cacheId);
  const generation = galleryRowsGeneration();
  if (!known || known.generation !== generation) {
    const files = new Map<string, NamingRow[]>();
    for (const row of galleryRows(owner)) addNaming(files, owner, row);
    known = { generation, files };
    // Only what is committed.
    if (!studioDbInTransaction() || galleryRowsSeen) namedFilesCache.set(cacheId, known);
  }
  return known.files.get(fileKey) ?? [];
}

const namingCacheId = (owner: string) => `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${owner}`;
function addNaming(files: Map<string, NamingRow[]>, owner: string, row: AdultLegacyFilmRow): void {
  const own = new Set((row.images ?? []).map(image => adultFileKey(image)));
  const names = {
    owner,
    id: row.id!,
    job: row.promptId?.trim() ?? '',
    marked: Boolean(row.adultCheck?.state) && !onlyWaitsForPictureRead(row.adultCheck),
    film: Boolean((row as Parameters<typeof adultFilmLink>[0]).cutRecipe?.shots?.length),
  };
  for (const key of adultMediaKeys(row)) {
    const naming = { ...names, listed: own.has(key) };
    const others = files.get(key);
    if (others) others.push(naming);
    else files.set(key, [naming]);
  }
}

/**
 * What rowsNamingFile works out from all rows of an owner's Gallery, ahead of its first use and a
 * row at a time: `turn` lets other requests be answered in between. Nothing is kept of it when the
 * Gallery changes meanwhile: it is then worked out at once, as ever.
 */
export async function readRowsNamingFilesAhead(
  owner: string,
  turn: () => Promise<void>
): Promise<void> {
  const cacheId = namingCacheId(owner);
  const generation = galleryRowsGeneration();
  if (namedFilesCache.get(cacheId)?.generation === generation) return;
  const files = new Map<string, NamingRow[]>();
  const ids = getStudioDb()
    .prepare('SELECT id FROM gallery_entries WHERE owner = ? ORDER BY rowid')
    .all(owner) as { id: string }[];
  for (const { id } of ids) {
    await turn();
    const stored = getStudioDb()
      .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
      .get(owner, id) as { json?: string } | undefined;
    const row = decodedRow(stored?.json);
    if (row?.id) addNaming(files, owner, row);
  }
  if (studioDbInTransaction() || galleryRowsGeneration() !== generation) return;
  namedFilesCache.set(cacheId, { generation, files });
}

/** The rows of these owners, and the shared ones, that list this file as a picture of their own. */
function rowsListingFile(
  owners: readonly (string | null | undefined)[],
  fileKey: string
): NamingRow[] {
  return [...new Set([...owners, ''].map(galleryOwner))].flatMap(owner =>
    rowsNamingFile(owner, fileKey).filter(row => row.listed)
  );
}

/**
 * Does a Gallery row of one of these owners (or a shared one) speak for this file, whose owner was
 * taken from saved data? Only one the server itself confirmed (its release step read and passed
 * every picture of it): no mark, or a page's "passed", says nothing. And only one that lists it as
 * a picture of its own, and whose job was in the saved data then: a row from later says nothing of
 * an older file. A held row (a stub with no file names) speaks for nothing. Throws when the rows
 * can't be read.
 * `sha256`: it speaks for these bytes only when they are the ones the server confirmed. Unset: by
 * its name alone, for a file whose bytes aren't there to be compared.
 */
export function galleryRowSpeaksForFile(
  owners: readonly (string | null | undefined)[],
  fileKey: string,
  sha256?: string
): boolean {
  return rowsListingFile(owners, fileKey).some(
    row =>
      (sha256 === undefined
        ? entryConfirmed(row.owner, row.id, [fileKey])
        : entryConfirmedWith(row.owner, row.id, sha256, [fileKey])) &&
      comfyJobFromSavedData(row.job, row.owner)
  );
}

/** The words, graph and tool of a row say it is adult. */
const rowReadsAdult = (row: AdultLegacyFilmRow & AdultRowWords): boolean =>
  adultCheckSignals({
    prompt: row.prompt,
    graph: row.workflowJson,
    tool: row.tool,
    adultTarget: row.adultTarget,
  }).length > 0;
type AdultRowWords = { workflowJson?: string; tool?: string; adultTarget?: boolean };

/**
 * What the Gallery's rows (any account's) say of this file that asks for the full check: one that
 * names it reads as adult, or carries an adult mark in any state, passed too, that is more than a
 * wait for the picture read. `jobs`: the jobs those rows name, for what the server knows of them.
 * The page's word can only add the full check here. Throws when the rows can't be read.
 */
export function galleryRowsOnFullCheck(fileKey: string): {
  needed: boolean;
  jobs: readonly string[];
} {
  return rememberNeed(`rows ${fileKey}`, () => readRowsOnFullCheck(fileKey));
}
function readRowsOnFullCheck(fileKey: string): { needed: boolean; jobs: string[] } {
  const db = getStudioDb();
  const owners = db.prepare('SELECT DISTINCT owner FROM gallery_entries').all() as {
    owner: string;
  }[];
  const rows = owners.flatMap(({ owner }) => rowsNamingFile(owner, fileKey));
  const read = db.prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?');
  const needed = rows.some(row => {
    if (row.marked) return true;
    const stored = read.get(row.owner, row.id) as { json: string } | undefined;
    return stored ? rowReadsAdult(decodeJson(stored.json)) : false;
  });
  return { needed, jobs: [...new Set(rows.map(row => row.job).filter(Boolean))] };
}

/** The Gallery rows, any account's, that list this file as a picture of their own. May throw. */
export function galleryRowsListing(fileKey: string): readonly { owner: string; id: string }[] {
  return rememberNeed(`listing ${fileKey}`, () => readRowsListing(fileKey));
}
function readRowsListing(fileKey: string): { owner: string; id: string }[] {
  const owners = getStudioDb().prepare('SELECT DISTINCT owner FROM gallery_entries').all() as {
    owner: string;
  }[];
  return owners.flatMap(({ owner }) =>
    rowsNamingFile(owner, fileKey)
      .filter(row => row.listed)
      .map(({ id }) => ({ owner, id }))
  );
}

/**
 * These rows are about to be saved (inside that save's transaction, before any is written): a file
 * from saved data that no row listed until now gets its own check from here on, whatever the row
 * says; the full one when the row reads as adult or carries an adult mark. So does one that a row
 * the server confirmed starts to list: it was confirmed without it. Throws when it can't be
 * written: the rows are then not saved.
 */
export function markFilesListedLate(
  rows: readonly (AdultLegacyFilmRow & AdultRowWords)[],
  owner: string
): void {
  const rowOwner = galleryOwner(owner);
  for (const row of rows) {
    for (const image of row.images ?? []) {
      const key = adultFileKey(image);
      if (!key) continue;
      const before = comfyFileOwnersByKey(key).filter(each => each.origin === 'before');
      if (before.length === 0) continue;
      const owners = before.map(each => each.owner);
      const listing = rowsListingFile(owners, key);
      const already = listing.some(each => each.id === row.id && each.owner === rowOwner);
      if (already || (listing.length > 0 && !entryConfirmed(rowOwner, row.id!, fileKeysOf(row))))
        continue;
      markAdultFileOwnCheck(key);
      const marked = row.adultCheck?.state && !onlyWaitsForPictureRead(row.adultCheck);
      if (marked || rowReadsAdult(row)) markAdultFileFullCheck(image);
    }
  }
}

/** The ComfyUI jobs this server sent (submitted_graphs): a run's clips are this app's own. */
function submittedJobIds(): Set<string> {
  const rows = getStudioDb().prepare('SELECT prompt_id FROM submitted_graphs').all() as Array<{
    prompt_id?: string;
  }>;
  return new Set(rows.map(row => row.prompt_id ?? '').filter(Boolean));
}

/** Test hook: make the next read fail (the fail-closed path). */
let failNextLegacyRead = false;
export function failNextAdultLegacyReadForTests(): void {
  failNextLegacyRead = true;
}

/**
 * This owner's films held as "could not check" (no usable clip list, or a stitch with a clip no
 * check ever marked, and no passed check of their own), from the server's own rows — the clips
 * looked for among this owner's rows, the shared ones, and the jobs this server ran. Never
 * stored; no data changed. Rows that can't be read throw AdultRegisterUnreadable — never cached,
 * never read as "nothing held": every exit refuses, saying the adult check record could not be
 * read (adultHeldIndexFor → adultHoldAllIndex), as for an unreadable register.
 */
export function adultLegacyFilmRegisterFor(owner: string | null | undefined): AdultHeldRegister {
  const trimmed = owner?.trim() ?? '';
  const rowOwner = trimmed === '_global' ? '' : trimmed;
  const key = `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${rowOwner}`;
  let films: LegacyFilms;
  let register: AdultHeldRegister;
  try {
    const generation = galleryRowsGeneration();
    const known = legacyCache.get(key);
    if (known && known.generation === generation) {
      const before = known.now?.register ?? known.register;
      const now = withFilmOwnChecks(rowOwner, known);
      if (now !== before) noticeComputedHolds(rowOwner, now);
      return now;
    }
    if (failNextLegacyRead) {
      failNextLegacyRead = false;
      throw new Error('test: the read failed');
    }
    const own = galleryRows(rowOwner);
    const kept = own.filter(entry => adultLegacyFilmKind(entry) !== null);
    if (kept.length === 0) {
      register = emptyAdultHeldRegister();
    } else {
      const present = rowOwner ? [...own, ...galleryRows('')] : own;
      const jobs = submittedJobIds();
      register = adultLegacyFilmRegister(kept, present, Date.now(), id => jobs.has(id));
    }
    // (Films cut from shots only.)
    const byItself = kept.filter(
      film =>
        register.entries[film.id!]?.r === ADULT_COMPUTED_HOLD_REASONS.clipsGone &&
        adultLegacyFilmKind(film) === 'assembled'
    );
    films = { generation, register, own: byItself };
    register = withFilmOwnChecks(rowOwner, films);
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(rowOwner), 'query-failed', error);
  }
  if (!studioDbInTransaction()) legacyCache.set(key, films);
  noticeComputedHolds(rowOwner, register);
  return register;
}

/* ---- old page passes the server never confirmed (P3 3.5: convert on use, no bulk change) ---- */

/** The id prefix of a computed "waiting for the server's adult check" record. */
export const ADULT_UNCONFIRMED_RECORD = 'unconfirmed:';

/** Said at an exit of an old page pass (and what was made from it) until the server confirms it. */
export const ADULT_UNCONFIRMED_REASON = "waiting for the server's adult check";

const unconfirmedCache = new Map<
  string,
  { generation: number; verdicts: number; register: AdultHeldRegister }
>();
/** Each computed record: whose Gallery it is, and the passes it waits on (their entry ids). */
const unconfirmedRoots = new Map<string, { owner: string; roots: string[] }>();

/** The old page passes (and what was made from them) a computed record waits on, or null. */
export function adultUnconfirmedRootsOf(
  recordId: string
): { owner: string; roots: string[] } | null {
  return unconfirmedRoots.get(recordId) ?? null;
}

/**
 * This owner's Gallery rows with a `passed` mark of their own that the server never confirmed
 * (no `gate:e:` marker: server-verdict-server.ts), those whose picture waits for good by its
 * stored answer (entryUnsettled), and what was made from them (parent chain and shots), as pending
 * records — computed from the server's own rows, cached per Gallery change and
 * verdict write, never stored. Rows that can't be read throw AdultRegisterUnreadable.
 */
export function adultUnconfirmedPassRegisterFor(
  owner: string | null | undefined
): AdultHeldRegister {
  return withOpenContentsReadOnce(() => unconfirmedPassRegisterFor(owner));
}

/** The files a row lists as its pictures. */
const fileKeysOf = (row: AdultLegacyFilmRow): string[] =>
  (row.images ?? []).flatMap(image => adultFileKey(image) ?? []);

function unconfirmedPassRegisterFor(owner: string | null | undefined): AdultHeldRegister {
  const trimmed = owner?.trim() ?? '';
  const rowOwner = trimmed === '_global' ? '' : trimmed;
  const key = `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${rowOwner}`;
  let generation: number;
  let verdicts: number;
  let register: AdultHeldRegister = emptyAdultHeldRegister();
  try {
    generation = galleryRowsGeneration();
    verdicts = serverVerdictGeneration();
    const known = unconfirmedCache.get(key);
    if (known && known.generation === generation && known.verdicts === verdicts) {
      return known.register;
    }
    const rows = galleryRows(rowOwner);
    const roots = new Set(
      rows
        .filter(
          row =>
            // The server's own marker: its release step confirmed the entry, on bytes it read.
            (row.adultCheck?.state === 'passed' &&
              !row.adultCheck.inherited &&
              !entryConfirmed(rowOwner, row.id!, fileKeysOf(row))) ||
            // Whatever its mark: the server's answer on its picture is that it waits.
            entryUnsettled(rowOwner, row.id!, fileKeysOf(row))
        )
        .map(row => row.id!)
    );
    if (roots.size > 0) {
      const parentOf = adultParentLookup(rows);
      const rootsOf = (row: AdultLegacyFilmRow): string[] => {
        const found = new Set<string>();
        const seen = new Set<string>();
        const next: (string | null | undefined)[] = [row.id];
        while (next.length > 0) {
          const id = next.pop()?.trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          if (roots.has(id)) found.add(id);
          const node = parentOf(id);
          if (!node) continue;
          next.push(...(node.cutRecipe?.shots ?? []).map(shot => shot?.entryId).reverse());
          next.push(node.parentGalleryEntryId);
        }
        return [...found];
      };
      const entries: AdultHeldRegister['entries'] = {};
      for (const row of rows) {
        const waitsOn = rootsOf(row);
        if (waitsOn.length === 0) continue;
        const id = `${ADULT_UNCONFIRMED_RECORD}${rowOwner}\u0000${row.id}`;
        const h = roots.has(row.id!) ? normalizeAdultSha256(row.adultCheck?.sha256) : null;
        entries[id] = {
          ...(row.promptId ? { p: row.promptId } : {}),
          ...(h ? { h } : {}),
          k: [`e:${row.id}`, ...adultMediaKeys(row as Parameters<typeof adultMediaKeys>[0])],
          s: 'pending',
          t: 0,
          r: ADULT_UNCONFIRMED_REASON,
        };
        unconfirmedRoots.set(id, { owner: rowOwner, roots: waitsOn });
      }
      register = { v: 1, entries };
    }
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(rowOwner), 'query-failed', error);
  }
  if (!studioDbInTransaction()) unconfirmedCache.set(key, { generation, verdicts, register });
  return register;
}

/**
 * What the server works out from its own rows for this owner (never stored): films it can't
 * check from their clips, and old page passes it never confirmed. One object per change.
 */
const computedCache = new Map<
  string,
  {
    legacy: AdultHeldRegister;
    unconfirmed: AdultHeldRegister;
    named: string;
    register: AdultHeldRegister;
  }
>();
function adultComputedRegisterFor(owner: string | null | undefined): AdultHeldRegister {
  const legacy = adultLegacyFilmRegisterFor(owner);
  const unconfirmed = adultUnconfirmedPassRegisterFor(owner);
  const trimmed = owner?.trim() ?? '';
  const key = `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${trimmed}`;
  // Rows saved earlier under an id the server keeps for its own records: held by their own mark.
  // Asked of the database each time (by its key, so only such rows are read).
  const rowOwner = trimmed === '_global' ? '' : trimmed;
  let rows: { id: string; json: string }[];
  try {
    rows = getStudioDb()
      .prepare(
        `SELECT id, json FROM gallery_entries WHERE ${SERVER_RECORD_PREFIXES.map(
          () => '(owner = ? AND id >= ? AND id < ?)'
        ).join(' OR ')} ORDER BY id`
      )
      // ';' follows ':': every id with the prefix, and nothing else.
      .all(
        ...SERVER_RECORD_PREFIXES.flatMap(prefix => [rowOwner, prefix, `${prefix.slice(0, -1)};`])
      ) as { id: string; json: string }[];
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(rowOwner), 'query-failed', error);
  }
  const named = rows.map(row => row.json).join('\n');
  const known = computedCache.get(key);
  if (
    known &&
    known.legacy === legacy &&
    known.unconfirmed === unconfirmed &&
    known.named === named
  ) {
    return known.register;
  }
  // An entry the legacy film hold already names keeps that hold and its reason: the
  // unconfirmed-pass hold is for the rest.
  const legacyKeys = new Set(Object.values(legacy.entries).flatMap(record => record.k));
  const extra = Object.entries(unconfirmed.entries).filter(
    ([, record]) => !legacyKeys.has(record.k[0] ?? '')
  );
  for (const row of rows) {
    let entry: AdultLegacyFilmRow;
    try {
      entry = decodeJson<AdultLegacyFilmRow>(row.json);
    } catch {
      // It can't be read, so it names only itself, and that is held.
      entry = { id: row.id, adultCheck: { state: 'withheld', at: 0 } };
    }
    const state = entry?.adultCheck?.state;
    if (!entry?.id || !state || state === 'passed') continue;
    // Checked by the server since, on bytes it read: the page's next save brings its mark.
    if (state === 'pending' && entryConfirmed(rowOwner, entry.id, fileKeysOf(entry))) continue;
    extra.push([
      `${adultEntryHoldId(entry.id)}\u0000saved`,
      {
        ...(entry.promptId ? { p: entry.promptId } : {}),
        k: [`e:${entry.id}`, ...adultMediaKeys(entry as Parameters<typeof adultMediaKeys>[0])],
        s: state === 'pending' ? 'pending' : 'withheld',
        t: 0,
      },
    ]);
  }
  const register =
    extra.length === 0
      ? legacy
      : { v: 1 as const, entries: { ...Object.fromEntries(extra), ...legacy.entries } };
  computedCache.set(key, { legacy, unconfirmed, named, register });
  return register;
}

/**
 * Where an admin sees these holds: one server notice per set (ids and counts only — no names,
 * prompts or files), in the feed every open page reads (ServerNoticeWatcher).
 */
function noticeComputedHolds(owner: string, register: AdultHeldRegister): void {
  // One that is being checked isn't said to stay.
  const held = Object.entries(register.entries).filter(
    ([, record]) => !ADULT_FILM_WAITS_REASONS.has(record.r)
  );
  if (held.length === 0) return;
  const byReason = new Map<string, string[]>();
  for (const [id, record] of held) {
    const list = byReason.get(record.r ?? '') ?? [];
    list.push(id);
    byReason.set(record.r ?? '', list);
  }
  const ids = held.map(([id]) => id).sort();
  addServerNotice({
    key: `adult-computed-holds:${owner}:${adultHoldSetKey(ids)}`,
    owner,
    title: `${held.length} film${held.length === 1 ? '' : 's'} can't be sent out: could not check`,
    body: [...byReason]
      .map(([why, list]) => `${list.length} — ${why} (ids: ${list.sort().join(', ')})`)
      .join('\n'),
    href: '/gallery',
    tone: 'danger',
  });
}

/** A short stable key for a set of ids (one notice per set). */
function adultHoldSetKey(ids: readonly string[]): string {
  let a = 0x811c9dc5;
  const text = ids.join(',');
  for (let index = 0; index < text.length; index += 1) {
    a = Math.imul(a ^ text.charCodeAt(index), 0x01000193);
  }
  return `${ids.length}-${(a >>> 0).toString(16)}`;
}

/** Every owner's register, with whose it is: the file readers refuse a withheld file to anyone. */
let allOwners: {
  dir: string;
  generation: number;
  verdicts: number;
  stamp: string;
  /** The stored lists it was worked out from. */
  rows: StoredList[];
  links: StoredList[];
  /** The files worked out for each list (adultJobFilesFor). */
  jobFiles: AdultHeldRegister[];
  /** Each Gallery owner's films held by their clips (adultLegacyFilmRegisterFor). */
  films: Map<string, AdultHeldRegister>;
  versions: PictureVersions;
  index: AdultHeldIndex;
} | null = null;
type StoredList = { scope: string; json?: unknown };
const sameRows = (a: readonly StoredList[], b: readonly StoredList[]) =>
  a.length === b.length &&
  a.every((row, at) => row.scope === b[at]!.scope && row.json === b[at]!.json);

/** Are the files worked out for these lists the same? One that can't be read: no. */
function sameJobFiles(known: { rows: StoredList[]; jobFiles: AdultHeldRegister[] }): boolean {
  try {
    return known.rows.every(
      (row, at) => adultJobFilesFor(ownerOfScope(row.scope)) === known.jobFiles[at]
    );
  } catch {
    return false;
  }
}

/** Are the films held by their clips the same? What can't be read: no. */
function sameFilms(known: { films: Map<string, AdultHeldRegister> }): boolean {
  try {
    return [...known.films].every(
      ([owner, register]) => adultLegacyFilmRegisterFor(owner) === register
    );
  } catch {
    return false;
  }
}

export function adultHeldIndexAllOwners(): AdultHeldIndex {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  const unsettled = settleEveryHoldsOwed();
  const stamp = stampOf('*');
  let generation: number;
  let verdicts: number;
  let rows: StoredList[];
  let links: StoredList[];
  const versions = versionsForHolds('*');
  try {
    generation = galleryRowsGeneration();
    verdicts = serverVerdictGeneration();
    const known =
      allOwners?.dir === dir &&
      allOwners.generation === generation &&
      allOwners.verdicts === verdicts &&
      allOwners.versions === versions &&
      sameFilms(allOwners)
        ? allOwners
        : null;
    if (known?.stamp === stamp && unsettled.length === 0) return known.index;
    rows = getStudioDb()
      .prepare('SELECT scope, json FROM kv WHERE key = ? ORDER BY scope')
      .all(ADULT_HELD_KEY) as Array<{ scope: string; json?: unknown }>;
    // What follows from the links is in the index too (adultTiedRegisterFor).
    links = getStudioDb()
      .prepare('SELECT scope, json FROM kv WHERE key = ? ORDER BY scope')
      .all(ADULT_LINKS_KEY) as Array<{ scope: string; json?: unknown }>;
    if (
      known &&
      unsettled.length === 0 &&
      sameRows(known.rows, rows) &&
      sameRows(known.links, links) &&
      sameJobFiles(known)
    ) {
      if (!studioDbInTransaction()) known.stamp = stamp;
      return known.index;
    }
  } catch (error) {
    throw new AdultRegisterUnreadable('*', 'query-failed', error);
  }
  const owned: Array<{ owner: string; register: AdultHeldRegister }> = [];
  const unreadable: string[] = [...unsettled];
  const jobFiles: AdultHeldRegister[] = [];
  for (const row of rows) {
    try {
      owned.push({ owner: row.scope, register: decodeAdultHeldRow(row.scope, row.json) });
      const wrote = adultJobFilesFor(ownerOfScope(row.scope));
      jobFiles.push(wrote);
      owned.push({ owner: row.scope, register: wrote });
    } catch (error) {
      // That owner's list can't be read: everything is held for them ('pending': theirs to use
      // in the app, nobody else's).
      unreadable.push(row.scope);
      reportAdultRegisterUnreadable(error, "every owner's register");
      noticeBrokenList(error);
    }
  }
  // Each owner's films the server can't check from their clips, with whose they are. An owner
  // whose rows can't be read: everything is held for them, as for an unreadable register.
  let galleryOwners: Array<{ owner: string }>;
  try {
    galleryOwners = getStudioDb()
      .prepare('SELECT DISTINCT owner FROM gallery_entries')
      .all() as Array<{ owner: string }>;
  } catch (error) {
    throw new AdultRegisterUnreadable('*', 'query-failed', error);
  }
  const films = new Map<string, AdultHeldRegister>();
  for (const { owner } of galleryOwners) {
    try {
      const register = adultComputedRegisterFor(owner);
      films.set(owner, adultLegacyFilmRegisterFor(owner));
      if (Object.keys(register.entries).length) {
        owned.push({ owner: ownerScope(owner), register });
      }
    } catch (error) {
      unreadable.push(ownerScope(owner));
      reportAdultRegisterUnreadable(error, "every owner's films");
    }
  }
  // What follows from each owner's own links and rows (adultTiedRegisterFor).
  const tiedOwners = new Set([
    ...galleryOwners.map(({ owner }) => ownerScope(owner)),
    ...rows.map(row => row.scope),
  ]);
  for (const scope of tiedOwners) {
    if (unreadable.includes(scope)) continue;
    try {
      const register = adultTiedRegisterFor(ownerOfScope(scope));
      if (Object.keys(register.entries).length) owned.push({ owner: scope, register });
    } catch (error) {
      unreadable.push(scope);
      reportAdultRegisterUnreadable(error, "every owner's links");
      noticeBrokenList(error);
    }
  }
  const base = adultHeldIndexOf(owned, versions.of);
  if (unreadable.length > 0) return adultHoldAllIndex([...new Set(unreadable)], base);
  if (!studioDbInTransaction()) {
    allOwners = {
      ...{ dir, generation, verdicts, stamp, rows, links, jobFiles, films, versions },
      index: base,
    };
  }
  return base;
}

/**
 * May this mark be one that says something of a file or a job by its name alone, where it was found
 * by that name? A mark of another user's list, and not one file's own check: what the server found
 * out about a picture is asked by its content.
 */
export function markMayBeByNameOnly(mark: AdultHeldMark, mine: string): boolean {
  return (
    mark.owner !== undefined &&
    mark.owner !== mine &&
    mark.owner !== 'global' &&
    mark.owner !== ownerScope(COMFY_OWNER_ADMIN) &&
    !/^(?:untraced|clip):/.test(mark.id)
  );
}

/** What the other lists say of one reference (adultHeldElsewhere). */
export type AdultHeldElsewhere = {
  /** It names the take itself. */
  entry: boolean;
  /** The files it names by key only: their bytes say whether they are meant. */
  files: Set<string>;
  /**
   * Of those, the files on record for this account only, that every such record knows by name only:
   * each goes once its own full check has passed.
   */
  ownFiles: Set<string>;
  /** Per such file, the content hashes each record on it has for it (none: it knows the name). */
  hashes: Map<string, (readonly string[])[]>;
  /** Per file something was made from, the content hashes this account's links have for it. */
  madeFrom: Map<string, Set<string>>;
  /**
   * `entry` comes only from records `files` has too, reached through what this account's own links
   * say a take was made from: reading those files settles them.
   */
  byName: boolean;
  /** Addresses the links passed on the way name, to read those files at. */
  addresses: string[];
  /** Whose list each is on (a user id, '' the shared one), and its record. */
  records: { owner: string; id: string; state: AdultHeldMark['state'] }[];
};

/**
 * The other lists' word on a reference, for this account: by the reference's own keys, then by
 * what this account's links (and the shared ones) say it was made from. Null: nothing.
 * Throws AdultRegisterUnreadable when any list can't be read.
 */
export function adultHeldElsewhere(
  userId: string | null | undefined
): (ref: AdultMediaRef) => AdultHeldElsewhere | null {
  const everyone = adultHeldIndexAllOwners();
  if (everyone.unreadable) throw new AdultRegisterUnreadable('*', 'undecodable');
  const marksOf = everyone.marksOf;
  if (everyone.size === 0 || !marksOf) return () => null;
  const versions = versionsForHolds('*');
  const mine = ownerScope(userId);
  const sources = new Map<string, AdultDerivedLinks['links'][string][]>();
  const lists = linkListsFor(userId);
  for (const links of lists.values()) {
    for (const link of Object.values(links)) {
      for (const key of link.k) sources.set(key, [...(sources.get(key) ?? []), link]);
    }
  }
  // What a link of the operator's earlier list leads to is asked of this account's list and the
  // shared one too.
  const old = new Set(Object.values(lists.get(ownerScope(COMFY_OWNER_ADMIN)) ?? {}));
  const account = mine.startsWith('user:') && isAuthEnabled() ? mine.slice(5) : null;
  /** Is this file or job on record for this account only? Can't be told: no. */
  const onlyTheirs = (key: string): boolean => {
    try {
      const owner = key.startsWith('f:')
        ? comfyFileSoleOwner(key)
        : comfyJobSoleOwner(key.slice(2));
      return account !== null && owner === account;
    } catch {
      return false;
    }
  };
  return ref => {
    const found: AdultHeldElsewhere = {
      entry: false,
      files: new Set(),
      ownFiles: new Set(),
      hashes: new Map(),
      madeFrom: new Map(),
      byName: false,
      addresses: [],
      records: [],
    };
    const ofFiles = new Set<string>();
    const ofTakes = new Set<string>();
    let exact = false;
    const seen = new Set<string>();
    const throughOld = new Set<string>();
    let keys = adultRefKeys(ref);
    // Each key is asked once, so a loop ends.
    while (keys.length > 0) {
      const next: string[] = [];
      for (const key of keys) {
        if (seen.has(key)) continue;
        seen.add(key);
        let byNameOnly: boolean | null = null;
        for (const mark of marksOf(key)) {
          if (mark.owner === undefined) continue;
          if ((mark.owner === mine || mark.owner === 'global') && !throughOld.has(key)) continue;
          if (mark.state === 'passed') continue;
          const owner = mark.owner === 'global' ? '' : mark.owner.replace(/^user:/, '');
          // A job the app queued for this account alone isn't another account's to name. (Its files
          // are asked by their own names: ComfyUI gives a file's name out again.)
          if (key.startsWith('p:') && markMayBeByNameOnly(mark, mine) && onlyTheirs(key)) continue;
          if (key.startsWith('f:')) {
            byNameOnly = byNameOnly !== false && markMayBeByNameOnly(mark, mine) && onlyTheirs(key);
            found.files.add(key);
            found.hashes.set(key, [
              ...(found.hashes.get(key) ?? []),
              everyone.hashesOf?.(mark, key) ?? [],
            ]);
            ofFiles.add(`${owner} ${mark.id}`);
          } else {
            found.entry = true;
            if (key.startsWith('h:') || !sources.has(key)) exact = true;
            else ofTakes.add(`${owner} ${mark.id}`);
          }
          found.records.push({ owner, id: mark.id, state: mark.state });
        }
        if (byNameOnly) found.ownFiles.add(key);
        for (const link of sources.get(key) ?? []) {
          for (const each of link.src) {
            // (A content leads to the picture's other versions, and what those are linked to.)
            if (each.startsWith('h:'))
              next.push(...versions.of(each.slice(2)).map(sha256 => `h:${sha256}`));
            else next.push(each);
          }
          if (old.has(link) || throughOld.has(key))
            for (const each of link.src) throughOld.add(each);
          for (const source of link.from ?? []) if (source.a) found.addresses.push(source.a);
          const files = link.src.filter(each => each.startsWith('f:'));
          const contents = link.src.filter(each => each.startsWith('h:'));
          // (With fewer hashes than files, which file one is of can't be told.)
          if (contents.length < files.length) continue;
          for (const file of files) {
            const known = found.madeFrom.get(file) ?? new Set<string>();
            for (const each of contents) known.add(each.slice(2));
            found.madeFrom.set(file, known);
          }
        }
      }
      keys = next;
    }
    found.byName = found.entry && !exact && [...ofTakes].every(record => ofFiles.has(record));
    return found.records.length > 0 ? found : null;
  };
}

/**
 * What the other lists hold by content, for this account: a lookup by sha256 that says the
 * strictest, and asks for a waiting record's own check. Null when none of them has a content hash,
 * so nothing needs to be read. Throws AdultRegisterUnreadable when any list can't be read.
 */
export function adultHeldContentElsewhere(
  userId: string | null | undefined
): ((sha256: string) => 'pending' | 'withheld' | null) | null {
  const everyone = adultHeldIndexAllOwners();
  if (everyone.unreadable) throw new AdultRegisterUnreadable('*', 'undecodable');
  const mine = ownerScope(userId);
  const other = (owner: string | undefined): owner is string =>
    owner !== undefined && owner !== mine && owner !== 'global';
  const marksOf = everyone.marksOf;
  if (!marksOf || ![...(everyone.hashOwners ?? [])].some(other)) return null;
  return sha256 => {
    let found: 'pending' | 'withheld' | null = null;
    for (const mark of marksOf(`h:${normalizeAdultSha256(sha256)}`)) {
      if (!other(mark.owner) || mark.state === 'passed') continue;
      if (mark.state !== 'pending') {
        found = 'withheld';
        continue;
      }
      found ??= 'pending';
      if (mark.id.startsWith(ADULT_UNCONFIRMED_RECORD)) askUnconfirmedRelease(mark.id);
      else askHeldRecordRelease(mark.owner.replace(/^user:/, ''), mark.id);
    }
    return found;
  };
}

/** The kv scope a request's user is the owner in ('global' with sign-in off). */
export function adultOwnerScope(userId: string | null | undefined): string {
  return ownerScope(userId);
}

/**
 * What follows what, for a writer: no row is none; a query that throws or a row that won't decode
 * is AdultRegisterUnreadable — written over, it would drop every link (and with them the holds
 * they carry).
 */
function readAdultDerivedLinks(owner: string | null | undefined): AdultDerivedLinks {
  const scope = ownerScope(owner);
  return decodeAdultLinksRow(scope, readRowStrict(scope, ADULT_LINKS_KEY));
}

/** A stored links row, decoded strictly (none: no links). */
function decodeAdultLinksRow(
  scope: string,
  row: { json?: unknown } | undefined
): AdultDerivedLinks {
  if (row === undefined) return normalizeAdultDerivedLinks(null);
  if (typeof row.json !== 'string') throw new AdultRegisterUnreadable(scope, 'undecodable');
  let raw: unknown;
  try {
    raw = decodeJson<unknown>(row.json);
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'undecodable', error);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AdultRegisterUnreadable(scope, 'undecodable');
  }
  return normalizeAdultDerivedLinks(raw);
}

/** Written only inside oneWrite: memory reads the row again once it is committed. */
function writeAdultDerivedLinks(owner: string | null | undefined, links: AdultDerivedLinks): void {
  writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
}

const linksCache = new Map<string, { stamp: string; json: unknown; links: AdultDerivedLinks }>();

/** The links for a reader asked on every media request: kept in memory as the register is. */
function adultDerivedLinksFor(owner: string | null | undefined): AdultDerivedLinks {
  const key = cacheKey(owner);
  const scope = ownerScope(owner);
  let stamp: string;
  try {
    stamp = linksRevision();
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'query-failed', error);
  }
  const known = linksCache.get(key);
  if (known?.stamp === stamp) return known.links;
  const row = readRowStrict(scope, ADULT_LINKS_KEY);
  const links = known && known.json === row?.json ? known.links : decodeAdultLinksRow(scope, row);
  if (!studioDbInTransaction()) linksCache.set(key, { stamp, json: row?.json, links });
  return links;
}

/**
 * A hold that comes off takes along what was read of its files: held again later under the same
 * id, it is read again.
 */
function withoutReadsOfLifted(
  owner: string | null | undefined,
  previous: AdultHeldRegister,
  next: AdultHeldRegister,
  links: AdultDerivedLinks
): AdultDerivedLinks {
  if (previous === next) return links;
  const lifted = Object.keys(previous.entries).filter(
    id => !id.startsWith(LINK_RECORD) && !Object.hasOwn(next.entries, id)
  );
  if (lifted.length === 0) return links;
  const prefixes = lifted.map(id => `read:${id}:f:`);
  const kept = Object.entries(links.links).filter(
    ([id]) => !id.startsWith('read:') || !prefixes.some(prefix => id.startsWith(prefix))
  );
  if (kept.length === Object.keys(links.links).length) return links;
  const rest: AdultDerivedLinks = { v: 1, links: Object.fromEntries(kept) };
  writeAdultDerivedLinks(owner, rest);
  return rest;
}

/** Write `next` (its links applied) when it differs from what was read. Only inside oneWrite. */
function writeAdultHeldRegister(
  owner: string | null | undefined,
  previous: AdultHeldRegister,
  next: AdultHeldRegister,
  given: AdultDerivedLinks = readAdultDerivedLinks(owner)
): AdultHeldRegister {
  const links = withoutReadsOfLifted(owner, previous, next, given);
  const linked = withAdultDerivedLinks(next, links);
  if (JSON.stringify(linked.entries) === JSON.stringify(previous.entries)) return previous;
  // Memory reads the row again once it is committed (readAdultHeldRegister).
  writeKv(ownerScope(owner), ADULT_HELD_KEY, linked);
  return linked;
}

/** The files the server's own rows named just before a save, by entry (AdultReleaseAsk.before). */
export type RowFilesBefore = ReadonlyMap<string, readonly AdultFileName[]>;

/**
 * After a gallery push by `owner`: record what may not leave, take off what now may. A kept film
 * pushed is linked to its shots (adultFilmLink): held whenever one of them is — a shot held after
 * the film was cut too — on every route that asks the register. Throws AdultRegisterUnreadable,
 * writing nothing, when the register or its links can't be read (the caller says so).
 */
function recordAdultHeldPushUnreported(
  owner: string | null | undefined,
  pushed: readonly AdultMarked[],
  before?: RowFilesBefore
): AdultReleaseAsk[] {
  if (pushed.length === 0) return [];
  const previous = readAdultHeldRegister(owner);
  // Picture strength only when the server's own record of the job (the graph it sent) shows no
  // adult signal: a page's `classify` mark alone never sets it (P3 ruling 2).
  const { register: next, asks } = nextAdultHeldRegisterWithAsks(
    previous,
    pushed,
    Date.now(),
    entry => (jobGraphRating(entry.promptId) === 'plain' ? 'p' : undefined)
  );
  if (Object.keys(next.entries).length > ADULT_HELD_REGISTER_MAX) {
    console.warn(
      `[adult-held] a register holds ${Object.keys(next.entries).length} records (past ${ADULT_HELD_REGISTER_MAX}); none is dropped`
    );
  }
  const read = readAdultDerivedLinks(owner);
  // Media the server linked to its source, now filed in the Gallery: held by its entry too.
  let links = withAdultDerivedEntryKeys(read, pushed);
  let linksChanged = links !== read;
  for (const entry of pushed) {
    const link = adultFilmLink(entry as Parameters<typeof adultFilmLink>[0]);
    if (!link || !entry.id) continue;
    const id = `film:${entry.id}`;
    const known = links.links[id];
    if (known && JSON.stringify([known.k, known.src]) === JSON.stringify([link.k, link.src])) {
      continue;
    }
    links = withAdultDerivedLink(links, id, link);
    linksChanged = true;
  }
  if (linksChanged) writeAdultDerivedLinks(owner, links);
  writeAdultHeldRegister(owner, previous, next, links);
  return asks.map(ask => {
    const files = before?.get(ask.entryId);
    return files?.length ? { ...ask, before: [...files] } : ask;
  });
}

/* ---- rows whose holds are still to be recorded ---- */

function decodeHoldsOwed(scope: string, row: { json?: unknown } | undefined): string[] {
  if (!row) return [];
  let raw: unknown;
  try {
    raw = decodeJson<unknown>(row.json as string);
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'undecodable', error);
  }
  const ids = (raw as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) {
    throw new AdultRegisterUnreadable(scope, 'undecodable');
  }
  return ids;
}
const readHoldsOwed = (owner: string | null | undefined): string[] =>
  decodeHoldsOwed(ownerScope(owner), readRowStrict(ownerScope(owner), ADULT_HOLDS_OWED_KEY));

/**
 * Note these rows, marked or not: their holds are recorded next. Call it in the write that stores
 * them; it throws when they can't be noted.
 */
export function noteHoldsOwed(owner: string | null | undefined, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const known = readHoldsOwed(owner);
  writeKv(ownerScope(owner), ADULT_HOLDS_OWED_KEY, { v: 1, ids: [...new Set([...known, ...ids])] });
}

/**
 * Record the holds of the noted rows by their own stored marks, as their save would have, and clear
 * the note: one write. What there is to ask about is returned (askAbout, once it is stored).
 */
function settleHoldsOwed(owner: string | null | undefined): AdultReleaseAsk[] {
  const ids = readHoldsOwed(owner);
  if (ids.length === 0) return [];
  const scope = ownerScope(owner);
  const rowOwner = owner?.trim() === '_global' ? '' : (owner?.trim() ?? '');
  try {
    return oneWrite(owner, () => {
      const stored = getStudioDb().prepare(
        'SELECT json FROM gallery_entries WHERE owner = ? AND id = ?'
      );
      const rows = ids.flatMap((id): AdultMarked[] => {
        const row = stored.get(rowOwner, id) as { json?: string } | undefined;
        if (!row) return [];
        let entry: AdultMarked;
        try {
          entry = { ...decodeJson<AdultMarked>(row.json!), id };
        } catch {
          // It can't be read, so it names only itself, and that is held.
          return [{ id, adultCheck: { state: 'withheld', at: 0 } }];
        }
        // Checked by the server since, on bytes it read: no new hold of its own.
        return entry.adultCheck?.state === 'pending' &&
          entryConfirmed(rowOwner, id, fileKeysOf(entry))
          ? [{ ...entry, adultCheck: { ...entry.adultCheck, state: 'passed' } }]
          : [entry];
      });
      const asks = recordAdultHeldPushUnreported(owner, rows);
      deleteKv(scope, ADULT_HOLDS_OWED_KEY);
      return asks;
    });
  } catch (error) {
    if (isAdultRegisterUnreadable(error)) throw error;
    throw new AdultRegisterUnreadable(scope, 'query-failed', error);
  }
}

/** Owners with nothing noted, and the database's stamp when that was read. */
const nothingOwed = new Map<string, string>();

/**
 * Marked takes of a save that could not be written at all, by owner, each once with its strictest
 * mark. `store` writes their rows and note, and says whether it could. Until it can, everything of
 * that owner is held, as when a note can't be settled. In memory only. On globalThis: Next.js loads
 * this module more than once (start-up, route bundles).
 */
type OwedInMemory = {
  scope: string;
  takes: Map<string, ComfyGalleryEntry>;
  store: (takes: ComfyGalleryEntry[]) => boolean;
};
const owedScope = globalThis as {
  __castcutHoldsOwed?: Map<string, OwedInMemory>;
  __castcutHoldsOwedTimes?: number;
};
const owedInMemory = (owedScope.__castcutHoldsOwed ??= new Map<string, OwedInMemory>());
/** Changes with the holds that wait in memory; studioDbStamp says it of what is stored. */
export const holdsOwedInMemoryStamp = (): number => owedScope.__castcutHoldsOwedTimes ?? 0;
export function oweInMemory(
  owner: string | null | undefined,
  takes: readonly ComfyGalleryEntry[],
  store: OwedInMemory['store']
): void {
  const key = cacheKey(owner);
  const known = owedInMemory.get(key)?.takes ?? new Map<string, ComfyGalleryEntry>();
  for (const take of takes) {
    const had = known.get(take.id);
    if (!had || isStricterAdultCheck(take.adultCheck, had.adultCheck)) known.set(take.id, take);
  }
  owedInMemory.set(key, { scope: ownerScope(owner), takes: known, store });
  owedScope.__castcutHoldsOwedTimes = holdsOwedInMemoryStamp() + 1;
}

/** Write what is owed in memory, without waiting for a busy database. Throws while it can't be. */
function writeOwedInMemory(owner: string | null | undefined): void {
  const owed = owedInMemory.get(cacheKey(owner));
  if (!owed) return;
  const db = getStudioDb();
  let stored = false;
  // In a transaction, what is written may still be undone.
  if (!db.isTransaction) {
    db.exec('PRAGMA busy_timeout = 0;');
    try {
      stored = owed.store([...owed.takes.values()]);
    } finally {
      db.exec('PRAGMA busy_timeout = 5000;');
    }
  }
  if (!stored) throw new AdultRegisterUnreadable(ownerScope(owner), 'query-failed');
  owedInMemory.delete(cacheKey(owner));
}

/** The noted rows' holds are recorded before this owner's holds are read. */
function settleHoldsOwedFirst(owner: string | null | undefined): void {
  writeOwedInMemory(owner);
  const key = cacheKey(owner);
  const stamp = stampOf(ownerScope(owner));
  if (nothingOwed.get(key) === stamp) return;
  if (readHoldsOwed(owner).length > 0) askAbout(owner, settleHoldsOwed(owner));
  else if (!studioDbInTransaction()) nothingOwed.set(key, stamp);
}

/** The same for every owner; the scopes whose note can't be read or settled (all is held there). */
function settleEveryHoldsOwed(): string[] {
  const dir = cacheKey('').slice(0, cacheKey('').indexOf('\u0000') + 1);
  const waiting = [...owedInMemory].flatMap(([key, { scope }]) => {
    if (!key.startsWith(dir)) return [];
    try {
      writeOwedInMemory(ownerOfScope(scope));
      return [];
    } catch (error) {
      reportAdultRegisterUnreadable(error, "every owner's holds not written yet");
      return [scope];
    }
  });
  return [...new Set([...waiting, ...settleEveryNotedHold()])];
}
function settleEveryNotedHold(): string[] {
  let scopes: string[];
  const key = `${cacheKey('')}\u0000*`;
  const stamp = stampOf('*');
  if (nothingOwed.get(key) === stamp) return [];
  try {
    scopes = (
      getStudioDb().prepare('SELECT scope FROM kv WHERE key = ?').all(ADULT_HOLDS_OWED_KEY) as {
        scope: string;
      }[]
    ).map(row => row.scope);
  } catch (error) {
    throw new AdultRegisterUnreadable('*', 'query-failed', error);
  }
  if (scopes.length === 0 && !studioDbInTransaction()) nothingOwed.set(key, stamp);
  return scopes.filter(scope => {
    try {
      settleHoldsOwedFirst(ownerOfScope(scope));
      return false;
    } catch (error) {
      reportAdultRegisterUnreadable(error, "every owner's rows without holds");
      noticeBrokenList(error);
      return true;
    }
  });
}
const ownerOfScope = (scope: string) => scope.replace(/^user:/, '').replace(/^global$/, '');

/**
 * Before Gallery rows are deleted, in the same write: a noted one gets its hold first, so it is
 * deleted as any held take is. Throws when it can't be (the rows then stay). Call the function it
 * returns once the write is stored.
 */
export const settleBeforeDelete = reported(
  'a deleted take',
  (owner: string, ids: readonly string[]): (() => void) => {
    const owed = new Set(readHoldsOwed(owner));
    const asks = ids.some(id => owed.has(id)) ? settleHoldsOwed(owner) : [];
    return () => askAbout(owner, asks);
  }
);

export function recordAdultHeldPush(
  owner: string | null | undefined,
  pushed: readonly AdultMarked[]
): void {
  withAdultHeldPush(owner, record => record(pushed));
}

/**
 * The rows of a Gallery push and their holds, in one write: `write` stores the rows and calls
 * `record` for their holds; both are kept or neither is (the caller may then store new rows alone:
 * sqlite/gallery.ts storeNewRowsOnly). What the page asks to be let go is asked
 * about only once all of it is stored. A failed read is logged and noticed after the undo. Rows
 * noted earlier get their holds first, by their own marks.
 */
export function withAdultHeldPush<T>(
  owner: string | null | undefined,
  write: (record: (pushed: readonly AdultMarked[], before?: RowFilesBefore) => void) => T
): T {
  const asks: AdultReleaseAsk[] = [];
  const result = reported('a gallery push', () => {
    asks.push(...settleHoldsOwed(owner));
    return write(
      (pushed, before) => void asks.push(...recordAdultHeldPushUnreported(owner, pushed, before))
    );
  })();
  askAbout(owner, asks);
  return result;
}

/** The page asked for these to be lifted: only the server's release step decides. */
function askAbout(owner: string | null | undefined, asks: AdultReleaseAsk[]): void {
  if (asks.length === 0) return;
  const who = owner?.trim() === '_global' ? '' : (owner?.trim() ?? '');
  if (releaseAsked) releaseAsked(who, asks);
  else {
    void import('@/lib/adult/adult-release-server')
      .then(release => release.queueAdultReleases(who, asks))
      .catch(error => console.error('[adult-held] release asks not queued:', error));
  }
}

/** Is this entry held by the server's own picture check (adultPictureCheckRecordId)? */
export function adultPictureCheckHeld(register: AdultHeldRegister, entryId: string): boolean {
  return Boolean(register.entries[adultPictureCheckRecordId(entryId)]);
}

/**
 * The release step's hand-offs (adult-release-server.ts registers them when it loads; until then
 * the first ask loads it).
 */
let releaseAsked: ((owner: string, asks: AdultReleaseAsk[]) => void) | null = null;
let unconfirmedAsked: ((recordId: string) => void) | null = null;
let heldAsked: ((owners: readonly string[], recordId: string) => void) | null = null;
export function onAdultReleaseAsked(
  handler: ((owner: string, asks: AdultReleaseAsk[]) => void) | null,
  unconfirmed: ((recordId: string) => void) | null = null,
  held: ((owners: readonly string[], recordId: string) => void) | null = null
): void {
  releaseAsked = handler;
  unconfirmedAsked = unconfirmed;
  heldAsked = held;
}

/** A way out named an old page pass the server hasn't confirmed: put it to the server's check. */
export function askUnconfirmedRelease(recordId: string): void {
  if (!recordId.startsWith(ADULT_UNCONFIRMED_RECORD)) return;
  if (unconfirmedAsked) {
    unconfirmedAsked(recordId);
    return;
  }
  void import('@/lib/adult/adult-release-server')
    .then(release => release.queueUnconfirmedRelease(recordId))
    .catch(error => console.error('[adult-held] release ask not queued:', error));
}

/**
 * A way out named a held record (not withheld) for this user: ask the server's release step about
 * it again if its Gallery row says it may leave (adult-release-server.ts queueHeldRecordRelease;
 * it waits between asks). The user's own register first, then the shared one.
 */
export function askHeldRecordRelease(userId: string | null | undefined, recordId: string): void {
  if (/^(picture-check|link|film|legacy|unconfirmed):/.test(recordId)) return;
  // A file's own check, with no Gallery row (copy-check-again-server.ts).
  if (recordId.startsWith('untraced:')) {
    void import('@/lib/adult/copy-check-again-server')
      .then(copies => copies.askCopyCheckAgain(recordId))
      .catch(error => console.error('[adult-held] a check was not asked for again:', error));
    return;
  }
  const user = userId?.trim() ?? '';
  const owners = !user || user === '_global' ? [''] : [user, ''];
  if (heldAsked) {
    heldAsked(owners, recordId);
    return;
  }
  // A test standing in the release step (its ask handler set, this one not): nothing to ask.
  if (releaseAsked) return;
  void import('@/lib/adult/adult-release-server')
    .then(release => release.queueHeldRecordRelease(owners, recordId))
    .catch(error => console.error('[adult-held] release ask not queued:', error));
}

/**
 * The server's release step lifts holds (P3): these records and what follows them (`from`) come
 * off. Only adult-release-server.ts calls this, on its own verdict. `judged`: the list as it was
 * when that check began. When one of them changed since,
 * nothing is lifted: false. Throws when the register can't be read or written.
 */
export function liftAdultHolds(
  owner: string | null | undefined,
  ids: readonly string[],
  judged: AdultHeldRegister
): boolean {
  return oneWrite(owner, () => {
    const previous = readAdultHeldRegister(owner);
    const same = (id: string) =>
      JSON.stringify(previous.entries[id]) === JSON.stringify(judged.entries[id]);
    if (!ids.every(same)) return false;
    const entries = { ...previous.entries };
    for (const id of ids) {
      delete entries[id];
      for (const [other, record] of Object.entries(entries)) {
        if (record.from === id && same(other)) delete entries[other];
      }
    }
    writeAdultHeldRegister(owner, previous, { v: 1, entries });
    return true;
  });
}

/**
 * The contents a hold is known to have: its own hash, what the server read of its files (`read`:
 * by file key, linkAdultFileReads), and every hash linked to it (`all`, those included:
 * sealAdultHold). Throws when the record can't be read.
 */
export function adultHoldContents(
  owner: string | null | undefined,
  id: string,
  hold: Pick<AdultHeldRecord, 'h'>
): { all: string[]; read: { fileKey: string; sha256: string }[] } {
  const linked = Object.keys(readAdultDerivedLinks(owner).links);
  const after = (prefix: string) =>
    linked.flatMap(link => (link.startsWith(prefix) ? [link.slice(prefix.length)] : []));
  const read = after(`read:${id}:`).flatMap(rest => {
    const [, fileKey, sha256] = /^(f:[0-9a-f]{16}):([0-9a-f]{64})$/.exec(rest) ?? [];
    return fileKey && sha256 ? [{ fileKey, sha256 }] : [];
  });
  const pictures = after(`picture:${id}:`).filter(rest => normalizeAdultSha256(rest) === rest);
  const all = [...(hold.h ? [hold.h] : []), ...read.map(each => each.sha256), ...pictures];
  return { all: [...new Set(all)].sort(), read };
}

/** The holds the server read a file of (linkAdultFileReads). Throws when the record can't be read. */
export function adultHoldsRead(owner: string | null | undefined): ReadonlySet<string> {
  return new Set(
    Object.keys(readAdultDerivedLinks(owner).links).flatMap(
      link => /^read:(.*):f:[0-9a-f]{16}:[0-9a-f]{64}$/.exec(link)?.[1] ?? []
    )
  );
}

/**
 * What these were made from was let go (adult-release-server.ts, in the same write): a hold that
 * said "withheld" only for that waits for its own check now, so it is asked about until there is
 * an answer. It stays held meanwhile.
 */
export function awaitOwnCheck(owner: string | null | undefined, ids: readonly string[]): void {
  if (ids.length === 0) return;
  oneWrite(owner, () => {
    const previous = readAdultHeldRegister(owner);
    const entries = { ...previous.entries };
    for (const id of ids) {
      if (entries[id]?.s === 'withheld') entries[id] = { ...entries[id], s: 'pending' };
    }
    writeAdultHeldRegister(owner, previous, { v: 1, entries });
  });
}

/**
 * The server's release step found a source withheld: the record is raised to withheld (created
 * when there was none — an old page pass the server now withholds). Throws when not written.
 */
export function raiseAdultHold(
  owner: string | null | undefined,
  id: string,
  record: { p?: string; k: string[]; h?: string }
): void {
  oneWrite(owner, () => {
    const previous = readAdultHeldRegister(owner);
    const old = previous.entries[id];
    const next: AdultHeldRegister = {
      v: 1,
      entries: {
        ...previous.entries,
        [id]: {
          ...(old ?? {}),
          ...heldJobs(old, record.p, record.k),
          ...(record.h && !old?.h ? { h: record.h } : {}),
          s: 'withheld',
          t: Date.now(),
        },
      },
    };
    writeAdultHeldRegister(owner, previous, next);
  });
}

/* ---- what follows from the links and the Gallery's own rows (worked out, never stored) ---- */

const rowLinksCache = new Map<string, { generation: number; links: AdultDerivedLinks['links'] }>();
/** The files each kept graph loads, by job id (a graph never changes once it is sent). */
const graphFileKeys = new Map<string, readonly string[]>();

/** The file keys this job's kept graph loads its pictures under; none when it wasn't kept. */
function graphFileKeysOf(promptId: string): readonly string[] {
  const id = `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${promptId}`;
  const known = graphFileKeys.get(id);
  if (known) return known;
  const graph = readSubmittedGraph(promptId)?.graph;
  if (!graph) return [];
  const keys = graphJobSources(graph).files.flatMap(file => adultFileKey(file) ?? []);
  graphFileKeys.set(id, keys);
  return keys;
}

/** Every key a take is known by: its entry, its job, its files. */
function takeKeys(row: AdultLegacyFilmRow): string[] {
  const job = row.promptId?.trim();
  return [`e:${row.id}`, ...(job ? [`p:${job}`] : []), ...adultMediaKeys(row)];
}

/** The id prefix, in the walk only, of a row that can't be read. */
const UNREAD_ROW = 'unread-row:';
/** The id prefix, in the walk only, of a take's names for one another. */
const TAKE_NAMES = 'take:';
type AdultRowTakes = { starts: AdultHeldRegister; names: AdultDerivedLinks['links'] };
const rowTakesCache = new Map<string, { generation: number; takes: AdultRowTakes }>();

/**
 * What this owner's Gallery rows say of the takes themselves, for what was made from them:
 * - `starts`: a hidden take, and a row that can't be read, whether a list names it or not;
 * - `names`: each take's entry, job and files, as one: it may be held under one of them, and what
 *   was made from it may name another.
 * Worked out once per Gallery change. Throws AdultRegisterUnreadable when the rows can't be read.
 */
function adultRowTakesFor(owner: string | null | undefined): AdultRowTakes {
  const rowOwner = galleryOwner(owner);
  const key = cacheKey(owner);
  const known = rowTakesCache.get(key);
  if (known && known.generation === galleryGeneration) return known.takes;
  const generation = galleryGeneration;
  const starts = emptyAdultHeldRegister();
  const names: AdultDerivedLinks['links'] = {};
  try {
    const { rows, unread } = galleryRowsForHolds(rowOwner);
    for (const row of rows) {
      const k = takeKeys(row);
      if (k.length > 1) names[`${TAKE_NAMES}${rowOwner}\u0000${row.id}`] = { k, src: k, t: 0 };
      if (isGalleryEntryHidden(row)) {
        starts.entries[row.id!] = { k, s: row.adultCheck!.state, t: 0 };
      }
    }
    for (const { id, promptId } of unread) {
      const k = [`e:${id}`, ...(promptId ? [`p:${promptId}`] : [])];
      starts.entries[`${UNREAD_ROW}${id}`] = { k, s: 'pending', t: 0 };
    }
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(rowOwner), 'query-failed', error);
  }
  const takes = { starts, names };
  rowTakesCache.set(key, { generation, takes });
  return takes;
}

/** Adds a hold. One already there under the id: the stricter state, and every key of both. */
function addHold(entries: AdultHeldRegister['entries'], id: string, record: AdultHeldRecord): void {
  const old = entries[id];
  if (!old) {
    entries[id] = record;
    return;
  }
  const keys = [
    ...old.k,
    ...record.k,
    ...(record.p && record.p !== old.p ? [`p:${record.p}`] : []),
    ...(record.h && record.h !== old.h ? [`h:${record.h}`] : []),
  ];
  entries[id] = {
    ...old,
    k: [...new Set(keys)],
    s: ADULT_STATE_RANK[record.s] > ADULT_STATE_RANK[old.s] ? record.s : old.s,
  };
}

/** The id of a row's worked-out link: whose Gallery, and the entry. */
const ROW_LINK = 'row:';

/**
 * What each of this owner's Gallery rows says it was made from, as links: the take it names as its
 * parent, a film's shots, and the pictures its job's kept graph loaded, by name and by the content
 * the app last wrote there. For results from before their source was recorded: held while one of
 * those is, and let go with it. Worked out once per Gallery change. Rows that can't be read throw
 * AdultRegisterUnreadable.
 */
function adultRowLinksFor(owner: string | null | undefined): AdultDerivedLinks['links'] {
  const trimmed = owner?.trim() ?? '';
  const rowOwner = trimmed === '_global' ? '' : trimmed;
  const key = cacheKey(owner);
  const known = rowLinksCache.get(key);
  let generation: number;
  const links: AdultDerivedLinks['links'] = {};
  try {
    generation = galleryRowsGeneration();
    if (known && known.generation === generation) return known.links;
    const kept = new Set(
      (
        getStudioDb().prepare('SELECT prompt_id FROM submitted_graphs').all() as {
          prompt_id: string;
        }[]
      ).map(row => row.prompt_id)
    );
    for (const row of galleryRows(rowOwner)) {
      const src = new Set(adultFilmLink(row, 0)?.src);
      const parent = row.parentGalleryEntryId?.trim();
      if (parent) src.add(`e:${parent}`);
      const job = row.promptId?.trim();
      for (const file of job && kept.has(job) ? graphFileKeysOf(job) : []) {
        src.add(file);
        const sha = readComfyInputSha(file);
        if (sha) src.add(`h:${sha}`);
      }
      const k = takeKeys(row);
      for (const own of k) src.delete(own);
      if (src.size > 0) links[`${ROW_LINK}${rowOwner}\u0000${row.id}`] = { k, src: [...src], t: 0 };
    }
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(rowOwner), 'query-failed', error);
  }
  if (!studioDbInTransaction()) rowLinksCache.set(key, { generation, links });
  return links;
}

const NOTHING_HELD = emptyAdultHeldRegister();
/** The registers a user's list is made of: theirs, the shared one, and what is worked out. */
function registersFor(userId: string | null | undefined) {
  const trimmed = userId?.trim() ?? '';
  const sharedOnly = !trimmed || trimmed === '_global';
  // Films the server can't check from their clips ("could not check"), and old page passes the
  // server never confirmed: this owner's, and the shared ones a signed-in user's gallery also
  // shows. Rows that can't be read throw AdultRegisterUnreadable, as an unreadable register does
  // (adultHeldIndexFor holds everything).
  return {
    sharedOnly,
    own: readAdultHeldRegister(userId),
    shared: sharedOnly ? NOTHING_HELD : readAdultHeldRegister(''),
    jobFiles: adultJobFilesFor(userId),
    jobFilesShared: sharedOnly ? NOTHING_HELD : adultJobFilesFor(''),
    worked: adultComputedRegisterFor(userId),
    workedShared: sharedOnly ? NOTHING_HELD : adultComputedRegisterFor(''),
  };
}

/**
 * The jobs a take's hold names besides its own (heldJobs). Not those of a picture check's record.
 */
export const adultHoldFurtherJobs = (holdId: string, hold: AdultHeldRecord): string[] =>
  holdId.startsWith(adultPictureCheckRecordId(''))
    ? []
    : hold.k.flatMap(key =>
        key.startsWith('p:') && key.slice(2) !== hold.p ? [key.slice(2)] : []
      );

/** A hold's jobs, the first one first. */
export const adultHoldJobs = (holdId: string, hold: AdultHeldRecord): string[] => [
  ...new Set([...(hold.p ? [hold.p] : []), ...adultHoldFurtherJobs(holdId, hold)]),
];

/** A job, and the files on record that are its outputs. */
type AdultJobWrote = { job: string; files: string[] };

/**
 * Which outputs go with a hold, by the records of its jobs and their kept graphs: the one place
 * that says so, for the lists, for what has to pass before a hold comes off, and for the count of
 * takes that wait. A file a job loads from the input folder isn't one of its outputs; with no kept
 * graph every file on record counts. Each graph is read once at most, and nothing is kept after the
 * call's own work. Throws when the records can't be read.
 */
export function adultHoldOutputs() {
  const records = comfyJobRecords();
  const loads = new Map<string, ReadonlySet<string>>();
  /** The files this job's kept graph loads from the input folder: pictures, clips and sounds. */
  const loadedBy = (job: string): ReadonlySet<string> => {
    let keys = loads.get(job);
    if (!keys) {
      const names = graphFileNames(readSubmittedGraph(job)?.graph);
      keys = new Set(
        names.flatMap(({ ref }) => (ref?.type === 'input' ? (adultFileKey(ref) ?? []) : []))
      );
      loads.set(job, keys);
    }
    return keys;
  };
  return {
    loadedBy,
    ownedBy: records.ownedBy,
    /**
     * The jobs and outputs that go with each hold. `furtherOnly`: only those with a file on record
     * that the hold doesn't name (no other job's graph is read).
     */
    of(
      holds: readonly (readonly [id: string, hold: AdultHeldRecord])[],
      furtherOnly = false
    ): AdultJobWrote[][] {
      const filesOf = (hold: AdultHeldRecord) => hold.k.filter(key => key.startsWith('f:'));
      const each = holds.map(([id, hold]) => ({
        jobs: adultHoldJobs(id, hold),
        files: filesOf(hold),
      }));
      const outputs = records.outputsOf(each.flatMap(({ jobs }) => jobs));
      const jobsOf = records.jobsOf(each.flatMap(({ files }) => files));
      return each.map(({ jobs, files }) =>
        jobs.flatMap(job => {
          const listed = outputs.get(job) ?? [];
          if (furtherOnly && listed.every(key => files.includes(key))) return [];
          const names = files.some(file => {
            const its = jobsOf.get(file) ?? [];
            // With one job, a file on record for none is that job's, as far as is known.
            const ofJob = its.includes(job) || (its.length === 0 && jobs.length === 1);
            return ofJob && !loadedBy(job).has(file);
          });
          if (names) return [];
          return [{ job, files: listed.filter(key => !loadedBy(job).has(key)) }];
        })
      );
    },
  };
}

/** The id prefix, in memory only, of these files' entries. */
const JOB_FILES = 'tied-job:';
const jobFilesCache = new Map<
  string,
  { stamp: string; held: AdultHeldRegister; said: string; register: AdultHeldRegister }
>();

/**
 * The outputs on record that go with this owner's holds (adultHoldOutputs), each as its hold is.
 * Never stored: worked out again after any write, and the same object while it says the same.
 * Throws AdultRegisterUnreadable when the list or the records can't be read.
 */
function adultJobFilesFor(owner: string | null | undefined): AdultHeldRegister {
  const key = cacheKey(owner);
  const stamp = stampOf(ownerScope(owner));
  const held = readAdultHeldRegister(owner);
  const known = jobFilesCache.get(key);
  if (known?.stamp === stamp && known.held === held) return known.register;
  const entries: AdultHeldRegister['entries'] = {};
  try {
    const holds = Object.entries(held.entries).filter(
      ([id, hold]) => hold.s !== 'passed' && adultHoldJobs(id, hold).length > 0
    );
    if (holds.length > 0) {
      const outputs = adultHoldOutputs();
      const jobs = holds.flatMap(([id, hold]) => adultHoldJobs(id, hold));
      const owned = outputs.ownedBy(galleryOwner(owner), jobs);
      const wrote = outputs.of(holds, true);
      for (const [at, [id, hold]] of holds.entries()) {
        const k = wrote[at]!.flatMap(({ job, files }) => (owned.has(job) ? files : []));
        if (k.length === 0) continue;
        entries[`${JOB_FILES}${id}`] = {
          k: [...new Set(k)].sort(),
          s: hold.s,
          t: hold.t,
          from: hold.from ?? id,
        };
      }
    }
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(owner), 'query-failed', error);
  }
  const said = JSON.stringify(entries);
  const register =
    said === '{}'
      ? NOTHING_HELD
      : known?.said === said
        ? known.register
        : { v: 1 as const, entries };
  if (!studioDbInTransaction()) jobFilesCache.set(key, { stamp, held, said, register });
  return register;
}

const sameParts = (a: readonly unknown[], b: readonly unknown[]) =>
  a.every((part, at) => part === b[at]);
const tiedCache = new Map<string, { parts: unknown[]; register: AdultHeldRegister }>();

/**
 * What is held only because of what it was made from, and not in the stored lists as such:
 * - by a stored link whose source is a worked-out hold, or a hold in the shared list (a file no
 *   one could be traced to, waiting for its picture check);
 * - by what its Gallery row and its job's graph say (adultRowLinksFor).
 * A source counts whichever of its names it is held under, and a hidden take or a row that can't
 * be read counts without a record in a list (adultRowTakesFor). Each follows its source: held while it is, let go with it. Never stored. Throws
 * AdultRegisterUnreadable when a list, the links or the rows can't be read.
 */
function adultTiedRegisterFor(
  userId: string | null | undefined,
  from = registersFor(userId)
): AdultHeldRegister {
  const { sharedOnly, own, shared, worked, workedShared, jobFiles, jobFilesShared } = from;
  // The links are read in any case.
  const ownLinks = adultDerivedLinksFor(userId).links;
  const sharedLinks = sharedOnly ? {} : adultDerivedLinksFor('').links;
  const takes = [adultRowTakesFor(userId), ...(sharedOnly ? [] : [adultRowTakesFor('')])];
  const lists = [
    ...[own, shared, worked, workedShared, jobFiles, jobFilesShared],
    ...takes.map(each => each.starts),
  ];
  if (lists.every(list => Object.keys(list.entries).length === 0)) return NOTHING_HELD;
  const linkSets = [
    ...takes.map(each => ({ known: null, prefix: '', links: each.names })),
    { known: own, prefix: '', links: ownLinks },
    { known: null, prefix: '', links: adultRowLinksFor(userId) },
    ...(sharedOnly
      ? []
      : [
          { known: shared, prefix: 'shared:', links: sharedLinks },
          { known: null, prefix: '', links: adultRowLinksFor('') },
        ]),
  ];
  const versions = versionsForHolds(ownerScope(userId));
  const parts = [...lists, ...linkSets.map(set => set.links), versions];
  const key = cacheKey(userId);
  const cached = tiedCache.get(key);
  if (cached && sameParts(parts, cached.parts)) return cached.register;

  const base: AdultHeldRegister['entries'] = {};
  for (const list of lists) {
    for (const [id, record] of Object.entries(list.entries)) {
      if (record.s !== 'passed') addHold(base, id, record);
    }
  }
  const links: AdultDerivedLinks['links'] = {};
  const stored = new Map<string, AdultHeldRegister['entries'][string]>();
  for (const set of linkSets) {
    for (const [id, link] of Object.entries(set.links)) {
      links[`${set.prefix}${id}`] = link;
      const record = set.known?.entries[`${LINK_RECORD}${id}`];
      if (record) stored.set(`${LINK_RECORD}${set.prefix}${id}`, record);
    }
  }
  const entries: AdultHeldRegister['entries'] = {};
  for (const [id, record] of Object.entries(
    withAdultDerivedLinks({ v: 1, entries: base }, { v: 1, links }, versions.of).entries
  )) {
    // (A take's own names only carry the hold on to what was made from it.)
    if (!id.startsWith(LINK_RECORD) || id.startsWith(`${LINK_RECORD}${TAKE_NAMES}`)) continue;
    // In the stored list already, for the same reason.
    const known = stored.get(id);
    if (known && known.s === record.s && known.from === record.from) continue;
    // Worked out already as an old page pass, or made from one; that record is passed over when it
    // has a content hash and other bytes carry the file's name now, so this one stays beside it.
    const row = id.startsWith(`${LINK_RECORD}${ROW_LINK}`)
      ? `${ADULT_UNCONFIRMED_RECORD}${id.slice(LINK_RECORD.length + ROW_LINK.length)}`
      : '';
    if (row && base[row] && !base[row].h && record.from?.startsWith(ADULT_UNCONFIRMED_RECORD))
      continue;
    entries[`tied-${id}`] = record;
  }
  const register: AdultHeldRegister = Object.keys(entries).length
    ? { v: 1, entries }
    : NOTHING_HELD;
  tiedCache.set(key, { parts, register });
  return register;
}

const indexes = new Map<string, { parts: unknown[]; index: AdultHeldIndex }>();

/**
 * What a user may not send out: their own list and the shared one (a gallery pushed with sign-in
 * off, which a signed-in user's gallery also shows), what the server works out from its rows, and
 * what follows from all of them. Throws AdultRegisterUnreadable when any of it can't be read
 * (adult-held-server.ts adultHeldIndexFor holds everything then).
 */
export function adultHeldIndexForUser(userId: string | null | undefined): AdultHeldIndex {
  settleHoldsOwedFirst(userId);
  settleHoldsOwedFirst('');
  const from = registersFor(userId);
  const tied = adultTiedRegisterFor(userId, from);
  const parts = [
    ...[from.own, from.shared, from.worked, from.workedShared],
    ...[from.jobFiles, from.jobFilesShared, tied],
  ];
  const versions = versionsForHolds(ownerScope(userId));
  const known = indexes.get(cacheKey(userId));
  if (known && sameParts([...parts, versions], known.parts)) return known.index;
  const index = adultHeldIndexOf(parts, versions.of);
  indexes.set(cacheKey(userId), { parts: [...parts, versions], index });
  return index;
}

/** An input file named by its content (comfy-input-upload-server.ts): `<name>-<sha256[:16]>.<ext>`. */
const CONTENT_NAMED = /-[0-9a-f]{16}\.[a-z0-9]+$/i;

/**
 * Media the server made from a picture (a master cut, a server run's clip of its still): linked
 * to that picture, so it is held exactly while the picture is — now, and whenever the picture is
 * held, passed or held again later (2026-12-08: before, it was recorded only when the picture was
 * held at that moment, and a later hold never reached it). Returns the source's state now, or
 * null when it may leave. Throws AdultRegisterUnreadable, writing nothing, when the register or
 * its links can't be read.
 */
function recordAdultHeldDerivedUnreported(
  owner: string | null | undefined,
  /** What it was made from; several (a still and its face picture): held while any one is. */
  source: AdultMediaRef | readonly AdultMediaRef[],
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[],
  /** Its sources' addresses, kept so they can be asked about again (adultFileMadeFrom). */
  address?: string | readonly string[]
): string | null {
  const sources: readonly AdultMediaRef[] = Array.isArray(source)
    ? source
    : [source as AdultMediaRef];
  const index = adultHeldIndexForUser(owner);
  // The strictest mark any source carries.
  const marks = sources.map(each => index.heldBy(each)).filter(mark => mark !== null);
  const heldBy = marks.find(mark => mark.state !== 'pending') ?? marks[0] ?? null;
  const src: string[] = [];
  for (const each of sources) {
    for (const key of adultRefKeys(each)) if (!src.includes(key)) src.push(key);
    const sha = normalizeAdultSha256(each.sha256);
    if (sha && !src.includes(`h:${sha}`)) src.push(`h:${sha}`);
  }
  const named = outputs.filter(output => adultFileKey(output));
  const keys = named.map(output => adultFileKey(output)!);
  const contentNamed = named.map(
    output => output.type?.trim() === 'input' && CONTENT_NAMED.test(output.filename!.trim())
  );
  if (src.length === 0 || keys.length === 0) return heldBy?.state ?? null;
  let links = readAdultDerivedLinks(owner);
  const now = Date.now();
  const given = typeof address === 'string' ? [address] : address;
  // None given: those the sources come with, so that they can be asked about too.
  const addresses = [
    ...new Set(given ?? sources.flatMap(each => (each.url?.trim() ? [each.url.trim()] : []))),
  ].filter(each => each && !each.startsWith('data:'));
  for (const [at, key] of keys.entries()) {
    // A name taken from the content keeps the sources it has. Any other name follows the new ones.
    const before = contentNamed[at] ? links.links[`file:${key}`] : undefined;
    const all = [...new Set([...(before?.src ?? []), ...src])].filter(each => each !== key);
    if (all.length === 0) continue;
    const from = [
      ...(before?.from ?? []).filter(item => !item.a || !addresses.includes(item.a)),
      ...addresses.map(a => ({ a })),
    ];
    links = withAdultDerivedLink(links, `file:${key}`, {
      k: [...new Set([key, ...(before?.k ?? [])])],
      src: all,
      t: now,
      ...(from.length ? { from } : {}),
    });
  }
  writeAdultDerivedLinks(owner, links);
  const previous = readAdultHeldRegister(owner);
  writeAdultHeldRegister(owner, previous, previous, links);
  return heldBy?.state ?? null;
}

/**
 * A server run's clip, by its own picture read (run-clip-adult-server.ts): held ('pending' until
 * its gate, 'withheld' by the gate) under its file and content hash, or taken off (null) once it
 * read clean or its gate passed. Kept apart from the Gallery's ids (adultServerClipRecordId); the
 * Gallery's own verdict on the same job takes over once it is filed (nextAdultHeldRegister).
 * Throws AdultRegisterUnreadable, writing nothing, when the register can't be read.
 */
function recordAdultHeldClipUnreported(
  owner: string | null | undefined,
  clip: {
    file: { filename?: string; subfolder?: string; type?: string };
    promptId?: string;
    sha256?: string | null;
  },
  state: 'pending' | 'withheld' | null
): void {
  const key = adultFileKey(clip.file);
  if (!key) return;
  if (!recordAdultHeldFile(owner, adultServerClipRecordId(key), clip, state)) {
    throw new Error('its hold was changed meanwhile and stays');
  }
}

/** The holds last written here (recordAdultHeldFile), as stored: only those are taken off. */
const ownHolds = new Map<string, string>();

/**
 * One file held under its own record id (a server run's clip, an untraced ComfyUI file —
 * untraced-file-check-server.ts): 'pending' / 'withheld' under its file key and content hash, or
 * taken off (null). It is taken off only while it is still the
 * hold written here for these bytes (else false). 'withheld' stays for the same bytes.
 */
export function recordAdultHeldFile(
  owner: string | null | undefined,
  id: string,
  clip: {
    file: { filename?: string; subfolder?: string; type?: string };
    /** The file's key, for one whose name isn't known. */
    fileKey?: string;
    promptId?: string;
    sha256?: string | null;
  },
  state: 'pending' | 'withheld' | null,
  /** Why it is held (the record's `r`), when it says more than its id. */
  why?: string
): boolean {
  const key = clip.fileKey ?? adultFileKey(clip.file);
  if (!key || !id) return true;
  const own = `${cacheKey(owner)}\u0000${id}`;
  const h = normalizeAdultSha256(clip.sha256);
  const written = oneWrite(owner, () => {
    const previous = readAdultHeldRegister(owner);
    const entries = { ...previous.entries };
    const old = entries[id];
    const sameBytes = !h || !old?.h || old.h === h;
    if (state) {
      if (state === 'pending' && old?.s === 'withheld' && sameBytes) return null;
      entries[id] = {
        ...(clip.promptId ? { p: clip.promptId } : {}),
        ...(h ? { h } : {}),
        k: [key],
        s: state,
        t: Date.now(),
        ...(why ? { r: why } : {}),
      };
    } else if (old) {
      // Other bytes under the name are held now: their own check decides that hold.
      if (!sameBytes) return null;
      if (ownHolds.get(own) !== JSON.stringify(old)) return false;
      delete entries[id];
      ownHolds.delete(own);
    }
    writeAdultHeldRegister(owner, previous, { v: 1, entries });
    if (!state) return null;
    // As it reads back (normalizeAdultHeldRegister orders its fields).
    return JSON.stringify(
      normalizeAdultHeldRegister({ v: 1, entries: { [id]: entries[id] } }).entries[id]
    );
  });
  if (written) ownHolds.set(own, written);
  return written !== false;
}

/**
 * Take one file's own hold off, if the stored record is still 'pending' and about exactly these
 * bytes: compared and written in one transaction with the stored record. 'other': the record is
 * about other bytes, or more than waiting, and stays as it is; 'none': there is no such record.
 * Throws when the list can't be read or written (the hold stands).
 */
export function liftAdultHeldFile(
  owner: string | null | undefined,
  id: string,
  sha256: string
): 'lifted' | 'other' | 'none' {
  return oneWrite(owner, () => {
    const previous = readAdultHeldRegister(owner);
    const record = Object.hasOwn(previous.entries, id) ? previous.entries[id] : undefined;
    if (!record) return 'none';
    const h = normalizeAdultSha256(sha256);
    if (record.s !== 'pending' || !h || record.h !== h) return 'other';
    const entries = { ...previous.entries };
    delete entries[id];
    writeAdultHeldRegister(owner, previous, { v: 1, entries });
    return 'lifted';
  });
}

/**
 * A Gallery picture the server's own picture check withheld (adultPictureCheckRecordId): held
 * under its entry, its job, its files and the checked bytes, in its owner's register — so the
 * ZIP, backup, films, review links, exports and what was made from it refuse it, as they refuse
 * one the Gallery's check withheld; the takes already made from it are named in it too (one made
 * later is held by its push: nextAdultHeldRegister). Only the server writes it. Throws when it can't be written
 * (AdultRegisterUnreadable, or the write itself): the picture then stays refused by its caller.
 */
export function recordAdultPictureCheckHold(
  owner: string | null | undefined,
  entry: {
    id: string;
    promptId?: string;
    images?: readonly { filename?: string; subfolder?: string; type?: string }[];
  },
  checked: { file: { filename?: string; subfolder?: string; type?: string }; sha256: string },
  /** The takes already made from it (its Gallery children, theirs, …): held with it. */
  madeFrom: readonly {
    id: string;
    promptId?: string;
    images?: readonly { filename?: string; subfolder?: string; type?: string }[];
  }[] = []
): void {
  const id = entry.id.trim();
  if (!id) throw new Error('the picture has no entry id');
  const keys = new Set<string>([`e:${id}`, ...adultMediaKeys(entry)]);
  for (const take of madeFrom) {
    const takeId = take.id?.trim();
    if (!takeId) continue;
    keys.add(`e:${takeId}`);
    if (take.promptId?.trim()) keys.add(`p:${take.promptId.trim()}`);
    for (const key of adultMediaKeys(take)) keys.add(key);
  }
  const fileKey = adultFileKey(checked.file);
  if (fileKey) keys.add(fileKey);
  const h = normalizeAdultSha256(checked.sha256);
  const promptId = entry.promptId?.trim();
  oneWrite(owner, () => {
    const previous = readAdultHeldRegister(owner);
    const next: AdultHeldRegister = {
      v: 1,
      entries: {
        ...previous.entries,
        [adultPictureCheckRecordId(id)]: {
          ...(promptId ? { p: promptId } : {}),
          ...(h ? { h } : {}),
          k: [...keys],
          s: 'withheld',
          t: Date.now(),
        },
      },
    };
    writeAdultHeldRegister(owner, previous, next);
  });
}

/**
 * How many of a user's takes are held waiting for the adult check (pending; not withheld): said
 * in Heal & ready beside the picture check's model status. Their own list and the shared one.
 */
export function adultPendingCountForUser(userId: string | null | undefined): number {
  const own = readAdultHeldRegister(userId);
  const trimmed = userId?.trim() ?? '';
  const registers = !trimmed || trimmed === '_global' ? [own] : [own, readAdultHeldRegister('')];
  const pending = new Set<string>();
  for (const register of registers) {
    for (const [id, record] of Object.entries(register.entries)) {
      // What was made or kept from one isn't another take waiting.
      if (record.s === 'pending' && !id.startsWith(LINK_RECORD)) pending.add(id);
    }
  }
  return pending.size;
}

/**
 * A finished server encode kept into the Gallery from the server's own copy (keepFinishedFilm):
 * linked, under its Gallery entry id, to the shots and logo the encode recorded (its adultRefs),
 * so its kept copy at /api/gallery/media/[id] — and every route that names the entry — is held
 * while any of them is, now or later, as GET /api/film/assemble's download is
 * (refuseHeldFilmDownload). The link is the server's own (id `keep:<entry>`): a page's push of the
 * entry can't replace it. Written to the job owner's list, the keeper's and the shared one (where
 * the shots' marks may be). Call before the copy is written. Throws AdultRegisterUnreadable,
 * writing nothing more, when a register or its links can't be read.
 */
function recordAdultKeptFilmUnreported(
  owners: readonly (string | null | undefined)[],
  entryId: string,
  refs: AdultFilmRefs
): void {
  const id = entryId.trim();
  if (!id) return;
  // The film's own shot list (adultFilmRefsOf never keeps a null).
  const film = adultFilmLink({ id, cutRecipe: { shots: refs.shots } } as Parameters<
    typeof adultFilmLink
  >[0]);
  const src = new Set(film?.src ?? []);
  if (refs.logo) for (const key of adultRefKeys({ url: refs.logo })) src.add(key);
  src.delete(`e:${id}`);
  if (src.size === 0) return;
  const link = { k: [`e:${id}`], src: [...src], t: Date.now() };
  const scopes = new Map<string, string | null | undefined>();
  for (const owner of owners) scopes.set(ownerScope(owner), owner);
  for (const owner of scopes.values()) {
    const previous = readAdultHeldRegister(owner);
    const links = withAdultDerivedLink(readAdultDerivedLinks(owner), `keep:${id}`, link);
    writeAdultDerivedLinks(owner, links);
    writeAdultHeldRegister(owner, previous, previous, links);
  }
}

/**
 * One write (oneWrite). A writer's failed read is logged and noticed, then thrown to its caller
 * (nothing written). `reads`: it writes nothing itself.
 */
function reported<A extends unknown[], R>(where: string, write: (...args: A) => R, reads = false) {
  return (...args: A): R => {
    try {
      return reads ? write(...args) : oneWrite(null, () => write(...args));
    } catch (error) {
      if (isAdultRegisterUnreadable(error)) reportAdultRegisterUnreadable(error, where);
      throw error;
    }
  };
}

/**
 * A Gallery copy kept on the server of a file no one could be traced to (held for its picture
 * check in the shared list, untraced-file-check-server.ts): linked by its entry to that file, so
 * every route that names the entry (its kept copy at /api/gallery/media/[id], a ZIP, a backup, a
 * review link) holds it while the file is held, and lets it go when the check does. Throws
 * AdultRegisterUnreadable, writing nothing, when the links or the register can't be read.
 */
function recordAdultKeptCopyUnreported(
  owner: string | null | undefined,
  entryId: string,
  source: { file: { filename?: string; subfolder?: string; type?: string }; sha256?: string | null }
): void {
  const id = entryId.trim();
  const key = adultFileKey(source.file);
  if (!id || !key) return;
  const known = readAdultDerivedLinks(owner);
  // An entry with several files keeps each one's source: held while any of them is.
  const before = known.links[`kept:${id}`]?.src ?? [];
  const src = new Set([...before, key]);
  const sha = normalizeAdultSha256(source.sha256);
  if (sha) src.add(`h:${sha}`);
  // Linked to it already: nothing to write.
  if (src.size === before.length) return;
  const links = withAdultDerivedLink(known, `kept:${id}`, {
    k: [`e:${id}`],
    src: [...src],
    t: Date.now(),
  });
  writeAdultDerivedLinks(owner, links);
  const previous = readAdultHeldRegister(owner);
  writeAdultHeldRegister(owner, previous, previous, links);
}

/**
 * The Gallery copy of a tool's result or a poster, about to be written: linked by its entry to
 * what it was made from (the address it was read from, the entry it came from), so it is held
 * while either is. The server's own link (id `made:<entry>`): saving it again only adds sources.
 * `ok`: which of the two could be told from when asked (kept-copy-server.ts judgeMadeFrom); none
 * until then. Throws AdultRegisterUnreadable, writing nothing, when the links or the register
 * can't be read.
 */
function recordAdultMadeCopyUnreported(
  owner: string | null | undefined,
  entryId: string,
  source: { url?: string; entryId?: string },
  ok: { url?: boolean; entryId?: boolean } = {}
): void {
  const id = entryId.trim();
  const own = `e:${id}`;
  const keys = adultRefKeys(source).filter(key => key !== own);
  if (!id || keys.length === 0) return;
  const known = readAdultDerivedLinks(owner);
  const before = known.links[`made:${id}`];
  const named: AdultLinkSource[] = [
    ...(source.url ? [{ a: source.url, ...(ok.url ? { ok: true as const } : {}) }] : []),
    ...(source.entryId
      ? [{ e: source.entryId, ...(ok.entryId ? { ok: true as const } : {}) }]
      : []),
  ];
  const others = (before?.from ?? []).filter(
    item => !named.some(each => each.a === item.a && each.e === item.e)
  );
  const links = withAdultDerivedLink(known, `made:${id}`, {
    k: [own],
    src: [...new Set([...(before?.src ?? []), ...keys])],
    t: Date.now(),
    from: [...others, ...named],
  });
  const previous = readAdultHeldRegister(owner);
  writeAdultDerivedLinks(owner, links);
  writeAdultHeldRegister(owner, previous, previous, links);
}

/**
 * The links of this owner's list, the shared one, and the one the operator's own work was linked in
 * before it went to the shared list (read only). Throws AdultRegisterUnreadable.
 */
function linkListsFor(owner: string | null | undefined): Map<string, AdultDerivedLinks['links']> {
  const scopes = new Map([owner, '', COMFY_OWNER_ADMIN].map(of => [ownerScope(of), of]));
  return new Map([...scopes].map(([scope, of]) => [scope, adultDerivedLinksFor(of).links]));
}
const linksFor = (owner: string | null | undefined) => [...linkListsFor(owner).values()];

/**
 * The links the server itself wrote for an entry, in this owner's list or the shared one: `kept`
 * (a copy of a file no one could be traced to), `film` (a film it kept, linked to its shots), and
 * what a tool's result or poster was `madeFrom` (null: not linked). Throws
 * AdultRegisterUnreadable.
 */
export function adultEntryLinks(
  owner: string | null | undefined,
  entryId: string
): { kept: boolean; film: boolean; madeFrom: AdultLinkSource[] | null } {
  const found = { kept: false, film: false, madeFrom: null as AdultLinkSource[] | null };
  for (const links of linksFor(owner)) {
    if (links[`kept:${entryId}`]) found.kept = true;
    if (links[`keep:${entryId}`]) found.film = true;
    const made = links[`made:${entryId}`];
    if (made) found.madeFrom = [...(found.madeFrom ?? []), ...(made.from ?? [])];
  }
  return found;
}

/**
 * What a kept copy's own link names (recordAdultKeptCopy): the keys of the files it is a copy of
 * (`f:…`) and the hashes of the bytes kept from them (`h:…`). Throws AdultRegisterUnreadable.
 */
export function adultKeptCopySources(owner: string | null | undefined, entryId: string): string[] {
  return [...new Set(linksFor(owner).flatMap(links => links[`kept:${entryId}`]?.src ?? []))];
}

/** What a file's link names (recordAdultHeldDerived), for asking about each. */
export type AdultFileSources = {
  /** Whose link it is ('' the shared one): what it names is that account's. */
  owner: string;
  /** The addresses kept with it. */
  addresses: string[];
  /** Entries it names that none of those addresses shows. */
  entries: string[];
  /** Files it names by their key alone, with where a row of the link's owner lists each now. */
  files: { key: string; address?: string }[];
  /** The content of what it was made from, where that was known. */
  hashes: ReadonlySet<string>;
};

/**
 * What the links of this owner's list and the shared one say the file at this address was made
 * from, each by itself. Throws AdultRegisterUnreadable, or when the Gallery can't be read.
 */
export function adultFileSources(
  owner: string | null | undefined,
  url: string
): AdultFileSources[] {
  const own = adultRefKeys({ url }).filter(key => key.startsWith('f:'));
  if (own.length === 0) return [];
  return listsReadFor(owner).flatMap(({ links, rows }) =>
    own.flatMap(key => links[`file:${key}`] ?? []).map(link => sourcesOfLink(rows, own, link))
  );
}

/**
 * The links of this owner's list and the shared one, each with whose Gallery its entries are in.
 * (The operator's earlier list too, as linksFor: its rows are the shared Gallery's.)
 */
const listsReadFor = (owner: string | null | undefined) =>
  [...new Set([galleryOwner(owner), '', '@admin'])].map(of => ({
    links: adultDerivedLinksFor(of).links,
    rows: of === '@admin' ? '' : of,
  }));

function sourcesOfLink(
  owner: string,
  own: readonly string[],
  link: AdultDerivedLinks['links'][string]
): AdultFileSources {
  const addresses = [...new Set((link.from ?? []).flatMap(item => item.a ?? []))];
  const covered = new Set([
    ...own,
    ...addresses.flatMap(address => adultRefKeys({ url: address })),
  ]);
  const named = link.src.filter(key => !covered.has(key));
  return {
    owner,
    addresses,
    entries: named.flatMap(key => {
      if (!key.startsWith('e:')) return [];
      const id = key.slice(2);
      // An address above shows one of its pictures: that is the one it was made from.
      const row = galleryRowById(owner, id);
      return row && adultMediaKeys(row).some(each => covered.has(each)) ? [] : [id];
    }),
    files: named
      .filter(key => key.startsWith('f:'))
      .map(key => {
        for (const { id } of rowsNamingFile(owner, key).filter(row => row.listed)) {
          const row = galleryRowById(owner, id);
          const image = row?.images?.find(each => adultFileKey(each) === key);
          if (!row || !image?.filename) continue;
          const file = new URLSearchParams({
            filename: image.filename.trim(),
            subfolder: image.subfolder?.trim() ?? '',
            type: image.type?.trim() || 'output',
          });
          const engine = `/api/${row.engineId?.trim()}/view`;
          const at = engineOfViewPath(engine) ? engine : '/api/comfyui/view';
          return { key, address: `${at}?${file}` };
        }
        return { key };
      }),
    hashes: new Set(link.src.flatMap(key => (key.startsWith('h:') ? [key.slice(2)] : []))),
  };
}

/**
 * What the server's own links say is in this film, each list's by itself, but for what its row names
 * (`row`): the link its row was saved with, and that of a film the server kept. Throws as
 * adultFileSources.
 */
export function adultFilmLinkedParts(
  owner: string | null | undefined,
  entryId: string,
  row: Parameters<typeof adultFilmLink>[0] | null
): AdultFileSources[] {
  const named = [`e:${entryId}`, ...((row && adultFilmLink(row)?.src) ?? [])];
  return listsReadFor(owner).flatMap(({ links, rows }) =>
    [links[`film:${entryId}`], links[`keep:${entryId}`]]
      .filter(link => link !== undefined)
      .map(link => sourcesOfLink(rows, named, link))
      .filter(({ entries, files }) => entries.length + files.length > 0)
  );
}

/** Of one list: which films' links name each file as the film's own; worked out once. */
const filmFilesOf = new WeakMap<AdultDerivedLinks['links'], ReadonlyMap<string, string[]>>();

/** The films of this account and of the shared Gallery that have this file as their own. May throw. */
export function adultFilmsOfFile(
  owner: string | null | undefined,
  fileKey: string
): { owner: string; id: string }[] {
  const found = new Map<string, { owner: string; id: string }>();
  for (const { links, rows } of listsReadFor(owner)) {
    let files = filmFilesOf.get(links);
    if (!files) {
      const byFile = new Map<string, string[]>();
      for (const [linkId, link] of Object.entries(links)) {
        if (!linkId.startsWith('film:')) continue;
        for (const key of link.k) {
          if (key.startsWith('f:'))
            byFile.set(key, [...(byFile.get(key) ?? []), linkId.slice('film:'.length)]);
        }
      }
      files = byFile;
      filmFilesOf.set(links, files);
    }
    const listing = rowsNamingFile(rows, fileKey).filter(row => row.film && row.listed);
    for (const id of [...listing.map(row => row.id), ...(files.get(fileKey) ?? [])])
      found.set(`${rows} ${id}`, { owner: rows, id });
  }
  return [...found.values()];
}

/** One row as stored; null: none, or it can't be read. */
function galleryRowById(
  owner: string,
  id: string
): (AdultLegacyFilmRow & { engineId?: string }) | null {
  const row = getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, id) as { json?: string } | undefined;
  try {
    return typeof row?.json === 'string'
      ? galleryRowAsRead(decodeJson<AdultLegacyFilmRow & { engineId?: string }>(row.json))
      : null;
  } catch {
    return null;
  }
}

/** The addresses a tool made the file at this address from. Throws AdultRegisterUnreadable. */
export function adultFileMadeFrom(owner: string | null | undefined, url: string): string[] {
  const keys = adultRefKeys({ url }).filter(key => key.startsWith('f:'));
  if (keys.length === 0) return [];
  return linksFor(owner).flatMap(links =>
    keys.flatMap(key => (links[`file:${key}`]?.from ?? []).flatMap(item => item.a ?? []))
  );
}

/**
 * Was this file linked (recordAdultHeldDerived) when these bytes were kept under it? False for a
 * file kept before its link was, or for other bytes since. Throws AdultRegisterUnreadable.
 */
export function adultFileLinkedFor(
  owner: string | null | undefined,
  file: { filename?: string; subfolder?: string; type?: string },
  sha256: string
): boolean {
  const key = adultFileKey(file);
  const sha = normalizeAdultSha256(sha256);
  if (!key || !sha) return false;
  return adultDerivedLinksFor(owner).links[`file:${key}`]?.src.includes(`h:${sha}`) ?? false;
}

/**
 * Was this file linked to what it was made from (recordAdultHeldDerived), in any of these owners'
 * lists or the shared one? A list that can't be read counts as no link (the caller then checks
 * the file itself). Never throws.
 */
export function adultFileLinkedInAny(
  owners: readonly (string | null | undefined)[],
  file: { filename?: string; subfolder?: string; type?: string }
): boolean {
  const key = adultFileKey(file);
  if (!key) return false;
  const scopes = new Map([...owners, ''].map(of => [ownerScope(of), of]));
  for (const of of scopes.values()) {
    try {
      if (adultDerivedLinksFor(of).links[`file:${key}`]) return true;
    } catch {
      // Unreadable: not counted as linked.
    }
  }
  return false;
}

type AdultJobSource = { url?: string; entryId?: string; sha256?: string };
type AdultJobRecord = {
  o: string;
  s: AdultJobSource[];
  t: number;
  /** Its outputs get the picture check themselves (ADULT_OWN_CHECK_KEY). */
  c?: 1;
  /** Outputs already linked (their file keys): not written again on each status read. */
  l?: string[];
};
type AdultJobSources = { v: 1; jobs: Record<string, AdultJobRecord> };
const ADULT_JOB_SOURCES_SCOPE = 'global';
/** A job's own row is kept this long after it was last written, then pruned. */
const ADULT_JOB_SOURCES_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Pruned at most this often (on a write). */
const ADULT_JOB_SOURCES_PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastJobSourcesPrune = 0;
/** The prompt ids a row may be kept under (ComfyUI's and Diffusers' uuids, the cloud engines'). */
const ADULT_JOB_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

const jobRowKey = (id: string) => `${ADULT_JOB_SOURCES_KEY}:${id}`;

/** The old shared list, read once per data folder (nothing writes it now). */
const legacyJobSources = new Map<string, AdultJobSources>();

/** The shared list jobs were kept in before each had its own row (read only). */
function readLegacyAdultJobSources(): AdultJobSources {
  const dataDir = process.env.PROMPT_DATA_DIR ?? '';
  const known = legacyJobSources.get(dataDir);
  if (known) return known;
  const read = readLegacyAdultJobSourcesRow();
  legacyJobSources.set(dataDir, read);
  return read;
}

function readLegacyAdultJobSourcesRow(): AdultJobSources {
  const row = readRowStrict(ADULT_JOB_SOURCES_SCOPE, ADULT_JOB_SOURCES_KEY);
  if (row === undefined) return { v: 1, jobs: {} };
  let raw: unknown;
  try {
    raw = typeof row.json === 'string' ? decodeJson<unknown>(row.json) : null;
  } catch (error) {
    throw new AdultRegisterUnreadable(ADULT_JOB_SOURCES_SCOPE, 'undecodable', error);
  }
  const jobs = (raw as { jobs?: unknown } | null)?.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    throw new AdultRegisterUnreadable(ADULT_JOB_SOURCES_SCOPE, 'undecodable');
  }
  return { v: 1, jobs: jobs as AdultJobSources['jobs'] };
}

/** A job's record (its own row, else the old shared list), or null. Throws when unreadable. */
function readAdultJobRecord(id: string): { job: AdultJobRecord; own: boolean } | null {
  if (ADULT_JOB_ID.test(id)) {
    const row = readRowStrict(ADULT_JOB_SOURCES_SCOPE, jobRowKey(id));
    if (row !== undefined) {
      let raw: unknown;
      try {
        raw = typeof row.json === 'string' ? decodeJson<unknown>(row.json) : null;
      } catch (error) {
        throw new AdultRegisterUnreadable(ADULT_JOB_SOURCES_SCOPE, 'undecodable', error);
      }
      const job = raw as Partial<AdultJobRecord> | null;
      if (!job || typeof job !== 'object' || !Array.isArray(job.s)) {
        throw new AdultRegisterUnreadable(ADULT_JOB_SOURCES_SCOPE, 'undecodable');
      }
      return {
        job: {
          o: typeof job.o === 'string' ? job.o : '',
          s: job.s,
          t: typeof job.t === 'number' ? job.t : 0,
          ...(job.c === 1 ? { c: 1 as const } : {}),
          ...(Array.isArray(job.l) ? { l: job.l.filter(key => typeof key === 'string') } : {}),
        },
        own: true,
      };
    }
  }
  const legacy = readLegacyAdultJobSources().jobs[id];
  return legacy && Array.isArray(legacy.s) ? { job: legacy, own: false } : null;
}

/**
 * What a job was made from, as recorded when it was queued (recordAdultJobSources); none on record:
 * empty. Throws when the record can't be read.
 */
export function adultJobSources(promptId: string): readonly AdultJobSource[] {
  return readAdultJobRecord(promptId.trim())?.job.s ?? [];
}

function pruneAdultJobSources(now: number): void {
  if (now - lastJobSourcesPrune < ADULT_JOB_SOURCES_PRUNE_EVERY_MS) return;
  lastJobSourcesPrune = now;
  try {
    getStudioDb()
      .prepare('DELETE FROM kv WHERE scope = ? AND key LIKE ? AND updated_at < ?')
      .run(ADULT_JOB_SOURCES_SCOPE, `${ADULT_JOB_SOURCES_KEY}:%`, now - ADULT_JOB_SOURCES_KEEP_MS);
  } catch (error) {
    console.warn('[adult-held] old job sources not pruned:', error);
  }
}

/**
 * A job just queued: what it is made from, kept by its prompt id until its outputs are linked
 * (linkAdultJobOutputs); `ownCheck`: its outputs also get the picture check themselves. Throws when
 * it can't be recorded: the caller then fails.
 */
function recordAdultJobSourcesUnreported(
  promptId: string,
  owner: string | null | undefined,
  sources: readonly AdultJobSource[],
  options: { ownCheck?: boolean } = {}
): void {
  const id = promptId.trim();
  if (!id || (sources.length === 0 && !options.ownCheck)) return;
  if (!ADULT_JOB_ID.test(id)) throw new Error('A job id its sources cannot be kept under.');
  const now = Date.now();
  const job: AdultJobRecord = {
    o: owner?.trim() ?? '',
    s: [...sources],
    t: now,
    ...(options.ownCheck ? { c: 1 as const } : {}),
  };
  writeKv(ADULT_JOB_SOURCES_SCOPE, jobRowKey(id), job);
  pruneAdultJobSources(now);
}

/**
 * The content hashes of a held take's pictures, read by the server (the seal route), kept with its
 * hold at once: what was made from a copy of the same bytes then follows it. The entry id and the
 * file names come from the page, so only for a hold that names that very file; a hash the hold has
 * is never replaced.
 */
function sealAdultHoldUnreported(
  owner: string | null | undefined,
  entryId: string,
  /** `first`: the take's first picture, whose hash the hold itself has. */
  pictures: readonly { file: AdultFileName; sha256: string; first: boolean }[]
): boolean {
  const previous = readAdultHeldRegister(owner);
  const hold = Object.hasOwn(previous.entries, entryId) ? previous.entries[entryId] : undefined;
  if (!hold) return false;
  const own = pictures.flatMap(({ file, sha256, first }) => {
    const key = adultFileKey(file);
    const h = normalizeAdultSha256(sha256);
    return key && h && hold.k.includes(key) ? [{ h, first }] : [];
  });
  const h = hold.h ?? own.find(each => each.first)?.h;
  // A hold has room for one hash: each further picture's is linked to the take, so what has it is
  // held exactly while the take is.
  // The first picture's too.
  let links = readAdultDerivedLinks(owner);
  const further = [...new Set(own.map(each => each.h))].filter(
    each => each !== h && !Object.hasOwn(links.links, `picture:${entryId}:${each}`)
  );
  if (h === hold.h && !further.length) return true;
  for (const each of further) {
    links = withAdultDerivedLink(links, `picture:${entryId}:${each}`, {
      k: [`h:${each}`],
      src: [`e:${entryId}`],
      t: Date.now(),
    });
  }
  if (further.length) writeAdultDerivedLinks(owner, links);
  writeAdultHeldRegister(
    owner,
    previous,
    h && !hold.h ? { v: 1, entries: { ...previous.entries, [entryId]: { ...hold, h } } } : previous,
    links
  );
  return true;
}

type AdultFileName = { filename?: string; subfolder?: string; type?: string };

/**
 * What the server read of one of a hold's files, shown to be the hold's own bytes
 * (adult/hold-reads-server.ts proveHoldReads: the only caller).
 */
export type AdultProvenRead = { fileKey: string; sha256: string };

/**
 * Links what the server read of a hold's files to the hold (adultReadLinkId). The hold itself is
 * not written. Throws when the record can't be read or written.
 */
function linkAdultFileReadsUnreported(
  owner: string | null | undefined,
  holdId: string,
  reads: readonly AdultProvenRead[]
): void {
  const previous = readAdultHeldRegister(owner);
  const hold = Object.hasOwn(previous.entries, holdId) ? previous.entries[holdId] : undefined;
  if (!hold || holdId.startsWith(LINK_RECORD)) return;
  const known = readAdultDerivedLinks(owner);
  let links = known;
  for (const { fileKey, sha256 } of reads) {
    const h = normalizeAdultSha256(sha256);
    const id = h ? adultReadLinkId(holdId, fileKey, h) : '';
    if (!h || !hold.k.includes(fileKey) || Object.hasOwn(links.links, id)) continue;
    links = withAdultDerivedLink(links, id, { k: [`h:${h}`], src: [`e:${holdId}`], t: Date.now() });
  }
  if (links === known) return;
  writeAdultDerivedLinks(owner, links);
  writeAdultHeldRegister(owner, previous, previous, links);
}

/** This output gets the picture check itself (adultFileNeedsOwnCheck). Throws when not written. */
function markAdultFileOwnCheck(fileKey: string): void {
  writeKv(ADULT_JOB_SOURCES_SCOPE, `${ADULT_OWN_CHECK_KEY}:${fileKey}`, { t: Date.now() });
}

/**
 * Does this file get the picture check itself because the job that made it loaded what the app
 * can't follow (linkAdultJobOutputs)? Never throws: an answer that can't be had is yes.
 */
export function adultFileNeedsOwnCheck(file: {
  filename?: string;
  subfolder?: string;
  type?: string;
}): boolean {
  const key = adultFileKey(file);
  return key ? adultFileKeyNeedsOwnCheck(key) : false;
}
export function adultFileKeyNeedsOwnCheck(fileKey: string): boolean {
  try {
    return kvKeyExists(ADULT_JOB_SOURCES_SCOPE, `${ADULT_OWN_CHECK_KEY}:${fileKey}`);
  } catch {
    return true;
  }
}

/** A file that only the full check lets go: one shared row per file, `adult-full-check:<file key>`. */
export const ADULT_FULL_CHECK_KEY = 'adult-full-check';

/**
 * Another content is about to take the place of one of the app's own kept files (`key`:
 * kept-file-marks-server.ts): that gets a check of its own, `full` the full one. Written before the
 * file is. Throws when it can't be: the file then stays as it was.
 */
export const markKeptFileContent = reported(
  'a kept file',
  (owner: string | null | undefined, key: string, full: boolean): void => {
    try {
      if (full) markFileKeyFullCheck(key);
      markAdultFileOwnCheck(key);
    } catch (error) {
      throw new AdultRegisterUnreadable(ownerScope(owner), 'query-failed', error);
    }
  }
);

/** When these files were marked for a check of their own, each mark. Throws when it can't be read. */
export function fileCheckMarksAt(keys: readonly string[]): string {
  const asked = getStudioDb().prepare('SELECT json FROM kv WHERE scope = ? AND key = ?');
  return keys
    .flatMap(key => [ADULT_OWN_CHECK_KEY, ADULT_FULL_CHECK_KEY].map(kind => `${kind}:${key}`))
    .map(key => (asked.get(ADULT_JOB_SOURCES_SCOPE, key) as { json: string } | undefined)?.json)
    .join('|');
}

/** This file gets the full check, not the picture read alone. Throws when not written. */
export function markAdultFileFullCheck(file: AdultFileName): void {
  const key = adultFileKey(file);
  if (!key) throw new Error('A file to check must have a name.');
  markFileKeyFullCheck(key);
}
function markFileKeyFullCheck(key: string): void {
  writeKv(ADULT_JOB_SOURCES_SCOPE, `${ADULT_FULL_CHECK_KEY}:${key}`, { t: Date.now() });
}

/**
 * What takes about to leave the Gallery ask for, written in that same write: these files get the full check
 * from now on, and each take stays linked to the files it listed. Throws when it can't be written:
 * the takes then stay.
 */
export const keepNeedsOfGoing = reported(
  'a deleted take',
  (
    owner: string | null | undefined,
    needs: readonly { entryId: string; files: readonly string[]; marks: readonly string[] }[]
  ): void => {
    if (needs.length === 0) return;
    oneWrite(owner, () => {
      try {
        for (const key of new Set(needs.flatMap(need => need.marks))) markFileKeyFullCheck(key);
      } catch (error) {
        throw new AdultRegisterUnreadable(ownerScope(owner), 'query-failed', error);
      }
      const known = readAdultDerivedLinks(owner);
      const added: AdultDerivedLinks['links'] = {};
      for (const { entryId, files } of needs) {
        const before = known.links[`kept:${entryId}`]?.src ?? [];
        const src = [...new Set([...before, ...files])];
        if (src.length > before.length)
          added[`kept:${entryId}`] = { k: [`e:${entryId}`], src, t: Date.now() };
      }
      if (Object.keys(added).length === 0) return;
      const links: AdultDerivedLinks = { v: 1, links: { ...known.links, ...added } };
      writeAdultDerivedLinks(owner, links);
      const previous = readAdultHeldRegister(owner);
      writeAdultHeldRegister(owner, previous, previous, links);
    });
  }
);

/** Never throws: an answer that can't be had is yes. */
export function adultFileKeyNeedsFullCheck(fileKey: string): boolean {
  try {
    return kvKeyExists(ADULT_JOB_SOURCES_SCOPE, `${ADULT_FULL_CHECK_KEY}:${fileKey}`);
  } catch {
    noteNotRead();
    return true;
  }
}

export function adultFileNeedsFullCheck(file: AdultFileName): boolean {
  const key = adultFileKey(file);
  return key ? adultFileKeyNeedsFullCheck(key) : false;
}

/**
 * A job's outputs, now known: each marked for its own check when the job needs it, then linked to
 * what the job was made from (recordAdultJobSources), under the owner it was queued for — before
 * the outputs are recorded as the owner's. False: nothing was recorded for the job (a tool's
 * result is then checked by its name). Throws when the record can't be read or the link written.
 */
function linkAdultJobOutputsUnreported(
  promptId: string,
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): boolean {
  const id = promptId.trim();
  if (!id) return false;
  const found = readAdultJobRecord(id);
  if (!found) return false;
  const { job } = found;
  const linked = new Set(job.l ?? []);
  const fresh = outputs.filter(output => {
    const key = adultFileKey(output);
    return key ? !linked.has(key) : false;
  });
  if (fresh.length === 0) return true;
  if (job.c === 1) for (const output of fresh) markAdultFileOwnCheck(adultFileKey(output)!);
  if (job.s.length > 0) {
    const addresses = job.s.flatMap(each => (each.url ? [each.url] : []));
    recordAdultHeldDerivedUnreported(job.o || null, job.s, fresh, addresses);
  }
  if (found.own) {
    for (const output of fresh) linked.add(adultFileKey(output)!);
    writeKv(ADULT_JOB_SOURCES_SCOPE, jobRowKey(id), { ...job, l: [...linked] });
  }
  return true;
}

export const recordAdultJobSources = reported('a tool job', recordAdultJobSourcesUnreported);
export const linkAdultJobOutputs = reported("a tool job's result", linkAdultJobOutputsUnreported);

export const linkAdultFileReads = reported('what was read of a hold', linkAdultFileReadsUnreported);
export const sealAdultHold = reported('the seal of a hold', sealAdultHoldUnreported);
const writeAdultKeptCopy = reported('a kept copy', recordAdultKeptCopyUnreported);
/**
 * Links a kept copy to its file. Linked to it already, by the list as it is now: nothing to write,
 * so the list isn't read again for it (a ZIP asks about thousands).
 */
export function recordAdultKeptCopy(
  ...asked: Parameters<typeof recordAdultKeptCopyUnreported>
): void {
  if (!keptCopyIsLinked(...asked)) writeAdultKeptCopy(...asked);
}
function keptCopyIsLinked(
  ...[owner, entryId, { file, sha256 }]: Parameters<typeof recordAdultKeptCopyUnreported>
): boolean {
  try {
    const src = adultDerivedLinksFor(owner).links[`kept:${entryId.trim()}`]?.src;
    const key = adultFileKey(file);
    const sha = normalizeAdultSha256(sha256);
    return Boolean(key && src?.includes(key) && (!sha || src.includes(`h:${sha}`)));
  } catch {
    // The write reads it again, and says what is wrong.
    return false;
  }
}
export const recordAdultMadeCopy = reported('a saved result', recordAdultMadeCopyUnreported);
export const recordAdultHeldDerived = reported(
  'media made from a picture',
  recordAdultHeldDerivedUnreported
);
export const recordAdultHeldClip = reported("a server run's clip", recordAdultHeldClipUnreported);
export const recordAdultKeptFilm = reported('a kept film', recordAdultKeptFilmUnreported);

/**
 * Before the server makes media from a picture (a master cut): can its record be read and
 * written? Throws AdultRegisterUnreadable (logged and noticed) when the owner's register, the
 * shared one, or the owner's links can't be read — then nothing is made.
 */
export const assertAdultRecordReadable = reported(
  'media about to be made from a picture',
  (owner: string | null | undefined): void => {
    adultHeldIndexForUser(owner);
    readAdultDerivedLinks(owner);
  },
  true
);
