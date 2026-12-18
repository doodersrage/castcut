/**
 * The addresses the server is asked about before a take's pictures leave the page
 * (page-export-held.ts), as its ZIP asks: the take itself (its kept copy, judged as the server ZIP
 * judges it), each picture as it will be fetched, and — where that is the kept copy — each
 * picture's engine file too. Client-safe.
 */
import { galleryEntryDownloadUrls, type ComfyGalleryEntry } from './comfyui-gallery';
import { buildComfyViewPath } from '../comfyui/outputs';
import { durableGalleryOriginalUrl, isDurableGalleryMediaUrl } from './media-client';
import { heldReasonOf, type HeldReason, type ServerHeldAnswer } from './page-export-held';

/** For the whole take, or only the pictures at `indexes`. */
export function galleryTakeAskAddresses(
  entry: ComfyGalleryEntry,
  indexes?: readonly number[]
): string[] {
  const { fetched, marksOnly } = takeAddresses(entry, indexes);
  return [durableGalleryOriginalUrl(entry.id), ...fetched, ...marksOnly];
}

/**
 * Why this take (or the pictures at `indexes`) stays out of a file built in the page, from the
 * server's answer to galleryTakeAskAddresses; null when it may go. An engine file asked about only
 * for its marks (its picture comes from the kept copy) is not held for being unreadable just now:
 * the server's ZIP packs the kept copy without reading it.
 */
export function galleryTakeHeldReason(
  answer: ServerHeldAnswer,
  entry: ComfyGalleryEntry,
  indexes?: readonly number[]
): HeldReason | null {
  const { marksOnly } = takeAddresses(entry, indexes);
  return heldReasonOf(answer, galleryTakeAskAddresses(entry, indexes), { marksOnly });
}

function takeAddresses(
  entry: ComfyGalleryEntry,
  indexes?: readonly number[]
): { fetched: string[]; marksOnly: string[] } {
  const all = galleryEntryDownloadUrls(entry).url;
  const picked = indexes ? indexes.map(index => all[index] ?? '') : all;
  const images = indexes ? indexes.map(index => entry.images[index]) : entry.images;
  const fetched = picked.filter(Boolean);
  return {
    fetched,
    // Each engine file at the address the server reads ComfyUI files by (/api/comfyui/view): its
    // marks match by file, and one no one could be traced to is read there, which starts its
    // picture check. (The archive's bare `/view?…` form would be fetched from the server's own
    // address, find nothing there, and never be checked.)
    marksOnly: fetched.some(isDurableGalleryMediaUrl)
      ? images
          .filter((image): image is NonNullable<typeof image> => Boolean(image?.filename?.trim()))
          .map(image => buildComfyViewPath(entry.comfyUrl, image))
          .filter(url => !fetched.includes(url))
      : [],
  };
}
