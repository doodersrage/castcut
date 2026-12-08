import 'server-only';

/**
 * An upload is held until the server's own check passes it (2026-12-08): unknown source, so the
 * age check is needed. Its Gallery row is a held stub (the media reader then serves its kept copy
 * to its owner only — they can use it in the app straight away), its register record holds it on
 * every route that sends media out — set even when the row already exists, since a page push
 * can't lift it — and it is queued for the server's check by its kept copy's address.
 */

import { enqueueAdultCheck } from '@/lib/sqlite/adult-check-records';
import { adultOwnerScope, recordAdultHeldPush } from '@/lib/sqlite/adult-held';
import { holdGalleryEntryOnServer } from '@/lib/sqlite/gallery';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';

export const UPLOAD_HOLD_REASON = 'held for the adult check: an upload (brought in from outside)';

export function holdUploadForServerCheck(owner: string, entryId: string, now = Date.now()): void {
  holdGalleryEntryOnServer(owner, entryId, now);
  const stub: ComfyGalleryEntry = {
    id: entryId,
    promptId: '',
    prompt: '',
    comfyUrl: '',
    status: 'completed',
    queuedAt: now,
    images: [],
    adultCheck: {
      state: 'pending',
      sweep: true,
      imported: true,
      reason: UPLOAD_HOLD_REASON,
      at: now,
    },
  };
  recordAdultHeldPush(owner, [stub]);
  enqueueAdultCheck(
    {
      owner: adultOwnerScope(owner),
      ref: `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`,
      need: 'age',
      entryId,
      reason: UPLOAD_HOLD_REASON,
      // Just uploaded: its owner is about to use it.
      used: true,
    },
    now
  );
}
