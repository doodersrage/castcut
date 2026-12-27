/**
 * A film's sounds, as the held list is asked about them. They are kept with the film's shots as
 * items of their own (adult-check.ts adultFilmRefsOf: a shot's line right after it, the film's own
 * sounds last); read back here, a line belongs to its shot again, so no shot is counted or named
 * twice. A sound is asked about by its record, never as a picture. Pure.
 */
import {
  isAdultFilmSound,
  type AdultFilmRefs,
  type AdultMediaRef,
  type AdultShotLike,
} from '../gallery/adult-check';
import { heardEffects, type CutSoundOptions } from '../video/cut-sound';

/** A film's own sound, asked about beside its logo: never counted among the shots that wait. */
export type FilmSoundRef = AdultMediaRef & { sound: true };

const SOUND_FILE = /\.(?:wav|mp3|flac|ogg|oga|opus|m4a|aac)$/i;

/** Is this file a sound, by its name or type? A kept voice's clip is one (its picture is empty). */
export const isSoundFile = (filename: string, contentType?: string | null): boolean =>
  /^audio\//i.test(contentType ?? '') ||
  SOUND_FILE.test(filename) ||
  /^castcut-voice-anchor\b.*\.mp4$/i.test(filename);

/** Is this a `data:` address, as an address reader reads it? */
export function isInlineAddress(address: string | null | undefined): address is string {
  try {
    return new URL((address ?? '').trim().slice(0, 100)).protocol === 'data:';
  } catch {
    return false;
  }
}

/** A film's shots, each with a title, as the refusal names it. */
export function titledShots<T extends { title?: string | null }>(shots: readonly T[]): T[] {
  return shots.map((shot, at) => ({ ...shot, title: shot.title?.trim() || `Shot ${at + 1}` }));
}

/**
 * A kept film's shots with their lines, and the film's other sounds: the items the server marked as
 * sounds as it wrote the list. Any other item is a shot: a list kept
 * before has no sound in it.
 */
export function filmPartsOf(refs: AdultFilmRefs): {
  shots: AdultShotLike[];
  sounds: FilmSoundRef[];
} {
  const shots: AdultShotLike[] = [];
  const sounds: FilmSoundRef[] = [];
  for (const item of refs.shots) {
    if (!isAdultFilmSound(item)) {
      const { sound: _sound, ...shot } = item;
      shots.push(shot);
      continue;
    }
    const before = shots.at(-1);
    if (item.title && before?.title === item.title && !before.narrationUrl) {
      before.narrationUrl = item.url;
    } else sounds.push({ url: item.url!, sound: true });
  }
  return { shots, sounds };
}

/** The sounds a film plays under its shots: the music, the ambience and the effects. */
export function filmSoundRefs(film: {
  audioBedUrl?: string | null;
  sound?: CutSoundOptions | null;
}): FilmSoundRef[] {
  return [
    film.audioBedUrl,
    film.sound?.ambienceUrl,
    ...heardEffects(film.sound).map(effect => effect.url),
  ].flatMap(url => (url?.trim() ? [{ url: url.trim(), sound: true as const }] : []));
}
