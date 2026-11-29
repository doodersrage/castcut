import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import type { GalleryLightboxPlaylist } from '@/lib/gallery/comfyui-gallery';

/** Build ImageLightboxState from a playlist + index, or null when the playlist is empty. */
export function buildLightboxStateFromPlaylist(
  playlist: GalleryLightboxPlaylist,
  index: number
): ImageLightboxState | null {
  if (playlist.images.length === 0) {
    return null;
  }
  const safeIndex = Math.min(Math.max(index, 0), playlist.images.length - 1);
  return {
    slideKeys: playlist.slideKeys,
    images: playlist.images,
    thumbImages: playlist.thumbImages,
    originalImages: playlist.originalImages,
    downloadUrls: playlist.downloadUrls,
    downloadFilenames: playlist.downloadFilenames,
    titles: playlist.titles,
    mediaKinds: playlist.mediaKinds,
    index: safeIndex,
    title: playlist.titles[safeIndex],
  };
}

/** What the player last did to the open picture's entry from the viewer itself. */
export type LightboxOwnAction = { entryId: string; kind: 'changed' | 'removed' };

const entryIdOfSlide = (key: string) => key.slice(0, key.lastIndexOf('#'));

/**
 * The open viewer on a list that changed (a render landed, a sync, a filter): the same picture,
 * wherever it is now — never whatever took its place, or a rating goes on another picture.
 *
 * Its picture gone from the list: when the player's own action in the viewer took it out (removed
 * it, or rated it out of the filter), the next picture still listed, so reviewing goes on. Else
 * null: the viewer closes. Pure.
 */
export function followLightboxPicture(
  open: ImageLightboxState,
  playlist: GalleryLightboxPlaylist,
  options: { ownAction: LightboxOwnAction | null; inGallery: (entryId: string) => boolean }
): ImageLightboxState | null {
  const keys = open.slideKeys ?? [];
  const key = keys[open.index];
  if (!key) return null;
  const at = playlist.slideKeys.indexOf(key);
  if (at >= 0) return buildLightboxStateFromPlaylist(playlist, at);

  const entryId = entryIdOfSlide(key);
  // The entry is still listed with fewer pictures: its last one.
  const sameEntry = playlist.slideKeys.findLastIndex(item => entryIdOfSlide(item) === entryId);
  if (sameEntry >= 0) return buildLightboxStateFromPlaylist(playlist, sameEntry);

  const { ownAction, inGallery } = options;
  const own =
    ownAction?.entryId === entryId && (ownAction.kind === 'removed' || inGallery(entryId));
  if (!own) return null;
  const listed = new Map(playlist.slideKeys.map((item, index) => [item, index]));
  const neighbour =
    keys.slice(open.index + 1).find(item => listed.has(item)) ??
    keys.slice(0, open.index).findLast(item => listed.has(item));
  // None of the old list is left (Show parent, Show derivatives): the new list's first.
  return buildLightboxStateFromPlaylist(playlist, neighbour ? listed.get(neighbour)! : 0);
}
