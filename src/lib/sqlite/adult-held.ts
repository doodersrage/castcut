/**
 * The server's list of takes that may not leave the app (adult-check.ts AdultHeldRegister): kept
 * per owner in kv under a key no storage namespace reaches, so a page can neither read nor
 * overwrite it. Holds keys only — entry ids, job ids and file fingerprints — never a prompt, a
 * file name or a picture. Written by every gallery push (upsertGalleryEntries); read by every
 * route that sends media out.
 */

import {
  adultFileKey,
  adultFilmLink,
  adultMediaKeys as adultMediaKeysOf,
  adultHeldIndex,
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
  type AdultHeldRecord,
  type AdultHeldRegister,
  type AdultMarked,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { adultPushAsServerSees, tightenedAdultHeldRegister } from '@/lib/adult/adult-check-record';
import { kvScopeForUser, readKv, writeKv } from './kv';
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
 * Read on every media request (a Gallery grid asks for hundreds of thumbnails): kept in memory per
 * data folder and owner, and checked against the row's stamp (when it was written, its size) on
 * each read — another route's copy of this module, or the server's check, may have written it
 * since (2026-12-08: a hold the server's check set was not seen by a route that had read before).
 */
const cache = new Map<string, { register: AdultHeldRegister; stamp: string }>();
const cacheKey = (owner: string | null | undefined) =>
  `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${ownerScope(owner)}`;

function registerStamp(scope: string): string {
  const row = getStudioDb()
    .prepare('SELECT updated_at AS t, length(json) AS n FROM kv WHERE scope = ? AND key = ?')
    .get(scope, ADULT_HELD_KEY) as { t?: number; n?: number } | undefined;
  return row ? `${row.t}:${row.n}` : '';
}

export function readAdultHeldRegister(owner: string | null | undefined): AdultHeldRegister {
  const key = cacheKey(owner);
  let stamp: string;
  try {
    stamp = registerStamp(ownerScope(owner));
  } catch {
    return emptyAdultHeldRegister();
  }
  const cached = cache.get(key);
  if (cached && cached.stamp === stamp) return cached.register;
  let register: AdultHeldRegister;
  try {
    register = normalizeAdultHeldRegister(readKv<unknown>(ownerScope(owner), ADULT_HELD_KEY));
  } catch {
    return emptyAdultHeldRegister();
  }
  cache.set(key, { register, stamp });
  return register;
}

/**
 * Read from the store, not this module's cache: every write starts here. Next bundles each route
 * (and the instrumentation hook) with its own copy of this module, so a cache can be behind a
 * write another route made — a write built on it would drop that route's holds.
 */
export function readAdultHeldRegisterFresh(owner: string | null | undefined): AdultHeldRegister {
  cache.delete(cacheKey(owner));
  allOwners = null;
  return readAdultHeldRegister(owner);
}

/** Test hook: forget the registers read. */
export function resetAdultHeldRegisterCache(): void {
  cache.clear();
  allOwners = null;
}

/** Every owner's register, with whose it is: the file readers refuse a withheld file to anyone. */
let allOwners: { dir: string; stamp: string; index: AdultHeldIndex } | null = null;

export function adultHeldIndexAllOwners(): AdultHeldIndex {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  const stampRow = getStudioDb()
    .prepare(
      'SELECT COUNT(*) AS c, MAX(updated_at) AS t, SUM(length(json)) AS n FROM kv WHERE key = ?'
    )
    .get(ADULT_HELD_KEY) as { c?: number; t?: number; n?: number } | undefined;
  const stamp = `${stampRow?.c}:${stampRow?.t}:${stampRow?.n}`;
  if (allOwners?.dir === dir && allOwners.stamp === stamp) return allOwners.index;
  const rows = getStudioDb()
    .prepare('SELECT scope, json FROM kv WHERE key = ?')
    .all(ADULT_HELD_KEY) as Array<{ scope: string; json?: string }>;
  const owned = rows.flatMap(row => {
    if (typeof row.json !== 'string') return [];
    try {
      return [
        { owner: row.scope, register: normalizeAdultHeldRegister(decodeJson<unknown>(row.json)) },
      ];
    } catch {
      return [];
    }
  });
  const index = adultHeldIndex(...owned);
  allOwners = { dir, stamp, index };
  return index;
}

/** The kv scope a request's user is the owner in ('global' with sign-in off). */
export function adultOwnerScope(userId: string | null | undefined): string {
  return ownerScope(userId);
}

function readAdultDerivedLinks(owner: string | null | undefined): AdultDerivedLinks {
  try {
    return normalizeAdultDerivedLinks(readKv<unknown>(ownerScope(owner), ADULT_LINKS_KEY));
  } catch {
    return normalizeAdultDerivedLinks(null);
  }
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
  cache.delete(cacheKey(owner));
  allOwners = null;
  return linked;
}

/** Server code only (the one-time rollout pass and its undo): write a register it built. */
export function writeAdultHeldRegisterAsServer(
  owner: string | null | undefined,
  previous: AdultHeldRegister,
  next: AdultHeldRegister
): AdultHeldRegister {
  return writeAdultHeldRegister(owner, previous, next);
}

/**
 * After a gallery push by `owner`: record what may not leave — tighten-only (2026-12-08, the
 * server's record of adult checks): a page adds or tightens a hold, never lifts one. A page
 * reporting "passed" changes nothing; only server code lifts a hold (liftAdultHeldByServer — the
 * server's own check passed this content — or the administrator's Release). A take withheld only
 * because its check couldn't run is held as pending (adultPushAsServerSees), so its owner and the
 * server's check can still read it. A kept film pushed is linked to its shots (adultFilmLink):
 * held whenever one of them is — a shot held after the film was cut too — on every route that
 * asks the register.
 */
export function recordAdultHeldPush(
  owner: string | null | undefined,
  pushed: readonly AdultMarked[]
): void {
  if (pushed.length === 0) return;
  const previous = readAdultHeldRegisterFresh(owner);
  const next = tightenedAdultHeldRegister(
    previous,
    nextAdultHeldRegister(previous, pushed.map(adultPushAsServerSees))
  );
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
 * off, which a signed-in user's gallery also shows).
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
 * null when it may leave.
 */
export function recordAdultHeldDerived(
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
 */
export function recordAdultHeldClip(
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
  const id = adultServerClipRecordId(key);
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

/* ---- holds only the server sets and lifts (the server's record of adult checks) ---- */

/** What a server decision is about: the entry, its job, its file keys and its content hash. */
export type AdultServerSubject = {
  entryId?: string | null;
  promptId?: string | null;
  /** The file's keys (adultRefKeys of its address: `f:`, and `e:` for a kept copy). */
  keys: readonly string[];
  sha256: string;
};

/** Derived records (links) are recomputed on every write: never lifted or set directly. */
const DERIVED_RECORD = /^link:/;

function recordIsAbout(id: string, record: AdultHeldRecord, subject: AdultServerSubject): boolean {
  const sha = normalizeAdultSha256(subject.sha256);
  // Recorded for other bytes under this name: not about this content.
  if (record.h && sha && record.h !== sha) return false;
  if (sha && record.h === sha) return true;
  const entryId = subject.entryId?.trim();
  if (entryId && id === entryId) return true;
  const promptId = subject.promptId?.trim();
  if (promptId && record.p === promptId) return true;
  return record.k.some(key => subject.keys.includes(key)) || subject.keys.includes(`e:${id}`);
}

/**
 * The server's own check passed this content (or the administrator released it): every hold in
 * `owner`'s register that is about it and only waits for the check (pending, a stored
 * 'unchecked') comes off, with what the server made from it (a master cut — `from`). A withheld
 * record — a page's or the server's — never does. Returns how many came off.
 */
export function liftAdultHeldByServer(
  owner: string | null | undefined,
  subject: AdultServerSubject
): number {
  const previous = readAdultHeldRegisterFresh(owner);
  const entries = { ...previous.entries };
  const lifted: string[] = [];
  for (const [id, record] of Object.entries(entries)) {
    if (DERIVED_RECORD.test(id) || record.s === 'withheld') continue;
    if (!recordIsAbout(id, record, subject)) continue;
    delete entries[id];
    lifted.push(id);
  }
  if (lifted.length === 0) return 0;
  for (const [id, record] of Object.entries(entries)) {
    if (!DERIVED_RECORD.test(id) && record.from && lifted.includes(record.from)) delete entries[id];
  }
  writeAdultHeldRegister(owner, previous, { v: 1, entries });
  return lifted.length;
}

/** The record id of a hold the server set on content it checked itself. */
export function adultServerCheckRecordId(sha256: string): string {
  return `check:${sha256}`;
}

/**
 * The server holds this content (its check withheld it, or it waits for the check): recorded by
 * content hash and the file's keys in `owner`'s register, and every record about it tightened to
 * at least `state`. Never loosens anything.
 */
export function holdAdultByServer(
  owner: string | null | undefined,
  subject: AdultServerSubject & { state: 'pending' | 'withheld' },
  now = Date.now()
): void {
  const sha = normalizeAdultSha256(subject.sha256);
  if (!sha) return;
  const previous = readAdultHeldRegisterFresh(owner);
  const entries = { ...previous.entries };
  const rank = (state: string) => (state === 'withheld' ? 3 : state === 'pending' ? 2 : 1);
  for (const [id, record] of Object.entries(entries)) {
    if (DERIVED_RECORD.test(id) || !recordIsAbout(id, record, subject)) continue;
    if (rank(record.s) < rank(subject.state)) entries[id] = { ...record, s: subject.state };
  }
  const id = adultServerCheckRecordId(sha);
  const known = entries[id];
  const promptId = subject.promptId?.trim();
  entries[id] = {
    ...(promptId ? { p: promptId } : {}),
    h: sha,
    k: [...new Set([...(known?.k ?? []), ...subject.keys.filter(key => key.startsWith('f:'))])],
    s: known && rank(known.s) > rank(subject.state) ? known.s : subject.state,
    t: now,
  };
  writeAdultHeldRegister(owner, previous, { v: 1, entries });
}

/** Does `owner`'s register hold anything under this entry id (a page push to verify)? */
export function adultHeldRecordFor(
  owner: string | null | undefined,
  entryId: string
): AdultHeldRecord | null {
  return readAdultHeldRegister(owner).entries[entryId] ?? null;
}

/**
 * A picture made from a reference still being checked (a plate, a reference, an outfit or room
 * photo — picture-check.ts): linked to that reference by its keys (fingerprints only), so the
 * server holds it while the reference is held, and it clears when the reference does (and its
 * own picture check has passed — its own record is lifted only by the server's check).
 */
export function recordAdultHeldSources(
  owner: string | null | undefined,
  entry: { id: string; promptId?: string; images?: AdultMediaRefFiles; adultMediaKeys?: string[] },
  sourceKeys: readonly string[]
): void {
  const src = sourceKeys.filter(key => /^[epfh]:\S{1,300}$/.test(key)).slice(0, 16);
  if (!entry.id || src.length === 0) return;
  const k = [
    `e:${entry.id}`,
    ...(entry.promptId ? [`p:${entry.promptId}`] : []),
    ...adultMediaKeysOf(entry),
  ].filter(key => !src.includes(key));
  let links = readAdultDerivedLinks(owner);
  const id = `ref:${entry.id}`;
  const known = links.links[id];
  if (known && JSON.stringify([known.k, known.src]) === JSON.stringify([k, src])) return;
  links = withAdultDerivedLink(links, id, { k, src, t: Date.now() });
  writeKv(ownerScope(owner), ADULT_LINKS_KEY, links);
  const previous = readAdultHeldRegisterFresh(owner);
  writeAdultHeldRegister(owner, previous, previous, links);
}

type AdultMediaRefFiles = readonly { filename?: string; subfolder?: string; type?: string }[];
