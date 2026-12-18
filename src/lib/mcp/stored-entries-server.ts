import 'server-only';

import type { AdultMarked, AdultParentLookup } from '@/lib/gallery/adult-check';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { decodeJson, getStudioDb } from '@/lib/sqlite/studio-db';

/**
 * The owner's entries by id, read as stored — held ones included, since a held source is exactly
 * what must keep an entry made from it out. A row that won't decode counts as pending (fail closed).
 */
export function storedParentLookup(owner: string): AdultParentLookup {
  const stmt = getStudioDb().prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?');
  const seen = new Map<string, AdultMarked | undefined>();
  return id => {
    if (seen.has(id)) return seen.get(id);
    const row = stmt.get(owner, id) as { json?: unknown } | undefined;
    let found: AdultMarked | undefined;
    if (row) {
      try {
        found = typeof row.json === 'string' ? decodeJson<ComfyGalleryEntry>(row.json) : undefined;
      } catch {
        found = undefined;
      }
      if (!found?.id) found = { id, adultCheck: { state: 'pending', at: 0 } };
    }
    seen.set(id, found);
    return found;
  };
}
