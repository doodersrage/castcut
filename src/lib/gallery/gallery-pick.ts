/**
 * Whether a Gallery entry may be picked as a plate or a reference (pick mode), and what to say if
 * not. A picture still waiting for its check, withheld, or made from one that is, is never handed
 * on: its copy would carry no hold. Client-safe.
 */
import { adultParentLookup, isGalleryEntryHiddenIn, type AdultParentLookup } from './adult-check';
import { galleryEntryPrimaryMediaKind, type ComfyGalleryEntry } from './comfyui-gallery';

export const GALLERY_PICK_WAITING = 'This picture is still being checked — it can’t be used yet.';

/** Null: it may be picked. Otherwise the reason, for the status line. */
export function galleryPickRefusal(
  entry: ComfyGalleryEntry | null | undefined,
  parentOf?: AdultParentLookup
): string | null {
  if (!entry || entry.status !== 'completed') return 'Pick a completed still image.';
  if (galleryEntryPrimaryMediaKind(entry) !== 'image') {
    return 'Only still images can be picked in this mode.';
  }
  if (isGalleryEntryHiddenIn(entry, parentOf)) return GALLERY_PICK_WAITING;
  return null;
}

/** galleryPickRefusal, its sources looked up among `entries`. */
export function galleryPickRefusalIn(
  entry: ComfyGalleryEntry | null | undefined,
  entries: readonly ComfyGalleryEntry[]
): string | null {
  return galleryPickRefusal(entry, adultParentLookup(entries));
}
