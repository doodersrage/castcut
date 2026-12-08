/**
 * The administrator's list of pictures held as explicit (adult content off — adult/explicit-check.ts),
 * and their releases: kv `adult-explicit-held` in the shared scope, under a key no storage
 * namespace reaches (a page can neither read nor write it). One item per content hash. Holds the
 * owner, the job id, the picture's app address (for the administrator's preview, which checks the
 * bytes still hash to it), the reason in a few words and the decision — never the picture.
 *
 * Also listed, marked `unchecked`: a picture asked with the picture check switched off whose
 * explicit check couldn't run either (adult/explicit-check.ts, fail closed). The page or run that
 * made it holds it meanwhile; it is not withheld in the register, so the Gallery's re-check can
 * still read it — a later "not explicit" takes it off the list (clearExplicitUnchecked), a
 * confirmation turns it into an ordinary explicit hold.
 *
 * An older version doesn't know this key: it ignores it, and the picture stays withheld there (its
 * register record and its Gallery mark are both 'withheld').
 */

import { normalizeAdultSha256 } from '@/lib/gallery/adult-check';
import type { ExplicitRelease } from '@/lib/adult/explicit-check';
import { readKv, writeKv } from './kv';
import { recordAdultHeldExplicit, releaseAdultHeldExplicit } from './adult-held';

const EXPLICIT_KEY = 'adult-explicit-held';
const SCOPE = 'global';
/** Decided items past this many are dropped, oldest first (held ones never are). */
export const EXPLICIT_DECIDED_MAX = 20_000;

export type ExplicitHeldItem = {
  /** sha256 of the picture's bytes (the item's id). */
  h: string;
  /** Its owner's kv scope ('global' with sign-in off, 'user:<id>'). */
  o: string;
  /** The job id, when the page named it. */
  p?: string;
  /** The picture's app address (`/api/comfyui/view?…` or `/api/gallery/media/<id>`). */
  ref?: string;
  kind: 'still' | 'clip';
  /** In a few words (the model's). */
  reason?: string;
  /** The age check passed it ('passed'), failed it, or couldn't run. */
  age?: 'passed' | 'failed' | 'unknown';
  /** Not confirmed: the explicit check couldn't run on it (the picture check off as well). */
  unchecked?: true;
  at: number;
  released?: ExplicitRelease;
  deleted?: ExplicitRelease;
};

export type ExplicitHeldDoc = { v: 1; items: Record<string, ExplicitHeldItem> };

const REF = /^\/api\/(?:comfyui\/view\?|gallery\/media\/)/;

function release(raw: unknown): ExplicitRelease | undefined {
  const value = raw as Partial<ExplicitRelease> | null;
  return value && typeof value.by === 'string' && value.by && typeof value.at === 'number'
    ? { by: value.by.slice(0, 200), at: value.at }
    : undefined;
}

/** Read through: anything it can't read is dropped. */
export function normalizeExplicitHeldDoc(raw: unknown): ExplicitHeldDoc {
  const doc: ExplicitHeldDoc = { v: 1, items: {} };
  const items = (raw as { items?: unknown } | null)?.items;
  if (!items || typeof items !== 'object') return doc;
  for (const value of Object.values(items as Record<string, unknown>)) {
    const item = value as Partial<ExplicitHeldItem> | null;
    if (!item || typeof item !== 'object') continue;
    const h = normalizeAdultSha256(item.h);
    if (!h || typeof item.o !== 'string' || !item.o) continue;
    const released = release(item.released);
    const deleted = release(item.deleted);
    doc.items[h] = {
      h,
      o: item.o,
      ...(typeof item.p === 'string' && item.p ? { p: item.p.slice(0, 200) } : {}),
      ...(typeof item.ref === 'string' && REF.test(item.ref) && item.ref.length <= 2000
        ? { ref: item.ref }
        : {}),
      kind: item.kind === 'clip' ? 'clip' : 'still',
      ...(typeof item.reason === 'string' ? { reason: item.reason.slice(0, 240) } : {}),
      ...(item.age === 'passed' || item.age === 'failed' || item.age === 'unknown'
        ? { age: item.age }
        : {}),
      ...(item.unchecked === true ? { unchecked: true as const } : {}),
      at: typeof item.at === 'number' ? item.at : 0,
      ...(released ? { released } : {}),
      ...(deleted ? { deleted } : {}),
    };
  }
  return doc;
}

export function readExplicitHeld(): ExplicitHeldDoc {
  return normalizeExplicitHeldDoc(readKv<unknown>(SCOPE, EXPLICIT_KEY));
}

function writeExplicitHeld(doc: ExplicitHeldDoc): void {
  const decided = Object.values(doc.items)
    .filter(item => item.released || item.deleted)
    .sort((a, b) => a.at - b.at);
  for (const item of decided.slice(0, Math.max(0, decided.length - EXPLICIT_DECIDED_MAX))) {
    delete doc.items[item.h];
  }
  writeKv(SCOPE, EXPLICIT_KEY, doc);
}

/** The owner's user id from a kv scope ('' with sign-in off). */
export function explicitOwnerUserId(scope: string): string {
  return scope.startsWith('user:') ? scope.slice('user:'.length) : '';
}

/** Released (and not deleted since) content: who and when. Null otherwise. */
export function explicitReleaseFor(sha256: string | null | undefined): ExplicitRelease | null {
  const h = normalizeAdultSha256(sha256);
  if (!h) return null;
  const item = readExplicitHeld().items[h];
  return item?.released && !item.deleted ? item.released : null;
}

/**
 * Hold a picture the explicit check confirmed: listed for the administrator and withheld in its
 * owner's register (every route out refuses it). 'released' when this content was released before
 * (nothing is held), 'deleted' when the administrator deleted it (held, not listed again).
 *
 * `unchecked`: the check couldn't run (the picture check off too) — listed, marked so, and not
 * written to the register (see the top). Never turns a confirmed item back into an unchecked one.
 */
export function recordExplicitHold(input: {
  owner: string;
  sha256: string;
  ref?: string | null;
  promptId?: string | null;
  kind: 'still' | 'clip';
  reason?: string;
  age?: ExplicitHeldItem['age'];
  unchecked?: boolean;
  now?: number;
}): 'held' | 'released' | 'deleted' {
  const h = normalizeAdultSha256(input.sha256);
  if (!h) return 'held';
  const doc = readExplicitHeld();
  const known = doc.items[h];
  if (known?.released && !known.deleted) return 'released';
  const unchecked = input.unchecked === true;
  if (unchecked && known && !known.unchecked) {
    // Already confirmed (or deleted): a look that couldn't run changes nothing.
    return known.deleted ? 'deleted' : 'held';
  }
  const ownerId = explicitOwnerUserId(input.owner);
  if (!unchecked) {
    recordAdultHeldExplicit(ownerId, { sha256: h, ref: input.ref, promptId: input.promptId });
  }
  if (known?.deleted) return 'deleted';
  const fresh = normalizeExplicitHeldDoc({
    items: {
      [h]: {
        h,
        o: input.owner,
        ...(input.promptId ? { p: input.promptId } : {}),
        ...(input.ref ? { ref: input.ref } : {}),
        kind: input.kind,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.age ? { age: input.age } : {}),
        ...(unchecked ? { unchecked: true } : {}),
        at: known?.at ?? input.now ?? Date.now(),
      },
    },
  }).items[h];
  if (!fresh) return 'held';
  // A later look at the same content keeps the first time it was held, and learns a newer age read.
  doc.items[h] = { ...fresh, ...(known?.age && !input.age ? { age: known.age } : {}) };
  writeExplicitHeld(doc);
  return 'held';
}

/**
 * A picture listed as unchecked was looked at and is not explicit: off the list (an undecided,
 * unchecked item only — a confirmed or decided one stays). True when it was taken off.
 */
export function clearExplicitUnchecked(sha256: string | null | undefined): boolean {
  const h = normalizeAdultSha256(sha256);
  if (!h) return false;
  const doc = readExplicitHeld();
  const item = doc.items[h];
  if (!item?.unchecked || item.released || item.deleted) return false;
  delete doc.items[h];
  writeExplicitHeld(doc);
  return true;
}

/** The administrator's Release: recorded with who and when; the hold comes off its owner's register. */
export function releaseExplicitHeld(
  sha256: string,
  by: string,
  now = Date.now()
): ExplicitHeldItem | null {
  const h = normalizeAdultSha256(sha256);
  if (!h) return null;
  const doc = readExplicitHeld();
  const item = doc.items[h];
  if (!item || item.deleted) return null;
  item.released = { by, at: now };
  writeExplicitHeld(doc);
  releaseAdultHeldExplicit(explicitOwnerUserId(item.o), h);
  return item;
}

/** The administrator's Delete: recorded; the content stays withheld everywhere. */
export function deleteExplicitHeld(
  sha256: string,
  by: string,
  now = Date.now()
): ExplicitHeldItem | null {
  const h = normalizeAdultSha256(sha256);
  if (!h) return null;
  const doc = readExplicitHeld();
  const item = doc.items[h];
  if (!item) return null;
  item.deleted = { by, at: now };
  delete item.released;
  writeExplicitHeld(doc);
  // Held again if a release had taken it off.
  recordAdultHeldExplicit(explicitOwnerUserId(item.o), {
    sha256: h,
    ref: item.ref,
    promptId: item.p,
  });
  return item;
}

/** Held, waiting for the administrator: newest first. */
export function explicitHeldWaiting(): ExplicitHeldItem[] {
  return Object.values(readExplicitHeld().items)
    .filter(item => !item.released && !item.deleted)
    .sort((a, b) => b.at - a.at);
}

/** What the administrator decided about one owner's pictures (their Gallery applies it). */
export function explicitDecisionsForOwner(ownerScope: string): Array<{
  h: string;
  p?: string;
  decision: 'released' | 'deleted';
  by: string;
  at: number;
  age?: ExplicitHeldItem['age'];
}> {
  return Object.values(readExplicitHeld().items).flatMap(item => {
    if (item.o !== ownerScope) return [];
    const decided = item.deleted ?? item.released;
    if (!decided) return [];
    return [
      {
        h: item.h,
        ...(item.p ? { p: item.p } : {}),
        decision: item.deleted ? ('deleted' as const) : ('released' as const),
        by: decided.by,
        at: decided.at,
        ...(item.age ? { age: item.age } : {}),
      },
    ];
  });
}
