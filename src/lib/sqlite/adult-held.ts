/**
 * The server's list of takes that may not leave the app (adult-check.ts AdultHeldRegister): kept
 * per owner in kv under a key no storage namespace reaches, so a page can neither read nor
 * overwrite it. Holds keys only — entry ids, job ids and file fingerprints — never a prompt, a
 * file name or a picture. Written by every gallery push (upsertGalleryEntries); read by every
 * route that sends media out.
 */

import {
  ADULT_REGISTER_UNREADABLE,
  adultFileKey,
  adultFilmLink,
  adultHeldIndex,
  adultHoldAllIndex,
  adultRefKeys,
  adultServerClipRecordId,
  emptyAdultHeldRegister,
  nextAdultHeldRegister,
  normalizeAdultDerivedLinks,
  normalizeAdultHeldRegister,
  normalizeAdultSha256,
  withAdultDerivedLink,
  withAdultDerivedLinks,
  type AdultDerivedLinks,
  type AdultHeldIndex,
  type AdultHeldRegister,
  type AdultMarked,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { kvScopeForUser, writeKv } from './kv';
import { addServerNotice } from './server-notices';
import { decodeJson, getStudioDb } from './studio-db';

const ADULT_HELD_KEY = 'adult-held-register';
/** What follows what (adult-check.ts AdultDerivedLinks): keys only, like the register. */
const ADULT_LINKS_KEY = 'adult-derived-links';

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

/**
 * Read on every media request (a Gallery grid asks for hundreds of thumbnails): kept in memory per
 * data folder and owner, dropped when a push writes it. A failure is never kept.
 */
const cache = new Map<string, AdultHeldRegister>();
const cacheKey = (owner: string | null | undefined) =>
  `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${ownerScope(owner)}`;

/**
 * The owner's register. No row: nothing is held (empty). A query that throws, or a row that won't
 * decode: AdultRegisterUnreadable (never cached; never read as empty).
 */
export function readAdultHeldRegister(owner: string | null | undefined): AdultHeldRegister {
  const key = cacheKey(owner);
  const cached = cache.get(key);
  if (cached) return cached;
  const scope = ownerScope(owner);
  const row = readRowStrict(scope, ADULT_HELD_KEY);
  const register =
    row === undefined ? emptyAdultHeldRegister() : decodeAdultHeldRow(scope, row.json);
  cache.set(key, register);
  return register;
}

/** Test hook: forget the registers read (and the failed-read count). */
export function resetAdultHeldRegisterCache(): void {
  cache.clear();
  allOwners = null;
  unreadableReads = 0;
  lastLoggedReason = '';
  noticedKeys.clear();
}

/** Every owner's register, with whose it is: the file readers refuse a withheld file to anyone. */
let allOwners: { dir: string; index: AdultHeldIndex } | null = null;

export function adultHeldIndexAllOwners(): AdultHeldIndex {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  if (allOwners?.dir === dir) return allOwners.index;
  let rows: Array<{ scope: string; json?: unknown }>;
  try {
    rows = getStudioDb()
      .prepare('SELECT scope, json FROM kv WHERE key = ?')
      .all(ADULT_HELD_KEY) as Array<{ scope: string; json?: unknown }>;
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
  const base = adultHeldIndex(...owned);
  if (unreadable.length > 0) return adultHoldAllIndex(unreadable, base);
  allOwners = { dir, index: base };
  return base;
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

/** Write `next` (its links applied) when it differs from what was read. */
function writeAdultHeldRegister(
  owner: string | null | undefined,
  previous: AdultHeldRegister,
  next: AdultHeldRegister,
  links: AdultDerivedLinks = readAdultDerivedLinks(owner)
): AdultHeldRegister {
  const linked = withAdultDerivedLinks(next, links);
  if (JSON.stringify(linked.entries) === JSON.stringify(previous.entries)) return previous;
  writeKv(ownerScope(owner), ADULT_HELD_KEY, linked);
  cache.set(cacheKey(owner), linked);
  allOwners = null;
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
): void {
  if (pushed.length === 0) return;
  const previous = readAdultHeldRegister(owner);
  const next = nextAdultHeldRegister(previous, pushed);
  let links = readAdultDerivedLinks(owner);
  let linksChanged = false;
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
}

/**
 * What a user may not send out: their own list and the shared one (a gallery pushed with sign-in
 * off, which a signed-in user's gallery also shows). Throws AdultRegisterUnreadable when either
 * can't be read (adult-held-server.ts adultHeldIndexFor holds everything then).
 */
const indexes = new WeakMap<AdultHeldRegister, WeakMap<AdultHeldRegister, AdultHeldIndex>>();

export function adultHeldIndexForUser(userId: string | null | undefined): AdultHeldIndex {
  const own = readAdultHeldRegister(userId);
  const trimmed = userId?.trim() ?? '';
  const shared = !trimmed || trimmed === '_global' ? own : readAdultHeldRegister('');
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
  return index;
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
  source: AdultMediaRef,
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): string | null {
  const heldBy = adultHeldIndexForUser(owner).heldBy(source);
  const src = adultRefKeys(source);
  const sha = normalizeAdultSha256(source.sha256);
  if (sha) src.push(`h:${sha}`);
  const keys = outputs.map(output => adultFileKey(output)).filter((key): key is string => !!key);
  if (src.length === 0 || keys.length === 0) return heldBy?.state ?? null;
  let links = readAdultDerivedLinks(owner);
  const now = Date.now();
  for (const key of keys)
    links = withAdultDerivedLink(links, `file:${key}`, { k: [key], src, t: now });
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
  recordAdultHeldFile(owner, adultServerClipRecordId(key), clip, state);
}

/**
 * One file held under its own record id (a server run's clip, an untraced ComfyUI file —
 * untraced-file-check-server.ts): 'pending' / 'withheld' under its file key and content hash, or
 * taken off (null).
 */
export function recordAdultHeldFile(
  owner: string | null | undefined,
  id: string,
  clip: {
    file: { filename?: string; subfolder?: string; type?: string };
    promptId?: string;
    sha256?: string | null;
  },
  state: 'pending' | 'withheld' | null
): void {
  const key = adultFileKey(clip.file);
  if (!key || !id) return;
  const previous = readAdultHeldRegister(owner);
  const entries = { ...previous.entries };
  if (state) {
    const h = normalizeAdultSha256(clip.sha256);
    entries[id] = {
      ...(clip.promptId ? { p: clip.promptId } : {}),
      ...(h ? { h } : {}),
      k: [key],
      s: state,
      t: Date.now(),
    };
  } else {
    delete entries[id];
  }
  writeAdultHeldRegister(owner, previous, { v: 1, entries });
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
      if (record.s === 'pending') pending.add(id);
    }
  }
  return pending.size;
}

/** A writer's failed read is logged and noticed, then thrown to its caller (nothing written). */
function reported<A extends unknown[], R>(where: string, write: (...args: A) => R) {
  return (...args: A): R => {
    try {
      return write(...args);
    } catch (error) {
      if (isAdultRegisterUnreadable(error)) reportAdultRegisterUnreadable(error, where);
      throw error;
    }
  };
}

export const recordAdultHeldPush = reported('a gallery push', recordAdultHeldPushUnreported);
export const recordAdultHeldDerived = reported(
  'media made from a picture',
  recordAdultHeldDerivedUnreported
);
export const recordAdultHeldClip = reported("a server run's clip", recordAdultHeldClipUnreported);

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
  }
);
