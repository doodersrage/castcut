'use client';

import { useEffect, useState } from 'react';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';

/** How often the line looks again while imports are being checked (besides gallery updates). */
const LOOK_INTERVAL_MS = 15_000;

/**
 * "Checking 120 imported pictures — 40 done" while imported pictures wait for their checks
 * (gallery/import-check-progress.ts); null when none do. Says so when they wait for a run.
 */
export function useImportCheckProgressLine(): string | null {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const read = async () => {
      try {
        const [{ loadComfyGallery }, progress, { sceneRunGoing }] = await Promise.all([
          import('@/lib/gallery/comfyui-gallery'),
          import('@/lib/gallery/import-check-progress'),
          import('@/lib/gallery/auto-vision-tags'),
        ]);
        const now = progress.trackImportCheckProgress(loadComfyGallery());
        let waitingForRun = false;
        if (now) {
          waitingForRun = sceneRunGoing();
          if (!waitingForRun) {
            const response = await fetch('/api/adult-check', { credentials: 'same-origin' });
            if (response.ok) {
              waitingForRun = ((await response.json()) as { runGoing?: boolean }).runGoing === true;
            }
          }
        }
        if (!cancelled) setLine(progress.importCheckProgressLine(now, { waitingForRun }));
      } catch {
        // The next update.
      }
    };
    void read();
    const onUpdate = () => void read();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onUpdate);
    const timer = window.setInterval(onUpdate, LOOK_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onUpdate);
      window.clearInterval(timer);
    };
  }, []);
  return line;
}
