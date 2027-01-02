/**
 * Server: a picture or clip gets the check of what it was made from, through every step, with the
 * same questions. Worked out from the links the server recorded and from the parent a Gallery row
 * names, which can only add to the check. Read only; nothing is stored.
 */

import { getStudioDb, decodeJson, studioDbInTransaction } from '../sqlite/studio-db';
import { otherVersionsOf, versionsOf } from '../sqlite/picture-versions';
import {
  checkChangesSince,
  linksRevision,
  needsRevision,
  notRead,
  whileWorkedOut,
  type CheckChange,
} from '../sqlite/db-changes';
import {
  adultLegacyFilmKind,
  adultMediaKeys,
  adultRefKeys,
  adultShotRefs,
  normalizeAdultDerivedLinks,
  onlyWaitsForPictureRead,
  type AdultDerivedLink,
  type AdultShotLike,
  galleryRowAsRead,
} from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { ownSaveMadeOf } from '../gallery/own-saves';
import {
  ADULT_LINKS_KEY,
  adultFileKeyNeedsFullCheck,
  galleryRowsListing,
  galleryRowsOnFullCheck,
} from '../sqlite/adult-held';
import {
  comfyFileOwnersByKey,
  ensureComfyOwnerBackfill,
  readComfyInputSha,
} from '../sqlite/comfy-file-owners';
import { adultCheckSignals } from './adult-check-needed';
import { entryMarkKey } from './kept-file-marks-server';
import {
  gateKeptKey,
  gateKeyOf,
  gateVerdictCovers,
  readFileJobIds,
  readGateVerdict,
  sceneMustStayClothed,
  stillQuestionsFor,
  ordinaryNotAdult,
  waitStands,
  type GateVerdict,
} from './server-verdict-server';

/** What the server itself knows of one file, or one job: does it ask for the full check? */
export type OwnNeeds = { file: (fileKey: string) => boolean; job: (promptId: string) => boolean };

/** `bare`: with the skin question; null: neither a job nor a source of it says. */
type Need = { full: boolean; bare: boolean | null };
/** There was a source, and what it was can't be told. */
const UNTOLD: Need = { full: true, bare: null };
const asksSkin = (need: Need) => need.bare !== false;
/** Do these sources give the skin question? With some that need the full check: only those say. */
function skinFrom(needs: readonly Need[]): boolean {
  const needing = needs.filter(need => need.full);
  return (needing.length > 0 ? needing : needs).some(asksSkin);
}

type Link = { of: string; link: AdultDerivedLink };
type Links = { byId: ReadonlyMap<string, readonly Link[]>; unread: ReadonlySet<string> };
let lastLinks: { revision: string; rows: string[]; links: Links } | null = null;

/** Is the stored link missing anything that reading it leaves out? */
function readInFull(stored: unknown, link: AdultDerivedLink | undefined): boolean {
  const src = (stored as { src?: unknown } | null)?.src;
  return !!link && Array.isArray(src) && new Set(src).size === link.src.length;
}

/** Everyone's links, by their id, and the ids of those that don't read in full. May throw. */
function everyLink(): Links {
  const revision = linksRevision();
  if (lastLinks?.revision === revision) return lastLinks.links;
  const stored = getStudioDb()
    .prepare('SELECT scope, json FROM kv WHERE key = ? ORDER BY scope')
    .all(ADULT_LINKS_KEY) as { scope: string; json: string }[];
  const rows = stored.flatMap(row => [row.scope, row.json]);
  if (lastLinks?.rows.length === rows.length && lastLinks.rows.every((r, i) => r === rows[i])) {
    if (!studioDbInTransaction()) lastLinks.revision = revision;
    return lastLinks.links;
  }
  const byId = new Map<string, Link[]>();
  const unread = new Set<string>();
  for (const { scope, json } of stored) {
    const raw = decodeJson<{ links?: unknown } | null>(json);
    if (!raw?.links || typeof raw.links !== 'object' || Array.isArray(raw.links)) {
      throw new Error('a list of links could not be read');
    }
    const read = normalizeAdultDerivedLinks(raw).links;
    for (const [id, each] of Object.entries(raw.links)) {
      const link = read[id];
      if (!readInFull(each, link)) unread.add(id);
      else byId.set(id, [...(byId.get(id) ?? []), { of: scope, link: link! }]);
    }
  }
  const links = { byId, unread };
  if (!studioDbInTransaction()) lastLinks = { revision, rows, links };
  return links;
}

type Row = ComfyGalleryEntry & { adultMediaKeys?: string[] };
const isFilm = (row: Row) =>
  ownSaveMadeOf(row) === 'shots' ||
  (row.cutRecipe?.shots?.length ?? 0) > 0 ||
  adultLegacyFilmKind(row) !== null;

/** More steps than any chain has: what is left can't be told. */
const STEPS_MAX = 5_000;

type FileNeed = { above: SourcesNeed; bare: boolean | null; bySources: boolean };
/** A file's own name in a check row's key; null: a name no walk looks for. */
const fileOfCheck = (key: string) => /^(?:gate:)?(f:[0-9a-f]{16})$/.exec(key)?.[1] ?? null;

/** One walk over what files and entries were made from. */
class Walk {
  private readonly links = everyLink();
  private readonly known = new Map<string, Need | null>();
  private readonly files = new Map<string, FileNeed>();
  private readonly copies = new Map<string, SourcesNeed>();
  /** What was looked up in the check rows: the contents of these files, the names of these contents. */
  private readonly contentsOf = new Map<string, Set<string>>();
  private readonly namesOf = new Map<string, Set<string>>();
  private readonly open = new Set<string>();
  /** The open nodes a loop came back to. */
  private readonly loops = new Set<string>();
  private owners: string[] | null = null;
  /** Counted for each ask. */
  steps = 0;

  constructor(private readonly own: OwnNeeds) {}

  get size(): number {
    return this.known.size + this.files.size + this.copies.size;
  }

  /**
   * Could a check row written or taken off since change what was looked up in them? A row written
   * over with the same content (the answer changed) is no change here.
   */
  changedBy(changes: readonly CheckChange[]): boolean {
    const last = new Map(changes.map(change => [`${change.key} ${change.sha256}`, change]));
    return [...last.values()].some(({ key, sha256, gone }) => {
      const file = fileOfCheck(key);
      if (!file) return false;
      const contents = this.contentsOf.get(file);
      const names = this.namesOf.get(sha256);
      if (gone) return contents !== undefined || names !== undefined;
      return (contents && !contents.has(sha256)) || (names && !names.has(file)) || false;
    });
  }

  /** Is this the content the file has on record, and the only one? `now`: what it was read as. */
  private isOwnContent(fileKey: string, hashes: readonly string[], now?: string): boolean {
    if (now) return hashes.every(hash => hash === now);
    let read = this.contentsOf.get(fileKey);
    if (!read) {
      const rows = getStudioDb()
        .prepare('SELECT DISTINCT sha256 FROM comfy_file_checks WHERE file_key IN (?, ?)')
        .all(fileKey, gateKeyOf(fileKey)) as { sha256: string }[];
      read = new Set(rows.map(row => row.sha256));
      this.contentsOf.set(fileKey, read);
    }
    const written = readComfyInputSha(fileKey);
    const own = new Set([...read, ...(written ? [written] : [])]);
    return own.size === 1 && hashes.every(hash => own.has(hash));
  }

  /** The Gallery rows with this id, any account's. (By account: the table's key starts with it.) */
  rowsOf(entryId: string): { owner: string; row: Row }[] {
    const db = getStudioDb();
    this.owners ??= (
      db.prepare('SELECT DISTINCT owner FROM gallery_entries').all() as { owner: string }[]
    ).map(({ owner }) => owner);
    const at = db.prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?');
    return this.owners.flatMap(owner => {
      const found = at.get(owner, entryId) as { json: string } | undefined;
      return found ? [{ owner, row: galleryRowAsRead(decodeJson<Row>(found.json)) }] : [];
    });
  }

  /** A node once. In a loop: null there, and not kept until the loop is behind. */
  private once(key: string, work: () => Need | null): Need | null {
    const known = this.known.get(key);
    if (known !== undefined) return known;
    if (this.open.has(key)) {
      this.loops.add(key);
      return null;
    }
    this.steps += 1;
    if (this.steps > STEPS_MAX) return UNTOLD;
    this.open.add(key);
    let need: Need | null;
    try {
      need = work();
    } finally {
      this.open.delete(key);
      this.loops.delete(key);
    }
    if (this.loops.size === 0) this.known.set(key, need);
    return need;
  }

  /** What these links name. `self`: the names of what they are about. */
  private linked(id: string, self: readonly string[], ownContent?: (h: string[]) => boolean) {
    const needs: Need[] = this.links.unread.has(id) ? [UNTOLD] : [];
    for (const { link } of this.links.byId.get(id) ?? []) {
      const named = link.src.filter(key => !self.includes(key));
      const sources = named.filter(key => !key.startsWith('h:'));
      if (sources.length === 0) {
        const hashes = named.map(key => key.slice(2));
        if (hashes.length === 0 || ownContent?.(hashes)) continue;
        // Its own name with another content names a source.
        if (link.src.length > named.length) needs.push(UNTOLD);
        // Named by its content alone: as the files with that content on record.
        else needs.push(...hashes.flatMap(hash => this.content(hash) ?? []));
        continue;
      }
      let told = false;
      for (const key of sources) {
        const need = this.named(key);
        if (need) needs.push(need);
        told ||= need !== null || !key.startsWith('e:') || this.open.has(key);
      }
      if (!told) needs.push(UNTOLD);
    }
    return needs;
  }

  /** The files that were seen to have this content. */
  filesWith(sha256: string): string[] {
    const known = this.namesOf.get(sha256);
    if (known) return [...known];
    const rows = getStudioDb()
      .prepare('SELECT DISTINCT file_key AS key FROM comfy_file_checks WHERE sha256 = ?')
      .all(sha256) as { key: string }[];
    const names = new Set(rows.flatMap(({ key }) => fileOfCheck(key) ?? []));
    this.namesOf.set(sha256, names);
    return [...names];
  }

  /** What those files need, and the files with another version of the picture. */
  content(sha256: string): Need | null {
    return this.once(`h:${sha256}`, () => {
      const files = versionsOf(sha256).flatMap(each => this.filesWith(each));
      const needs = [...new Set(files)].flatMap(file => this.file(file) ?? []);
      return needs.length === 0
        ? null
        : { full: needs.some(need => need.full), bare: skinFrom(needs) };
    });
  }

  /** One source, by its key; null: nothing is known of it. */
  private named(key: string): Need | null {
    const id = key.slice(2);
    if (key.startsWith('f:')) return this.file(key);
    if (key.startsWith('e:')) return this.entry(id);
    return this.once(key, () => {
      const files = getStudioDb()
        .prepare('SELECT DISTINCT file_key AS key FROM comfy_owned_files WHERE prompt_id = ?')
        .all(id) as { key: string }[];
      const made = files.flatMap(file => this.file(file.key) ?? []).filter(need => need.full);
      const bare = sceneMustStayClothed([id]) || stillQuestionsFor({ own: [id] }).bare;
      return { full: this.own.job(id) || made.length > 0, bare: bare || made.some(asksSkin) };
    });
  }

  /** The parents the rows that list this file name. */
  private parentsOf(fileKey: string): Need[] {
    return galleryRowsListing(fileKey).flatMap(({ id }) =>
      this.rowsOf(id).flatMap(({ row }) => this.parentOf(row))
    );
  }
  private parentOf(row: Row): Need[] {
    const parent = row.parentGalleryEntryId?.trim();
    if (!parent || parent === row.id || isFilm(row)) return [];
    const need = this.entry(parent);
    return need?.full ? [need] : [];
  }

  /** What a file's sources ask of it, and what it needs with that. `now`: its content as read. */
  fileWith(fileKey: string, now?: string): FileNeed {
    const name = `${fileKey} ${now ?? ''}`;
    const known = this.files.get(name);
    if (known) return known;
    const found = this.workOut(fileKey, now);
    // (Inside a loop it is only part of the answer.)
    if (this.open.size === 0) this.files.set(name, found);
    return found;
  }
  private workOut(fileKey: string, now?: string): FileNeed {
    const ownContent = (hashes: string[]) => this.isOwnContent(fileKey, hashes, now);
    const links = this.linked(`file:${fileKey}`, [fileKey], ownContent);
    const sources = [...links, ...this.parentsOf(fileKey)].filter(need => need.full);
    const own = readFileJobIds(fileKey);
    // Its own job has the word on skin only when that asks for nudity; else its sources' counts too.
    const decides = own.length > 0 && !stillQuestionsFor({ own }).bare;
    const above = { full: sources.length > 0, bare: !decides && sources.some(asksSkin) };
    const page = galleryRowsOnFullCheck(fileKey).jobs;
    const clothed = sceneMustStayClothed([...own, ...page]);
    let bare: boolean | null = null;
    if (own.length > 0) bare = clothed || stillQuestionsFor({ own, page }).bare;
    // No job of its own: its sources say.
    else if (links.length > 0) bare = clothed || skinFrom(links);
    else if (page.length > 0) bare = clothed || stillQuestionsFor({ own, page }).bare;
    if (above.bare) bare = true;
    return { above, bare, bySources: own.length === 0 && links.length > 0 };
  }

  private file(fileKey: string): Need | null {
    return this.once(fileKey, () => {
      const { above, bare } = this.fileWith(fileKey);
      return { full: above.full || this.own.file(fileKey), bare };
    });
  }

  /**
   * What an entry's own links and its row's parent name. `copies`: for the copies kept of it. The
   * file one is a copy of is then no source, only what that was made from.
   */
  entrySources(entryId: string, rows = this.rowsOf(entryId), copies = false): Need[] {
    const self = [`e:${entryId}`];
    // A link to its own name says nothing of a source.
    const linked = (this.links.byId.get(`kept:${entryId}`) ?? []).flatMap(({ link }) =>
      link.src.filter(key => this.onRecord(key))
    );
    const own = rows.flatMap(({ row }) => adultMediaKeys(row).filter(key => key.startsWith('f:')));
    return [
      ...(this.links.unread.has(`kept:${entryId}`) ? [UNTOLD] : []),
      ...(copies
        ? [...new Set([...linked, ...own])].map(key => this.fileWith(key).above)
        : linked.flatMap(key => this.file(key) ?? [])),
      ...this.linked(`made:${entryId}`, self),
      ...rows.flatMap(({ row }) => this.parentOf(row)),
    ];
  }

  /** What an entry's sources ask of the copies kept for it (entrySourcesNeed). */
  copiesOf(entryId: string): SourcesNeed {
    const known = this.copies.get(entryId);
    if (known) return known;
    const rows = this.rowsOf(entryId);
    const needs = rows.some(({ row }) => isFilm(row))
      ? []
      : this.entrySources(entryId, rows, true).filter(need => need.full);
    const found = { full: needs.length > 0, bare: needs.some(asksSkin) };
    if (rows.length === 0 && adultFileKeyNeedsFullCheck(entryMarkKey(entryId))) {
      // Deleted (needsOfTakes): about skin too when a file it is a copy of is asked that.
      found.full = true;
      found.bare ||= this.entrySources(entryId, rows).some(need => need.bare === true);
    }
    this.copies.set(entryId, found);
    return found;
  }

  private onRecord(key: string): boolean {
    if (!key.startsWith('f:')) return false;
    return (
      comfyFileOwnersByKey(key).length > 0 ||
      galleryRowsListing(key).length > 0 ||
      this.links.byId.has(`file:${key}`)
    );
  }

  /** Its mark, its words or its job ask for the full check. */
  private rowSays(row: Row): boolean {
    return (
      (Boolean(row.adultCheck?.state) && !onlyWaitsForPictureRead(row.adultCheck)) ||
      adultCheckSignals({
        prompt: row.prompt,
        graph: row.workflowJson,
        tool: row.tool,
        adultTarget: (row as { adultTarget?: boolean }).adultTarget,
      }).length > 0 ||
      (Boolean(row.promptId?.trim()) && this.own.job(row.promptId!.trim()))
    );
  }

  /** What a take's own files need while its row is there, a film's by its shots too. */
  take(entryId: string): TakeNeed {
    const rows = this.rowsOf(entryId);
    const named = rows.flatMap(({ row }) => adultMediaKeys(row));
    const says = rows.some(({ row }) => this.rowSays(row) || this.parentOf(row).length > 0);
    const shots = rows.flatMap(({ row }) => (isFilm(row) ? (row.cutRecipe?.shots ?? []) : []));
    const keys = shots.flatMap(shot => adultShotRefs(shot as AdultShotLike).flatMap(adultRefKeys));
    const full =
      says ||
      this.entry(entryId)?.full === true ||
      keys.some(key => !key.startsWith('h:') && this.named(key)?.full === true);
    const filesOf = (all: readonly string[]) =>
      [...new Set(all)].filter(key => key.startsWith('f:'));
    return { full, says, files: filesOf(named), shots: filesOf(keys) };
  }

  private entry(entryId: string): Need | null {
    return this.once(`e:${entryId}`, () => {
      const rows = this.rowsOf(entryId);
      const film = rows.some(({ row }) => isFilm(row));
      const sources = film ? [] : this.entrySources(entryId, rows);
      if (rows.length === 0) {
        // Deleted: what it asked for then (needsOfTakes), and on skin what its files say.
        const asked = adultFileKeyNeedsFullCheck(entryMarkKey(entryId));
        if (asked) return { full: true, bare: sources.length > 0 ? skinFrom(sources) : null };
        if (sources.length === 0) return null;
      }
      const files = rows.flatMap(({ row }) =>
        adultMediaKeys(row).flatMap(key => this.file(key) ?? [])
      );
      const says = rows.some(({ row }) => this.rowSays(row));
      const told = files.filter(need => need.bare !== null);
      const bare = [...files, ...sources].some(need => need.full && asksSkin(need))
        ? true
        : told.length > 0
          ? told.some(need => need.bare)
          : sources.length > 0
            ? skinFrom(sources)
            : null;
      return { full: says || [...files, ...sources].some(need => need.full), bare };
    });
  }

  /**
   * What the files on record with this content, or with another version of the picture, were made
   * from, and the entries that list them (`also`: names of the picture too). Those files are the
   * picture itself, and no source of it: a link of a copy names them beside the picture's own
   * content. Throws when one of those links can't be read.
   */
  sourcesOfContent(sha256: string, also: readonly string[] = []): string[] {
    const versions = versionsOf(sha256);
    const own = new Set(versions.map(each => `h:${each}`));
    const from = new Set<string>();
    /** Named beside the picture's own content: a source, unless it is one of those files. */
    const beside = new Set<string>();
    const itself = new Set([...also, ...versions.flatMap(each => this.filesWith(each))]);
    const add = (id: string, self: string) => {
      if (this.links.unread.has(id)) throw new Error('a link could not be read');
      for (const { link } of this.links.byId.get(id) ?? []) {
        const hashes = link.src.filter(key => key.startsWith('h:'));
        const to = hashes.some(hash => own.has(hash)) ? beside : from;
        for (const key of link.src) if (key !== self && !own.has(key)) to.add(key);
      }
    };
    // (One added on the way is looked at too.)
    for (const name of itself) {
      if (name.startsWith('e:')) add(`made:${name.slice(2)}`, name);
      if (!name.startsWith('f:')) continue;
      add(`file:${name}`, name);
      // (A kept copy's link names the file it is a copy of, which is no source.)
      for (const { id } of galleryRowsListing(name)) itself.add(`e:${id}`);
    }
    for (const key of beside) if (!itself.has(key)) from.add(key);
    return [...from];
  }

  /**
   * The files these were made from, and theirs, and so on: the keys the full check answers under.
   * `contents`: filled with those the links name; what the other files with one of them, or with
   * another version of that picture, were made from then counts too.
   */
  answerKeys(start: readonly string[], contents?: Set<string>): Set<string> {
    const gates = new Set<string>();
    const seen = new Set<string>();
    const waiting: string[] = [];
    const add = (each: string) => {
      if (each.startsWith('h:')) {
        const sha256 = each.slice(2);
        if (!contents || contents.has(sha256)) return;
        contents.add(sha256);
        this.sourcesOfContent(sha256).forEach(add);
      } else if (!seen.has(each)) {
        seen.add(each);
        waiting.push(each);
      }
    };
    start.forEach(add);
    for (let key = waiting.pop(); key !== undefined; key = waiting.pop()) {
      if (key.startsWith('f:')) gates.add(gateKeyOf(key));
      const next: string[] = [];
      const from = (id: string) =>
        next.push(...(this.links.byId.get(id) ?? []).flatMap(({ link }) => link.src));
      if (key.startsWith('f:')) from(`file:${key}`);
      if (key.startsWith('e:')) {
        const id = key.slice(2);
        from(`made:${id}`);
        from(`kept:${id}`);
        for (const { owner, row } of this.rowsOf(id)) {
          if (isFilm(row)) continue;
          next.push(...adultMediaKeys(row));
          for (const at of (row.images ?? []).keys()) gates.add(gateKeptKey(owner, id, at));
        }
      }
      next.forEach(add);
    }
    return gates;
  }
}

/**
 * One walk's memory, for as long as nothing it is worked out from is written: a check row only
 * when it is about what the walk looked up in them.
 */
let lastWalk: {
  revision: string;
  mark: number;
  failures: number;
  own: OwnNeeds;
  walk: Walk;
} | null = null;
const WALK_KEPT = 50_000;
function walk(own: OwnNeeds): Walk {
  if (studioDbInTransaction()) return new Walk(own);
  // Taken before reading: a write meanwhile is seen at the next ask.
  const revision = needsRevision();
  const { mark, changed } = checkChangesSince(lastWalk?.mark ?? null);
  const last = lastWalk;
  if (
    last?.revision === revision &&
    last.own === own &&
    last.failures === notRead() &&
    last.walk.size < WALK_KEPT &&
    changed !== null &&
    !last.walk.changedBy(changed)
  ) {
    last.mark = mark;
    last.walk.steps = 0;
    return last.walk;
  }
  lastWalk = { revision, mark, failures: notRead(), own, walk: new Walk(own) };
  return lastWalk.walk;
}
const onWalk = <T>(own: OwnNeeds, ask: (at: Walk) => T): T => {
  // (Writes who the older files belong to, once: before anything is read.)
  ensureComfyOwnerBackfill();
  return whileWorkedOut('walk', () => ask(walk(own)));
};

/**
 * What a take's own files need: `says`: by its row or the parent that names, so without the row it
 * is gone. `files`: the files its row names; `shots`: those a film's shots name.
 */
export type TakeNeed = { full: boolean; says: boolean; files: string[]; shots: string[] };

/** That of each of these takes. One that can't be read: the full check. */
export function needsOfTakes(entryIds: readonly string[], own: OwnNeeds): Map<string, TakeNeed> {
  return onWalk(
    own,
    at =>
      new Map(
        entryIds.map((id): [string, TakeNeed] => {
          at.steps = 0;
          try {
            return [id, at.take(id)];
          } catch {
            return [id, { full: true, says: true, files: [], shots: [] }];
          }
        })
      )
  );
}

export type SourcesNeed = {
  /** Its sources ask for the full check, and with the skin question. */
  full: boolean;
  bare: boolean;
};

/**
 * What the sources of a file ask of it. `skin`: is the skin question among all it is asked, by its
 * jobs and its sources (null: neither says)? `bySources`: it has no job on record, so its sources
 * alone say. `now`: the content it was just read as. Throws when that can't be read.
 */
export function fileSourcesNeed(
  fileKey: string,
  own: OwnNeeds,
  now?: string
): SourcesNeed & { skin: boolean | null; bySources: boolean } {
  const { above, bare, bySources } = onWalk(own, at => at.fileWith(fileKey, now));
  return { ...above, skin: bare, bySources };
}

/**
 * What an entry's sources ask of the copies kept for it: its links, and the parent its row names.
 * Throws when that can't be read.
 */
export function entrySourcesNeed(entryId: string, own: OwnNeeds): SourcesNeed {
  return onWalk(own, at => at.copiesOf(entryId));
}

/**
 * What the files with this content on record need. `passed`: the full check passed it under one of
 * those names, on every question asked here, with no other answer open or refused. `files`: those
 * names. The files with another version of the picture (`others`, each with the content it had) ask
 * for as much, and an answer of theirs that is no pass counts; a pass doesn't. Throws when that
 * can't be read.
 */
export function contentNeed(
  sha256: string,
  own: OwnNeeds
): SourcesNeed & {
  passed: boolean;
  files: string[];
  others: { key: string; sha256: string }[];
} {
  const { need, files, others } = onWalk(own, at => ({
    need: at.content(sha256),
    files: at.filesWith(sha256),
    others: otherVersionsOf(sha256).flatMap(each =>
      at.filesWith(each).map(key => ({ key, sha256: each }))
    ),
  }));
  const full = need?.full === true;
  const bare = full && asksSkin(need!);
  if (!full) return { full, bare, passed: false, files, others };
  const answers = files.flatMap(key => readGateVerdict(gateKeyOf(key), sha256) ?? []);
  const passed = answers.some(
    answer =>
      gateVerdictCovers(answer, { clip: true, bare: false }) ||
      gateVerdictCovers(answer, { clip: false, bare })
  );
  const clear =
    answers.every(answer => answer.state === 'clear') &&
    // (Of another version, only a wait that stands: a check that got no answer says nothing.)
    others.every(each => !waitStands(readGateVerdict(gateKeyOf(each.key), each.sha256)));
  return { full, bare, passed: passed && clear, files, others };
}

/**
 * The full check's yes about this very content under the name of what it was made from, on every
 * question asked here. None while an answer about it is open under one of those names. `of`: a
 * file's key, or an entry's (`e:…`). Throws when the links can't be read.
 */
export function sourceAnswerOn(
  of: readonly string[],
  sha256: string,
  bare: boolean,
  own: OwnNeeds
): GateVerdict | null {
  let found: GateVerdict | null = null;
  // (An answer under its own name is the caller's.)
  const itself = new Set(of.map(gateKeyOf));
  for (const key of onWalk(own, at => at.answerKeys(of))) {
    if (itself.has(key)) continue;
    const answer = readGateVerdict(key, sha256);
    if (!answer) continue;
    const covers =
      gateVerdictCovers(answer, { clip: true, bare: false }) ||
      gateVerdictCovers(answer, { clip: false, bare });
    if (answer.state !== 'clear') return null;
    if (covers) found ??= answer;
  }
  return found;
}

/** The Gallery rows with this id, whoever's, as stored. Throws when they can't be read. */
export const entryRows = (entryId: string, own: OwnNeeds): ComfyGalleryEntry[] =>
  onWalk(own, at => at.rowsOf(entryId).map(({ row }) => row));

/**
 * Was one of these (`of`: a file's key, or an entry's) made from an ordinary picture that didn't
 * read as clearly adult (ordinaryNotAdult), through any step? Throws when that can't be read.
 */
export function madeFromOrdinary(of: readonly string[], own: OwnNeeds): boolean {
  return anyOrdinary(own, of, () => of);
}

/**
 * The same of a picture by its content (Walk.sourcesOfContent), `of` the names it is asked about
 * under. That the picture itself reads as ordinary says nothing here.
 */
export function contentMadeFromOrdinary(
  sha256: string,
  own: OwnNeeds,
  of: readonly string[] = []
): boolean {
  return anyOrdinary(own, of, at => at.sourcesOfContent(sha256, of));
}

function anyOrdinary(
  own: OwnNeeds,
  of: readonly string[],
  start: (at: Walk) => readonly string[]
): boolean {
  const ordinary = ordinaryNotAdult();
  if (ordinary.contents.size === 0) return false;
  const contents = new Set<string>();
  const itself = new Set(of.map(gateKeyOf));
  const keys = onWalk(own, at => at.answerKeys(start(at), contents));
  return (
    [...keys].some(key => !itself.has(key) && ordinary.keys.has(key)) ||
    [...contents].flatMap(versionsOf).some(sha256 => ordinary.contents.has(sha256))
  );
}
