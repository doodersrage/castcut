/**
 * The server's list of takes that may not leave the app (adult-check.ts AdultHeldRegister): kept
 * per owner in kv under a key no storage namespace reaches, so a page can neither read nor
 * overwrite it. Holds keys only — entry ids, job ids and file fingerprints — never a prompt, a
 * file name or a picture. Written by every gallery push (upsertGalleryEntries); read by every
 * route that sends media out.
 */

import {
  ADULT_ANCESTOR_DEPTH,
  LINK_RECORD,
  SERVER_RECORD_PREFIXES,
  adultEntryHoldId,
  ADULT_REGISTER_UNREADABLE,
  adultFileKey,
  adultFilmLink,
  adultHeldIndex,
  adultHoldAllIndex,
  adultLegacyFilmKind,
  adultLegacyFilmRegister,
  adultMediaKeys,
  adultPictureCheckRecordId,
  adultRefKeys,
  adultServerClipRecordId,
  emptyAdultHeldRegister,
  nextAdultHeldRegisterWithAsks,
  normalizeAdultDerivedLinks,
  normalizeAdultHeldRegister,
  normalizeAdultSha256,
  withAdultDerivedEntryKeys,
  withAdultDerivedLink,
  withAdultDerivedLinks,
  type AdultDerivedLinks,
  type AdultLinkSource,
  type AdultFilmRefs,
  type AdultHeldIndex,
  type AdultHeldMark,
  type AdultHeldRegister,
  type AdultLegacyFilmRow,
  type AdultMarked,
  type AdultMediaRef,
  type AdultReleaseAsk,
  ADULT_HELD_REGISTER_MAX,
  adultParentLookup,
} from '@/lib/gallery/adult-check';
import { kvKeyExists, kvScopeForUser, writeKv } from './kv';
import { addServerNotice } from './server-notices';
import {
  decodeJson,
  getStudioDb,
  inStudioWrite,
  studioDbInTransaction,
  studioDbStamp,
} from './studio-db';
import {
  entryConfirmed,
  jobGraphRating,
  serverVerdictGeneration,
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
  if (unreadableReads === 1 || unreadableReads % 100 === 0 || reason !== lastLoggedReason) {
    lastLoggedReason = reason;
    console.error(`[adult-held] ${reason} — ${unreadableReads} failed reads so far (${where})`);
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
const legacyCache = new Map<string, { generation: number; register: AdultHeldRegister }>();

/** The Gallery rows changed (a push, a removal): what is held as "could not check" is redone. */
export function noteGalleryRowsChanged(): void {
  galleryGeneration += 1;
  allOwners = null;
}

function galleryRows(owner: string): AdultLegacyFilmRow[] {
  const rows = getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ?')
    .all(owner) as Array<{ json?: string }>;
  const entries: AdultLegacyFilmRow[] = [];
  for (const row of rows) {
    if (typeof row.json !== 'string') continue;
    try {
      const entry = decodeJson<AdultLegacyFilmRow>(row.json);
      if (entry?.id) entries.push(entry);
    } catch {
      // An unreadable row is not a film this rule can judge; its own exits refuse it by its stub.
    }
  }
  return entries;
}

const namedFilesCache = new Map<string, { generation: number; keys: ReadonlySet<string> }>();

/**
 * Does a Gallery row of one of these owners (or a shared one) name this file as a picture of its
 * own? Worked out again after any Gallery change. A row that can't be read, or a held one (a stub
 * with no file names), names nothing. Throws when the rows can't be read.
 */
export function galleryRowNamesFile(
  owners: readonly (string | null | undefined)[],
  fileKey: string
): boolean {
  const scopes = new Set(
    [...owners, ''].map(of => (of?.trim() === '_global' ? '' : (of?.trim() ?? '')))
  );
  for (const owner of scopes) {
    const cacheId = `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${owner}`;
    let known = namedFilesCache.get(cacheId);
    const generation = galleryRowsGeneration();
    if (!known || known.generation !== generation) {
      const keys = new Set<string>();
      for (const row of galleryRows(owner)) {
        for (const key of adultMediaKeys(row as Parameters<typeof adultMediaKeys>[0]))
          keys.add(key);
      }
      known = { generation, keys };
      if (!studioDbInTransaction()) namedFilesCache.set(cacheId, known);
    }
    if (known.keys.has(fileKey)) return true;
  }
  return false;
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
  let generation: number;
  let register: AdultHeldRegister;
  try {
    generation = galleryRowsGeneration();
    const known = legacyCache.get(key);
    if (known && known.generation === generation) return known.register;
    if (failNextLegacyRead) {
      failNextLegacyRead = false;
      throw new Error('test: the read failed');
    }
    const own = galleryRows(rowOwner);
    const films = own.filter(entry => adultLegacyFilmKind(entry) !== null);
    if (films.length === 0) {
      register = emptyAdultHeldRegister();
    } else {
      const present = rowOwner ? [...own, ...galleryRows('')] : own;
      const jobs = submittedJobIds();
      register = adultLegacyFilmRegister(films, present, Date.now(), id => jobs.has(id));
    }
  } catch (error) {
    throw new AdultRegisterUnreadable(ownerScope(rowOwner), 'query-failed', error);
  }
  if (!studioDbInTransaction()) legacyCache.set(key, { generation, register });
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
 * (no `gate:e:` marker: server-verdict-server.ts), and what was made from them (parent chain and
 * shots), as pending records — computed from the server's own rows, cached per Gallery change and
 * verdict write, never stored. Rows that can't be read throw AdultRegisterUnreadable.
 */
export function adultUnconfirmedPassRegisterFor(
  owner: string | null | undefined
): AdultHeldRegister {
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
        .filter(row => row.adultCheck?.state === 'passed' && !row.adultCheck.inherited)
        // The server's own marker: its release step confirmed the entry, on bytes it read.
        .filter(row => !entryConfirmed(rowOwner, row.id!))
        .map(row => row.id!)
    );
    if (roots.size > 0) {
      const parentOf = adultParentLookup(rows);
      const rootsOf = (row: AdultLegacyFilmRow): string[] => {
        const found = new Set<string>();
        const seen = new Set<string>();
        const walk = (id: string | undefined, depth: number) => {
          const trimmedId = id?.trim();
          if (!trimmedId || seen.has(trimmedId) || depth > 32) return;
          seen.add(trimmedId);
          if (roots.has(trimmedId)) found.add(trimmedId);
          const node = parentOf(trimmedId);
          if (!node) return;
          walk(node.parentGalleryEntryId, depth + 1);
          for (const shot of node.cutRecipe?.shots ?? []) walk(shot?.entryId, depth + 1);
        };
        walk(row.id, 0);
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
  // An entry the legacy film hold already names keeps that hold and its reason (re-stitch, cut
  // again): the unconfirmed-pass hold is for the rest.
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
    if (state === 'pending' && entryConfirmed(rowOwner, entry.id)) continue;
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
  const held = Object.entries(register.entries);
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
  rows: Array<{ scope: string; json?: unknown }>;
  index: AdultHeldIndex;
} | null = null;

export function adultHeldIndexAllOwners(): AdultHeldIndex {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  const stamp = stampOf('*');
  let generation: number;
  let verdicts: number;
  let rows: Array<{ scope: string; json?: unknown }>;
  try {
    generation = galleryRowsGeneration();
    verdicts = serverVerdictGeneration();
    const known =
      allOwners?.dir === dir &&
      allOwners.generation === generation &&
      allOwners.verdicts === verdicts
        ? allOwners
        : null;
    if (known?.stamp === stamp) return known.index;
    rows = getStudioDb()
      .prepare('SELECT scope, json FROM kv WHERE key = ? ORDER BY scope')
      .all(ADULT_HELD_KEY) as Array<{ scope: string; json?: unknown }>;
    if (
      known &&
      known.rows.length === rows.length &&
      rows.every((row, at) => {
        const before = known.rows[at]!;
        return before.scope === row.scope && before.json === row.json;
      })
    ) {
      if (!studioDbInTransaction()) known.stamp = stamp;
      return known.index;
    }
  } catch (error) {
    throw new AdultRegisterUnreadable('*', 'query-failed', error);
  }
  const owned: Array<{ owner: string; register: AdultHeldRegister }> = [];
  const unreadable: string[] = [];
  for (const row of rows) {
    try {
      owned.push({ owner: row.scope, register: decodeAdultHeldRow(row.scope, row.json) });
    } catch (error) {
      // That owner's list can't be read: everything is held for them ('pending': theirs to use
      // in the app, nobody else's).
      unreadable.push(row.scope);
      reportAdultRegisterUnreadable(error, "every owner's register");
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
  for (const { owner } of galleryOwners) {
    try {
      const register = adultComputedRegisterFor(owner);
      if (Object.keys(register.entries).length) {
        owned.push({ owner: ownerScope(owner), register });
      }
    } catch (error) {
      unreadable.push(ownerScope(owner));
      reportAdultRegisterUnreadable(error, "every owner's films");
    }
  }
  const base = adultHeldIndex(...owned);
  if (unreadable.length > 0) return adultHoldAllIndex(unreadable, base);
  if (!studioDbInTransaction()) {
    allOwners = { dir, generation, verdicts, stamp, rows, index: base };
  }
  return base;
}

/** What the other lists say of one reference (adultHeldElsewhere). */
export type AdultHeldElsewhere = {
  /** It names the take itself. */
  entry: boolean;
  /** The files it names by key only: their bytes say whether they are meant. */
  files: Set<string>;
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
  const mine = ownerScope(userId);
  const sources = new Map<string, AdultDerivedLinks['links'][string][]>();
  for (const links of linksFor(userId)) {
    for (const link of Object.values(links)) {
      for (const key of link.k) sources.set(key, [...(sources.get(key) ?? []), link]);
    }
  }
  return ref => {
    const found: AdultHeldElsewhere = {
      entry: false,
      files: new Set(),
      addresses: [],
      records: [],
    };
    const seen = new Set<string>();
    let keys = adultRefKeys(ref);
    for (let depth = 0; keys.length > 0 && depth <= ADULT_ANCESTOR_DEPTH; depth += 1) {
      const next: string[] = [];
      for (const key of keys) {
        if (seen.has(key)) continue;
        seen.add(key);
        for (const mark of marksOf(key)) {
          if (mark.owner === undefined || mark.owner === mine || mark.owner === 'global') continue;
          if (mark.state === 'passed') continue;
          if (key.startsWith('f:')) found.files.add(key);
          else found.entry = true;
          const owner = mark.owner.replace(/^user:/, '');
          found.records.push({ owner, id: mark.id, state: mark.state });
        }
        for (const link of sources.get(key) ?? []) {
          next.push(...link.src);
          for (const source of link.from ?? []) if (source.a) found.addresses.push(source.a);
        }
      }
      keys = next;
    }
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
  const row = readRowStrict(scope, ADULT_LINKS_KEY);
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

/** Write `next` (its links applied) when it differs from what was read. Only inside oneWrite. */
function writeAdultHeldRegister(
  owner: string | null | undefined,
  previous: AdultHeldRegister,
  next: AdultHeldRegister,
  links: AdultDerivedLinks = readAdultDerivedLinks(owner)
): AdultHeldRegister {
  const linked = withAdultDerivedLinks(next, links);
  if (JSON.stringify(linked.entries) === JSON.stringify(previous.entries)) return previous;
  // Memory reads the row again once it is committed (readAdultHeldRegister).
  writeKv(ownerScope(owner), ADULT_HELD_KEY, linked);
  return linked;
}

/**
 * After a gallery push by `owner`: record what may not leave, take off what now may. A kept film
 * pushed is linked to its shots (adultFilmLink): held whenever one of them is — a shot held after
 * the film was cut too — on every route that asks the register. Throws AdultRegisterUnreadable,
 * writing nothing, when the register or its links can't be read (the caller says so).
 */
function recordAdultHeldPushUnreported(
  owner: string | null | undefined,
  pushed: readonly AdultMarked[]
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
  if (linksChanged) writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
  writeAdultHeldRegister(owner, previous, next, links);
  return asks;
}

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
 * about only once all of it is stored. A failed read is logged and noticed after the undo.
 */
export function withAdultHeldPush<T>(
  owner: string | null | undefined,
  write: (record: (pushed: readonly AdultMarked[]) => void) => T
): T {
  const asks: AdultReleaseAsk[] = [];
  const result = reported('a gallery push', () =>
    write(pushed => void asks.push(...recordAdultHeldPushUnreported(owner, pushed)))
  )();
  // The page asked for these to be lifted: only the server's release step decides.
  if (asks.length > 0) {
    const who = owner?.trim() === '_global' ? '' : (owner?.trim() ?? '');
    if (releaseAsked) releaseAsked(who, asks);
    else {
      void import('@/lib/adult/adult-release-server')
        .then(release => release.queueAdultReleases(who, asks))
        .catch(error => console.error('[adult-held] release asks not queued:', error));
    }
  }
  return result;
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
  if (/^(untraced|picture-check|link|film|legacy|unconfirmed):/.test(recordId)) return;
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
          ...(record.p ? { p: record.p } : {}),
          ...(record.h && !old?.h ? { h: record.h } : {}),
          k: [...new Set([...(old?.k ?? []), ...record.k])],
          s: 'withheld',
          t: Date.now(),
        },
      },
    };
    writeAdultHeldRegister(owner, previous, next);
  });
}

/**
 * What a user may not send out: their own list and the shared one (a gallery pushed with sign-in
 * off, which a signed-in user's gallery also shows). Throws AdultRegisterUnreadable when either
 * can't be read (adult-held-server.ts adultHeldIndexFor holds everything then).
 */
const indexes = new WeakMap<AdultHeldRegister, WeakMap<AdultHeldRegister, AdultHeldIndex>>();

const withLegacy = new WeakMap<AdultHeldIndex, WeakMap<AdultHeldRegister, AdultHeldIndex>>();

export function adultHeldIndexForUser(userId: string | null | undefined): AdultHeldIndex {
  const own = readAdultHeldRegister(userId);
  const trimmed = userId?.trim() ?? '';
  const sharedOnly = !trimmed || trimmed === '_global';
  const shared = sharedOnly ? own : readAdultHeldRegister('');
  let byShared = indexes.get(own);
  if (!byShared) {
    byShared = new WeakMap();
    indexes.set(own, byShared);
  }
  let index = byShared.get(shared);
  if (!index) {
    index = shared === own ? adultHeldIndex(own) : adultHeldIndex(own, shared);
    byShared.set(shared, index);
  }
  // This user's links (media made from a source: a Continue last frame, a master cut, a kept
  // copy) followed into the shared list as well: a source held only there — a file no one could
  // be traced to, waiting for its picture check — holds what was made from it, and lets it go
  // when it is let go. (Their own list's links are applied when it is written.)
  const crossed =
    !sharedOnly && Object.keys(shared.entries).length > 0
      ? linksAcrossShared(userId, own, shared)
      : null;
  if (crossed) index = adultHeldIndex(own, shared, crossed);
  // Films the server can't check from their clips ("could not check"): this owner's, and the
  // shared ones a signed-in user's gallery also shows. Rows that can't be read throw
  // AdultRegisterUnreadable, as an unreadable register does (adultHeldIndexFor holds everything).
  // And old page passes the server never confirmed (adultUnconfirmedPassRegisterFor).
  const legacyOwn = adultComputedRegisterFor(userId);
  const legacyShared = sharedOnly ? emptyAdultHeldRegister() : adultComputedRegisterFor('');
  const legacyCount =
    Object.keys(legacyOwn.entries).length + Object.keys(legacyShared.entries).length;
  if (legacyCount === 0) return index;
  const legacy: AdultHeldRegister = {
    v: 1,
    entries: { ...legacyShared.entries, ...legacyOwn.entries },
  };
  let byLegacy = withLegacy.get(index);
  if (!byLegacy) {
    byLegacy = new WeakMap();
    withLegacy.set(index, byLegacy);
  }
  // Worked out again together after any Gallery change: this owner's register stands for both.
  const cachedKey = legacyOwn;
  let combined = byLegacy.get(cachedKey);
  if (!combined) {
    combined =
      shared === own
        ? adultHeldIndex(own, legacy)
        : adultHeldIndex(own, shared, legacy, ...(crossed ? [crossed] : []));
    byLegacy.set(cachedKey, combined);
  }
  return combined;
}

/**
 * A signed-in user's links resolved against their list and the shared one together: the link
 * records that hold something only because of a shared hold, or null when there are none.
 * Throws AdultRegisterUnreadable when the links can't be read (as the registers do).
 */
function linksAcrossShared(
  userId: string | null | undefined,
  own: AdultHeldRegister,
  shared: AdultHeldRegister
): AdultHeldRegister | null {
  const links = readAdultDerivedLinks(userId);
  if (Object.keys(links.links).length === 0) return null;
  const both: AdultHeldRegister = { v: 1, entries: { ...shared.entries, ...own.entries } };
  const linked = withAdultDerivedLinks(both, links);
  const entries: AdultHeldRegister['entries'] = {};
  for (const [id, record] of Object.entries(linked.entries)) {
    if (id.startsWith('link:') && !(id in own.entries)) entries[`shared-${id}`] = record;
  }
  return Object.keys(entries).length ? { v: 1, entries } : null;
}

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
  const keys = outputs.map(output => adultFileKey(output)).filter((key): key is string => !!key);
  if (src.length === 0 || keys.length === 0) return heldBy?.state ?? null;
  let links = readAdultDerivedLinks(owner);
  const now = Date.now();
  const addresses = [...new Set(typeof address === 'string' ? [address] : (address ?? []))].filter(
    each => each && !each.startsWith('data:')
  );
  const from = addresses.length ? { from: addresses.map(a => ({ a })) } : {};
  for (const key of keys)
    links = withAdultDerivedLink(links, `file:${key}`, { k: [key], src, t: now, ...from });
  writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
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
    writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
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
  writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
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
  writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
  writeAdultHeldRegister(owner, previous, previous, links);
}

/** The links of this owner's list and the shared one. Throws AdultRegisterUnreadable. */
function linksFor(owner: string | null | undefined): AdultDerivedLinks['links'][] {
  const scopes = new Map([owner, ''].map(of => [ownerScope(of), of]));
  return [...scopes.values()].map(of => readAdultDerivedLinks(of).links);
}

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
  return readAdultDerivedLinks(owner).links[`file:${key}`]?.src.includes(`h:${sha}`) ?? false;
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
      if (readAdultDerivedLinks(of).links[`file:${key}`]) return true;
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
  let links = readAdultDerivedLinks(owner);
  const further = [...new Set(own.flatMap(each => (each.first ? [] : [each.h])))].filter(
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
  if (further.length) writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
  writeAdultHeldRegister(
    owner,
    previous,
    h && !hold.h ? { v: 1, entries: { ...previous.entries, [entryId]: { ...hold, h } } } : previous,
    links
  );
  return true;
}

type AdultFileName = { filename?: string; subfolder?: string; type?: string };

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
  if (!key) return false;
  try {
    return kvKeyExists(ADULT_JOB_SOURCES_SCOPE, `${ADULT_OWN_CHECK_KEY}:${key}`);
  } catch {
    return true;
  }
}

/** A file that only the full check lets go: one shared row per file, `adult-full-check:<file key>`. */
export const ADULT_FULL_CHECK_KEY = 'adult-full-check';

/** This file gets the full check, not the picture read alone. Throws when not written. */
export function markAdultFileFullCheck(file: AdultFileName): void {
  const key = adultFileKey(file);
  if (!key) throw new Error('A file to check must have a name.');
  writeKv(ADULT_JOB_SOURCES_SCOPE, `${ADULT_FULL_CHECK_KEY}:${key}`, { t: Date.now() });
}

/** Never throws: an answer that can't be had is yes. */
export function adultFileKeyNeedsFullCheck(fileKey: string): boolean {
  try {
    return kvKeyExists(ADULT_JOB_SOURCES_SCOPE, `${ADULT_FULL_CHECK_KEY}:${fileKey}`);
  } catch {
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

export const sealAdultHold = reported('the seal of a hold', sealAdultHoldUnreported);
export const recordAdultKeptCopy = reported('a kept copy', recordAdultKeptCopyUnreported);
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
