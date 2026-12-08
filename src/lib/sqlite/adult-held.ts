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
  type AdultHeldRegister,
  type AdultMarked,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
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
 * data folder and owner, dropped when a push writes it.
 */
const cache = new Map<string, AdultHeldRegister>();
const cacheKey = (owner: string | null | undefined) =>
  `${process.env.PROMPT_DATA_DIR ?? ''}\u0000${ownerScope(owner)}`;

export function readAdultHeldRegister(owner: string | null | undefined): AdultHeldRegister {
  const key = cacheKey(owner);
  const cached = cache.get(key);
  if (cached) return cached;
  let register: AdultHeldRegister;
  try {
    register = normalizeAdultHeldRegister(readKv<unknown>(ownerScope(owner), ADULT_HELD_KEY));
  } catch {
    return emptyAdultHeldRegister();
  }
  cache.set(key, register);
  return register;
}

/** Test hook: forget the registers read. */
export function resetAdultHeldRegisterCache(): void {
  cache.clear();
  allOwners = null;
}

/** Every owner's register, with whose it is: the file readers refuse a withheld file to anyone. */
let allOwners: { dir: string; index: AdultHeldIndex } | null = null;

export function adultHeldIndexAllOwners(): AdultHeldIndex {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  if (allOwners?.dir === dir) return allOwners.index;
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
  allOwners = { dir, index };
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
  cache.set(cacheKey(owner), linked);
  allOwners = null;
  return linked;
}

/**
 * After a gallery push by `owner`: record what may not leave, take off what now may. A kept film
 * pushed is linked to its shots (adultFilmLink): held whenever one of them is — a shot held after
 * the film was cut too — on every route that asks the register.
 */
export function recordAdultHeldPush(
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

/* ---- explicit holds (adult content off — adult/explicit-check.ts) ---- */

/** The register record of a picture held as explicit, by its content hash. */
export function adultExplicitRecordId(sha256: string): string {
  return `explicit:${sha256}`;
}

/**
 * Hold a picture the explicit check confirmed (adult content off), in its owner's register: by
 * content hash and by the keys its address gives (adultRefKeys of `ref`), withheld from every
 * route. Kept apart from the Gallery's ids, so no gallery push takes it off — only the
 * administrator's Release (releaseAdultHeldExplicit).
 */
export function recordAdultHeldExplicit(
  owner: string | null | undefined,
  input: { sha256: string; ref?: string | null; promptId?: string | null }
): void {
  const h = normalizeAdultSha256(input.sha256);
  if (!h) return;
  const keys = input.ref
    ? adultRefKeys({ url: input.ref }).filter(key => !key.startsWith('p:'))
    : [];
  const previous = readAdultHeldRegister(owner);
  const promptId = input.promptId?.trim();
  writeAdultHeldRegister(owner, previous, {
    v: 1,
    entries: {
      ...previous.entries,
      [adultExplicitRecordId(h)]: {
        ...(promptId ? { p: promptId } : {}),
        h,
        k: keys,
        s: 'withheld',
        t: Date.now(),
      },
    },
  });
}

/** The administrator released it: its explicit hold comes off its owner's register. */
export function releaseAdultHeldExplicit(owner: string | null | undefined, sha256: string): void {
  const h = normalizeAdultSha256(sha256);
  if (!h) return;
  const previous = readAdultHeldRegister(owner);
  const id = adultExplicitRecordId(h);
  if (!previous.entries[id]) return;
  const entries = { ...previous.entries };
  delete entries[id];
  writeAdultHeldRegister(owner, previous, { v: 1, entries });
}
