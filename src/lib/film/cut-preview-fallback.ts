/**
 * A Cut preview whose clip won't load (its file gone, a timeout): that shot plays as its own
 * still for its planned length; a still that won't load holds black for its planned length. The
 * rest of the preview — the other shots, Music by scene, Room tone — carries on. One missing
 * file used to blank the whole preview (Promise.all). Pure.
 */
import type { FilmPlaylistShot } from '../media/kind';
import { clipPiece } from './cut-preview';

/**
 * A clip that couldn't load, as the preview plays it and the film renders it (cut-missing-export.ts):
 * its still, held for the clip's planned length. The clip's own line goes with it — its only
 * recording was the clip's file, so it can't be heard, and a subtitle for words nobody says would
 * mislead (#504 review). A voice-over over the slot (`narrationUrl`) and its words stay.
 */
export function clipFallbackShot<S extends FilmPlaylistShot>(shot: S): S {
  const { durSec } = clipPiece(shot, null);
  const still: S = {
    ...shot,
    kind: 'still',
    url: shot.thumbUrl?.trim() ?? '',
    holdSec: Math.round(durSec * 1000) / 1000,
    holdFixed: true,
    motion: 'none',
  };
  delete still.spoken;
  return still;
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

/** The notice for stills that couldn't load (their slots hold black); null for none. */
export function unloadedStillsNotice(shotNumbers: readonly number[]): string | null {
  if (!shotNumbers.length) return null;
  const [first, ...rest] = [...shotNumbers].sort((a, b) => a - b);
  if (!rest.length) {
    return `Shot ${first} couldn't load its still, so its slot shows black instead. Relink the shot or re-render the still.`;
  }
  return `Shot ${first} and ${rest.length} more couldn't load their stills, so their slots show black instead. Relink the shots or re-render the stills.`;
}

/** The notice for narration lines that couldn't load (their shots play silent); null for none. */
export function unloadedVoicesNotice(shotNumbers: readonly number[]): string | null {
  if (!shotNumbers.length) return null;
  const [first, ...rest] = [...shotNumbers].sort((a, b) => a - b);
  if (!rest.length) {
    return `Shot ${first} couldn't load its narration line, so it plays without that voice. Record narration again if it stays silent.`;
  }
  return `Shot ${first} and ${rest.length} more couldn't load their narration lines, so they play without those voices. Record narration again if they stay silent.`;
}

/** The preview's notice for missing media: clips, stills, then narration lines, each when it applies. */
export function unloadedMediaNotice(input: {
  clips: readonly number[];
  stills: readonly number[];
  voices?: readonly number[];
}): string | null {
  const parts = [
    unloadedClipsNotice(input.clips),
    unloadedStillsNotice(input.stills),
    unloadedVoicesNotice(input.voices ?? []),
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(' ') : null;
}
