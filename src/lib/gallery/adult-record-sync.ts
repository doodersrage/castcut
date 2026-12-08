/**
 * The page's half of the server's record of adult checks (adult/adult-check-record.ts): which
 * held Gallery entries to ask the server about, and what its answer sets on the page's mark —
 * display only. The server's check decides; the page never lifts a hold on its own word.
 * Pure — the component (AdultServerRecordSync) runs it.
 */

import type { AdultRecordAnswer } from '../adult/adult-check-record';
import { isGalleryEntryHidden, type GalleryAdultCheck } from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

/** At most this many held entries per round. */
export const ADULT_RECORD_SYNC_BATCH = 60;

export type AdultRecordSyncItem = { promptId: string; entryId: string; ref: string };

/** The app address the server knows a held entry by: its first file, or its kept copy. */
export function adultRecordSyncRef(entry: ComfyGalleryEntry): string | null {
  const first = entry.images?.[0];
  if (first?.filename?.trim()) {
    const params = new URLSearchParams({
      filename: first.filename.trim(),
      subfolder: first.subfolder?.trim() ?? '',
      type: first.type?.trim() || 'output',
    });
    return `/api/comfyui/view?${params.toString()}`;
  }
  if (entry.durableOriginalPath || entry.sourceImageUrl?.startsWith('/api/gallery/media/')) {
    return `/api/gallery/media/${encodeURIComponent(entry.id)}?variant=original`;
  }
  return null;
}

/**
 * The held entries to ask about: pending (a page gate's, the picture check's, an import's, one
 * inherited from a reference) or withheld only because the check couldn't run — never a take
 * still rendering, never one withheld by a check.
 */
export function adultRecordSyncItems(entries: readonly ComfyGalleryEntry[]): AdultRecordSyncItem[] {
  const items: AdultRecordSyncItem[] = [];
  for (const entry of entries) {
    if (items.length >= ADULT_RECORD_SYNC_BATCH) break;
    const check = entry.adultCheck;
    if (!check || !isGalleryEntryHidden(entry) || entry.status !== 'completed') continue;
    const waiting =
      check.state === 'pending' ||
      check.state === 'unchecked' ||
      (check.state === 'withheld' && check.cause === 'unchecked');
    if (!waiting || !entry.promptId?.trim()) continue;
    const ref = adultRecordSyncRef(entry);
    if (!ref) continue;
    items.push({ promptId: entry.promptId, entryId: entry.id, ref });
  }
  return items;
}

/**
 * What the server's answer sets on the entry: passed (the server's check passed it and nothing
 * holds it), withheld (its check withheld it); null — leave the page's mark — while it waits,
 * is on the administrator's list, or never reached the server.
 */
export function adultRecordSyncMark(
  item: AdultRecordSyncItem,
  answer: AdultRecordAnswer | undefined
): Omit<GalleryAdultCheck, 'at'> | null {
  void item;
  if (answer?.state === 'passed') {
    return { state: 'passed', reason: answer.reason ?? 'checked on the server' };
  }
  if (answer?.state === 'withheld') {
    return {
      state: 'withheld',
      reason: answer.reason ?? 'withheld by the adult check',
      cause: 'age',
    };
  }
  return null;
}
