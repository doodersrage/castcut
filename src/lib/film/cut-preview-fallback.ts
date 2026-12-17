/**
 * A Cut preview whose clip won't load (its file gone, a timeout): that shot plays as its own
 * still for its planned length, and the rest of the preview — the other shots, Music by scene,
 * Room tone — carries on. One clip used to blank the whole preview (Promise.all). Pure.
 */
import type { FilmPlaylistShot } from '../media/kind';
import { clipPiece } from './cut-preview';

/** A clip that couldn't load, as the preview plays it: its still, held for the clip's planned length. */
export function clipFallbackShot(shot: FilmPlaylistShot): FilmPlaylistShot {
  const { durSec } = clipPiece(shot, null);
  return {
    ...shot,
    kind: 'still',
    url: shot.thumbUrl?.trim() ?? '',
    holdSec: Math.round(durSec * 1000) / 1000,
    holdFixed: true,
    motion: 'none',
  };
}

/**
 * The notice for clips that couldn't load, by their shot numbers (1-based, in cut order); null
 * for none. The first is named, the rest counted.
 */
export function unloadedClipsNotice(shotNumbers: readonly number[]): string | null {
  if (!shotNumbers.length) return null;
  const [first, ...rest] = [...shotNumbers].sort((a, b) => a - b);
  if (!rest.length) {
    return `Shot ${first} couldn't load its clip, so its still shows instead. Re-render the clip or keep the still.`;
  }
  return `Shot ${first} and ${rest.length} more couldn't load their clips, so their stills show instead. Re-render the clip or keep the still.`;
}
