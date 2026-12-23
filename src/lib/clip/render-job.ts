import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { ownSaveMadeOf } from '../gallery/own-saves';
import { isAssembledFilmEntry, isVideoLikeEntry, looksLikeVideoUrl } from '../media/kind';

/** The entry is a clip an engine rendered (a WAN clip can be an animated WebP: by its kind). */
function isRenderedClip(entry: ComfyGalleryEntry): boolean {
  if (ownSaveMadeOf(entry) || isAssembledFilmEntry(entry)) return false;
  return (
    isVideoLikeEntry(entry) ||
    entry.images.some(
      image => image.format?.startsWith('video/') || looksLikeVideoUrl(image.filename ?? '')
    )
  );
}

/**
 * The ComfyUI job that rendered a kept copy (voiced, made longer: clip/gallery-keep.ts), read from
 * the Gallery: each copy names the entry it was made from, back to the clip an engine rendered.
 * Undefined when `promptId` is not such a copy (its own id is the render's), or the clip it was
 * made from is no longer in the Gallery. Pure.
 */
export function keptCopyRenderJob(
  promptId: string | undefined,
  gallery: readonly ComfyGalleryEntry[]
): string | undefined {
  const id = promptId?.trim();
  if (!id) return undefined;
  let entry = gallery.find(item => item.promptId === id);
  const seen = new Set<string>();
  while (entry && ownSaveMadeOf(entry) === 'source' && !seen.has(entry.id)) {
    seen.add(entry.id);
    const parentId: string | undefined = entry.parentGalleryEntryId;
    entry = parentId ? gallery.find(item => item.id === parentId) : undefined;
  }
  if (!entry || !seen.size || !isRenderedClip(entry)) return undefined;
  return entry.promptId?.trim() || undefined;
}
