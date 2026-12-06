'use client';

import { useEffect } from 'react';

/** How often the Gallery's adult re-check looks for a held picture. */
const RECHECK_INTERVAL_MS = 60_000;

/**
 * The Gallery's own adult check (gallery/adult-recheck.ts), on every page: one held picture at a
 * time — a legacy 'unchecked' mark, or one held with no page gate to check it — only while the
 * LLM is free. Renders nothing.
 */
export default function GalleryAdultRecheck() {
  useEffect(() => {
    let running = false;
    let cancelled = false;
    // Looked at this round (a held picture with no answer waits for the next round).
    let tried = new Set<string>();
    // Marks sent for their content hash this session (adult-seal-client.ts).
    const sealTried = new Set<string>();
    const look = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        // Every mark tied to its picture's content first: a take whose file changed since its
        // mark is held again, and this pass then checks it.
        const { runAdultSealRound } = await import('@/lib/gallery/adult-seal-client');
        await runAdultSealRound(sealTried);
        const [{ runAdultRecheckOnce }, gallery, client, gate, settings] = await Promise.all([
          import('@/lib/gallery/adult-recheck'),
          import('@/lib/gallery/comfyui-gallery'),
          import('@/lib/gallery/comfyui-gallery-client'),
          import('@/lib/adult/adult-appearance-gate-client'),
          import('@/lib/settings/cache'),
        ]);
        const result = await runAdultRecheckOnce(
          {
            llmFree: async () => {
              try {
                const response = await fetch('/api/adult-check');
                if (!response.ok) return false;
                return ((await response.json()) as { llmFree?: boolean }).llmFree === true;
              } catch {
                return false;
              }
            },
            entries: () => gallery.loadComfyGallery(),
            imageUrl: entry => gallery.galleryEntryPrimaryViewUrl(entry),
            check: imageUrl =>
              gate.checkStillAdultAppearance({
                imageUrl,
                // One look, no redo: anything but a clear adult read withholds it.
                strongTake: true,
                skipBackdrop: true,
                shared: settings.loadSettingsCache().shared,
              }),
            setMark: (promptId, check) => void gallery.setGalleryAdultCheck(promptId, check),
            persist: entry => void client.persistCompletedGalleryMedia(entry),
          },
          tried
        );
        // Everything held was looked at: the next round starts over.
        if (result.status === 'none') tried = new Set();
      } catch {
        // Next round.
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => void look(), RECHECK_INTERVAL_MS);
    const first = window.setTimeout(() => void look(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(first);
    };
  }, []);
  return null;
}
