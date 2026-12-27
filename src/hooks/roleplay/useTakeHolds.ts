'use client';

import { useSyncExternalStore } from 'react';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import { galleryReadState, getGalleryCache, type GalleryReadState } from '@/lib/gallery/db-store';
import { takeHolds, type TakeHolds } from '@/lib/story/shown-takes';

const NOTHING_READ = takeHolds([], 'part');

function subscribe(onChange: () => void): () => void {
  window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
  return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
}

let last: { gallery: ComfyGalleryEntry[]; read: GalleryReadState; holds: TakeHolds } | null = null;
/** One look at the Gallery for all of a story's cards. */
function currentHolds(): TakeHolds {
  const gallery = getGalleryCache();
  const read = galleryReadState();
  if (last?.gallery !== gallery || last.read !== read) {
    last = { gallery, read, holds: takeHolds(gallery, read) };
  }
  return last.holds;
}

/** Which of a story's takes the Gallery holds, kept current as it changes. */
export function useTakeHolds(): TakeHolds {
  return useSyncExternalStore(subscribe, currentHolds, () => NOTHING_READ);
}
