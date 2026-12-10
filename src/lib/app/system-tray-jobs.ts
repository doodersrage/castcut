/**
 * The generations the system tray lists: the gallery's takes still queued or rendering, running
 * first, then by queue place, newest first. A take the Gallery hides (adult-check.ts) keeps its
 * row — progress and Cancel — without its prompt, pictures or live preview.
 */
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { galleryJobsAsListed, type ListedGalleryJob } from '@/lib/gallery/adult-check';

function sortActiveGalleryJobs(entries: ListedGalleryJob[]): ListedGalleryJob[] {
  return [...entries].sort((left, right) => {
    if (left.status === 'running' && right.status !== 'running') {
      return -1;
    }
    if (right.status === 'running' && left.status !== 'running') {
      return 1;
    }
    const leftPos = left.queuePosition ?? Number.MAX_SAFE_INTEGER;
    const rightPos = right.queuePosition ?? Number.MAX_SAFE_INTEGER;
    if (leftPos !== rightPos) {
      return leftPos - rightPos;
    }
    return right.queuedAt - left.queuedAt;
  });
}

/** The tray's generations, from the whole gallery (where a take's sources are looked up). */
export function activeTrayGalleryJobs(gallery: readonly ComfyGalleryEntry[]): ListedGalleryJob[] {
  return sortActiveGalleryJobs(
    galleryJobsAsListed(
      gallery.filter(entry => entry.status === 'pending' || entry.status === 'running'),
      gallery
    )
  );
}
