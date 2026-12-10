/**
 * The Queue page's lists, from the whole gallery (where a take's sources are looked up): jobs
 * still queued or rendering, the latest failures, and the latest finished takes. A take the
 * Gallery hides (adult-check.ts: held, withheld, unchecked, or made from such a take) keeps its
 * row in Active and Failed — status, progress, Cancel, Retry — without its prompt, pictures or
 * live preview, and isn't listed under Recent. The rows' buttons act on the take as stored
 * (`source`), never on the stripped row.
 */
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import {
  galleryJobsAsListed,
  withoutHiddenGalleryEntries,
  type ListedGalleryJob,
} from '@/lib/gallery/adult-check';

/** Failures listed at most. */
export const QUEUE_FAILED_MAX = 30;
/** Finished takes listed at most. */
export const QUEUE_RECENT_MAX = 20;

export type QueueJobLists = {
  pending: ListedGalleryJob[];
  failed: ListedGalleryJob[];
  recent: ComfyGalleryEntry[];
  /** The take as stored behind a listed row (for Retry, Run next, Cancel and the fixes). */
  source: (entry: Pick<ComfyGalleryEntry, 'id'>) => ComfyGalleryEntry | null;
};

export function queueJobLists(entries: readonly ComfyGalleryEntry[]): QueueJobLists {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return {
    pending: galleryJobsAsListed(
      entries.filter(entry => entry.status === 'pending' || entry.status === 'running'),
      entries
    ),
    failed: galleryJobsAsListed(
      entries.filter(entry => entry.status === 'error').slice(0, QUEUE_FAILED_MAX),
      entries
    ),
    recent: withoutHiddenGalleryEntries(
      entries.filter(entry => entry.status === 'completed'),
      entries
    ).slice(0, QUEUE_RECENT_MAX),
    source: entry => byId.get(entry.id) ?? null,
  };
}
