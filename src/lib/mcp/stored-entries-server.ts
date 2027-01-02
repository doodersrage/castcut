import 'server-only';

import {
  strictestAdultCheck,
  type AdultHeldIndex,
  type AdultMarked,
  type AdultParentLookup,
  galleryRowAsRead,
} from '@/lib/gallery/adult-check';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { decodeJson, getStudioDb } from '@/lib/sqlite/studio-db';

/** One stored row by id, held ones included; a row that won't decode reads as pending. */
function readStored(
  stmt: ReturnType<ReturnType<typeof getStudioDb>['prepare']>,
  owner: string,
  id: string
): AdultMarked | undefined {
  const row = stmt.get(owner, id) as { json?: unknown } | undefined;
  if (!row) return undefined;
  let found: AdultMarked | undefined;
  try {
    found =
      typeof row.json === 'string'
        ? galleryRowAsRead(decodeJson<ComfyGalleryEntry>(row.json))
        : undefined;
  } catch {
    found = undefined;
  }
  return found?.id ? found : { id, adultCheck: { state: 'pending', at: 0 } };
}

const SELECT_BY_ID = 'SELECT json FROM gallery_entries WHERE owner = ? AND id = ?';

/** The owner's own stored entry (held ones included), or undefined. */
export function readStoredEntry(owner: string, id: string): AdultMarked | undefined {
  return readStored(getStudioDb().prepare(SELECT_BY_ID), owner, id);
}

/**
 * The owner's entries by id, read as stored — held ones included, since a held source is exactly
 * what must keep an entry made from it out — and, with sign-in on, the shared rows (a gallery
 * pushed with sign-in off), which a signed-in user's takes may be made from too. A row that won't
 * decode counts as pending (fail closed). With `held`: one the held list names by its entry (the
 * server's own picture check withheld it, which its row doesn't say) reads with that mark.
 */
export function storedParentLookup(owner: string, held?: AdultHeldIndex): AdultParentLookup {
  const stmt = getStudioDb().prepare(SELECT_BY_ID);
  const seen = new Map<string, AdultMarked | undefined>();
  return id => {
    if (seen.has(id)) return seen.get(id);
    let found = readStored(stmt, owner, id) ?? (owner ? readStored(stmt, '', id) : undefined);
    const mark = found && held && held.size > 0 ? held.heldBy({ entryId: id }) : null;
    if (found && mark) {
      found = {
        ...found,
        adultCheck: strictestAdultCheck(found.adultCheck, { state: mark.state, at: 0 }),
      };
    }
    seen.set(id, found);
    return found;
  };
}
