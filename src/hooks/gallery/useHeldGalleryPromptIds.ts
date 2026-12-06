'use client';

import { useEffect, useState } from 'react';
import { heldGalleryPromptIds } from '@/lib/gallery/adult-check';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';

/**
 * The prompt ids the adult check holds or withheld (a legacy 'unchecked' take too), kept current
 * as the Gallery changes: a card leaves those takes out (scenes.ts shownSceneTakes).
 */
export function useHeldGalleryPromptIds(): ReadonlySet<string> {
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let cancelled = false;
    const read = () => {
      void import('@/lib/gallery/comfyui-gallery').then(({ loadComfyGallery }) => {
        if (!cancelled) setHeld(heldGalleryPromptIds(loadComfyGallery()));
      });
    };
    read();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, read);
    return () => {
      cancelled = true;
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, read);
    };
  }, []);
  return held;
}
