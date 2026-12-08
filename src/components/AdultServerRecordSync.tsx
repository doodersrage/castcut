'use client';

import { useEffect } from 'react';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import {
  adultRecordSyncItems,
  adultRecordSyncMark,
  type AdultRecordSyncItem,
} from '@/lib/gallery/adult-record-sync';
import type { AdultRecordAnswer } from '@/lib/adult/adult-check-record';

/** How often held pictures are asked about (besides Gallery updates). */
const SYNC_INTERVAL_MS = 30_000;

/**
 * Shows what the server's record says about this page's held pictures (2026-12-08): the server's
 * check decides — this only applies its answer to the page's Gallery marks (display), so a
 * picture the server passed shows, and one it withheld stays withheld. Asking also tells the
 * server which held pictures are in use here (they are checked first). Off with server storage
 * off (409): the page's own marks are all there is then.
 */
export default function AdultServerRecordSync() {
  useEffect(() => {
    let cancelled = false;
    let storageOff = false;
    let running = false;
    const sync = async () => {
      if (cancelled || storageOff || running) return;
      running = true;
      try {
        const { loadComfyGallery, setGalleryAdultCheck } =
          await import('@/lib/gallery/comfyui-gallery');
        const items: AdultRecordSyncItem[] = adultRecordSyncItems(loadComfyGallery());
        if (items.length === 0) return;
        const response = await fetch('/api/adult-check/record', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            items: items.map(item => ({ ref: item.ref, entryId: item.entryId })),
          }),
        });
        if (response.status === 409) {
          storageOff = true;
          return;
        }
        if (!response.ok) return;
        const data = (await response.json().catch(() => ({}))) as {
          answers?: AdultRecordAnswer[];
        };
        (data.answers ?? []).forEach((answer, index) => {
          const item = items[index];
          const mark = item ? adultRecordSyncMark(item, answer) : null;
          if (item && mark) setGalleryAdultCheck(item.promptId, mark);
        });
      } catch {
        // Not reachable now: asked again on the next round.
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => void sync(), SYNC_INTERVAL_MS);
    const onUpdate = () => void sync();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onUpdate);
    const first = window.setTimeout(() => void sync(), 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(first);
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onUpdate);
    };
  }, []);
  return null;
}
