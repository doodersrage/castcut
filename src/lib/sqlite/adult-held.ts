/**
 * The server's list of takes that may not leave the app (adult-check.ts AdultHeldRegister): kept
 * per owner in kv under a key no storage namespace reaches, so a page can neither read nor
 * overwrite it. Holds keys only — entry ids, job ids and file fingerprints — never a prompt, a
 * file name or a picture. Written by every gallery push (upsertGalleryEntries); read by every
 * route that sends media out.
 */

import {
  adultHeldIndex,
  emptyAdultHeldRegister,
  nextAdultHeldRegister,
  normalizeAdultHeldRegister,
  withAdultHeldDerived,
  type AdultHeldIndex,
  type AdultHeldRegister,
  type AdultMarked,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { kvScopeForUser, readKv, writeKv } from './kv';
import { decodeJson, getStudioDb } from './studio-db';

const ADULT_HELD_KEY = 'adult-held-register';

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

/** After a gallery push by `owner`: record what may not leave, take off what now may. */
export function recordAdultHeldPush(
  owner: string | null | undefined,
  pushed: readonly AdultMarked[]
): void {
  if (pushed.length === 0) return;
  const previous = readAdultHeldRegister(owner);
  const next = nextAdultHeldRegister(previous, pushed);
  if (JSON.stringify(next.entries) === JSON.stringify(previous.entries)) return;
  writeKv(ownerScope(owner), ADULT_HELD_KEY, next);
  cache.set(cacheKey(owner), next);
  allOwners = null;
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
 * Media the server made from a picture (a master cut): held as that picture is, when it is held
 * — the mark is inherited (adult-check.ts). Returns the source's state, or null when it may leave.
 */
export function recordAdultHeldDerived(
  owner: string | null | undefined,
  source: AdultMediaRef,
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): string | null {
  const heldBy = adultHeldIndexForUser(owner).heldBy(source);
  if (!heldBy || outputs.length === 0) return heldBy?.state ?? null;
  const next = withAdultHeldDerived(readAdultHeldRegister(owner), heldBy, outputs);
  writeKv(ownerScope(owner), ADULT_HELD_KEY, next);
  cache.set(cacheKey(owner), next);
  allOwners = null;
  return heldBy.state;
}
