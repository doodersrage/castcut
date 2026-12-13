/**
 * A sound-only line ("Haaah...", "Mmm...") raised to sit just under the film's spoken lines
 * (owner 2026-12-12: "raise sound-only clips to sit just under the character's spoken level";
 * then "closer" than 2 LU under; after listening, 1 LU under with the cap lowered to +10 dB,
 * 2026-12-13, "1a A, 1b B"). H3 makes a sound-only line without the
 * voice recording (#280), and those sounds came out 3–15 LU under the spoken lines.
 *
 * Applied where the film is put together (server-encode.ts, each clip's own sound) and, the same
 * gain, in Cut's monitor (useCutPreview.ts, through Web Audio): never written into the clip, so
 * the take keeps its own sound. Pure: the film build and the page's levels route
 * (sound-line-raise-server.ts) both work out each clip's raise here, so the two can't differ.
 */

import { loudnessPassFilter } from '../video/film-finish';
import { lineSounds, soundLevelSays, type SoundLevel } from './sound-line';

/** The reference when a film has no spoken clip to read: H3's spoken lines (−13.1 to −14.1). */
export const SOUND_LINE_SPOKEN_FALLBACK_LUFS = -14;

/**
 * How far under the spoken lines a sound sits (LU). The owner's first listen was at 2 LU under;
 * they asked for closer (2026-12-12, "2a b").
 */
export const SOUND_LINE_UNDER_LU = 1;

/**
 * The most a sound is raised (dB): more brings the room's hiss up with it. The owner first kept
 * +15 ("2b a"), then lowered it to +10 after listening (2026-12-13, "1b B"); a sound that needs
 * more stays under its target.
 */
export const SOUND_LINE_MAX_RAISE_DB = 10;

/** The raised sound's true-peak ceiling (dBTP), as the scene lines' and dubs' own. */
export const SOUND_LINE_PEAK_DBTP = -1.5;

/** Under this a raise is left out (dB): nothing anyone would hear. */
const SOUND_LINE_MIN_RAISE_DB = 0.1;

/** ebur128 reads a clip with nothing over its gate as −70 LUFS: no loudness to raise from. */
const NO_LOUDNESS_LUFS = -69.9;

/** A clip's sound as ffmpeg's ebur128 reads it: integrated loudness and true peak. */
export type ClipLoudness = { lufs: number; truePeakDbtp: number };

/**
 * What the film build reads of a clip: its loudness and, for a sound-only line, its level as the
 * heard check reads it (sound-line.ts soundLevel). Null parts: it couldn't be read.
 */
export type SoundLineReading = { loudness: ClipLoudness | null; level: SoundLevel | null };

/** Why a sound-only clip was not raised. */
export type SoundLineHeld = 'too-quiet' | 'room-tone' | 'unreadable' | 'at-target';

/** A sound-only clip's raise, or why it has none. */
export type SoundLineRaise =
  | {
      raised: true;
      /** The gain (dB), at most SOUND_LINE_MAX_RAISE_DB. */
      gainDb: number;
      /** The true-peak limiter's ceiling (dBTP) when the gain takes the peaks over it; else null. */
      limitDbtp: number | null;
      /** The gain hit SOUND_LINE_MAX_RAISE_DB (the sound stays under its target). */
      capped: boolean;
      targetLufs: number;
    }
  | { raised: false; held: SoundLineHeld };

/** A shot as the raise reads it (FilmPlaylistShot's own fields). */
export type SoundLineShot = { kind: string; spoken?: string };

/**
 * A shot's part in the raise: `sound` — a clip whose line is only a sound (lineSounds), raised;
 * `spoken` — a clip with a spoken line, the reference; null — neither (a still, a clip with no
 * line). A line and its reply together ("Mmm... — Yes.") are spoken: the sound shares its clip.
 */
export function soundLineRole(shot: SoundLineShot): 'sound' | 'spoken' | null {
  if (shot.kind !== 'clip') return null;
  const spoken = shot.spoken?.trim() ?? '';
  if (!spoken) return null;
  return lineSounds(spoken) ? 'sound' : 'spoken';
}

const readable = (loudness: ClipLoudness | null | undefined): loudness is ClipLoudness =>
  Boolean(loudness) &&
  Number.isFinite(loudness!.lufs) &&
  loudness!.lufs > NO_LOUDNESS_LUFS &&
  Number.isFinite(loudness!.truePeakDbtp);

/** The middle of the film's spoken clips' loudness (LUFS); the fallback with none read. */
export function spokenReferenceLufs(spoken: ReadonlyArray<ClipLoudness | null>): number {
  const values = spoken
    .filter(readable)
    .map(loudness => loudness.lufs)
    .sort((a, b) => a - b);
  if (!values.length) return SOUND_LINE_SPOKEN_FALLBACK_LUFS;
  const middle = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
  return Number(median.toFixed(2));
}

/**
 * One sound-only clip's raise against the spoken reference. Its level is judged first, as the
 * heard check judges it (soundLevelSays, before any gain): too quiet or only room tone is never
 * raised, so silence isn't brought up into a sound. Raise only — a clip at or over its target
 * keeps its level — at most SOUND_LINE_MAX_RAISE_DB, with the true-peak limiter at
 * SOUND_LINE_PEAK_DBTP only when the gain takes its peaks over.
 */
export function soundLineRaise(reading: SoundLineReading, referenceLufs: number): SoundLineRaise {
  if (!reading.level) return { raised: false, held: 'unreadable' };
  const says = soundLevelSays(reading.level);
  if (says !== 'sound') return { raised: false, held: says };
  if (!readable(reading.loudness)) return { raised: false, held: 'unreadable' };
  const targetLufs = Number((referenceLufs - SOUND_LINE_UNDER_LU).toFixed(2));
  const wanted = targetLufs - reading.loudness.lufs;
  if (!(wanted >= SOUND_LINE_MIN_RAISE_DB)) return { raised: false, held: 'at-target' };
  const capped = wanted > SOUND_LINE_MAX_RAISE_DB;
  const gainDb = Number(Math.min(wanted, SOUND_LINE_MAX_RAISE_DB).toFixed(2));
  return {
    raised: true,
    gainDb,
    limitDbtp:
      reading.loudness.truePeakDbtp + gainDb > SOUND_LINE_PEAK_DBTP ? SOUND_LINE_PEAK_DBTP : null,
    capped,
    targetLufs,
  };
}

/** What the raise did across a film: the note after a render. */
export type SoundLineRaiseCounts = {
  raised: number;
  capped: number;
  limited: number;
  held: Record<Exclude<SoundLineHeld, 'at-target'>, number>;
  atTarget: number;
  referenceLufs: number;
  /** The reference is the fallback: no spoken clip could be read. */
  fallback: boolean;
};

/** A film's raises, one per shot (null: not a sound-only clip), with the counts. */
export type SoundLinePlan = {
  raises: Array<SoundLineRaise | null>;
  counts: SoundLineRaiseCounts;
};

/**
 * Every shot's raise from what was read of it (`readings[i]`: null for a shot not read — no
 * role, or its file couldn't be fetched). The reference is worked out once, over the whole film.
 */
export function planSoundLineRaises(
  shots: ReadonlyArray<SoundLineShot>,
  readings: ReadonlyArray<SoundLineReading | null | undefined>
): SoundLinePlan {
  const roles = shots.map(soundLineRole);
  const spoken = roles.flatMap((role, i) =>
    role === 'spoken' ? [readings[i]?.loudness ?? null] : []
  );
  const fallback = !spoken.some(readable);
  const referenceLufs = spokenReferenceLufs(spoken);
  const counts: SoundLineRaiseCounts = {
    raised: 0,
    capped: 0,
    limited: 0,
    held: { 'too-quiet': 0, 'room-tone': 0, unreadable: 0 },
    atTarget: 0,
    referenceLufs,
    fallback,
  };
  const raises = roles.map((role, i): SoundLineRaise | null => {
    if (role !== 'sound') return null;
    const raise = soundLineRaise(readings[i] ?? { loudness: null, level: null }, referenceLufs);
    if (raise.raised) {
      counts.raised += 1;
      if (raise.capped) counts.capped += 1;
      if (raise.limitDbtp !== null) counts.limited += 1;
    } else if (raise.held === 'at-target') {
      counts.atTarget += 1;
    } else {
      counts.held[raise.held] += 1;
    }
    return raise;
  });
  return { raises, counts };
}

/**
 * The raise as an ffmpeg chain (comma-terminated, for a clip's sound in a filter_complex): the
 * film's own gain-and-limiter pass (film-finish.ts loudnessPassFilter); '' with no raise.
 */
export function soundLineRaiseFilter(raise: SoundLineRaise | null | undefined): string {
  if (!raise?.raised) return '';
  return `${loudnessPassFilter(raise.gainDb, raise.limitDbtp)},`;
}

/** The raise as a gain factor (Web Audio's GainNode in Cut's monitor); 1 with no raise. */
export function soundLineLinearGain(raise: SoundLineRaise | null | undefined): number {
  return raise?.raised ? 10 ** (raise.gainDb / 20) : 1;
}

const HELD_WORDS: Record<Exclude<SoundLineHeld, 'at-target'>, string> = {
  'too-quiet': 'too quiet',
  'room-tone': 'only room tone',
  unreadable: 'its sound couldn’t be read',
};

/**
 * The raise in a sentence for the render's notes; null when the film has no sound-only clip.
 * "raised 2 sound-only lines to sit just under the spoken lines (−13.7 LUFS): 1 limited, 1 at
 * the +10 dB cap; 1 not raised: too quiet".
 */
export function soundLineRaiseNote(counts: SoundLineRaiseCounts): string | null {
  const heldTotal = Object.values(counts.held).reduce((sum, value) => sum + value, 0);
  if (counts.raised + heldTotal + counts.atTarget === 0) return null;
  const db = (value: number) => value.toFixed(1).replace('-', '−');
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const reference = counts.fallback
    ? `${db(counts.referenceLufs)} LUFS, no spoken clip to read`
    : `${db(counts.referenceLufs)} LUFS`;
  const parts: string[] = [];
  if (counts.raised) {
    const how = [
      counts.limited ? `${counts.limited} limited` : '',
      counts.capped ? `${counts.capped} at the +${SOUND_LINE_MAX_RAISE_DB} dB cap` : '',
    ].filter(Boolean);
    parts.push(
      `raised ${plural(counts.raised, 'sound-only line')} to sit just under the spoken lines (${reference})${how.length ? `: ${how.join(', ')}` : ''}`
    );
  }
  if (counts.atTarget) parts.push(`${counts.atTarget} already as loud, left as is`);
  const held = (Object.keys(HELD_WORDS) as Array<keyof typeof HELD_WORDS>)
    .filter(key => counts.held[key] > 0)
    .map(key => `${counts.held[key]} ${HELD_WORDS[key]}`);
  if (held.length) parts.push(`${heldTotal} not raised: ${held.join(', ')}`);
  return parts.join('; ');
}

/** The most shots the monitor's levels route takes in one ask. */
export const SOUND_LINE_LEVELS_MAX_SHOTS = 600;

/** A shot the monitor's levels route reads (FilmPlaylistShot's own fields). */
export type SoundLineLevelsShot = SoundLineShot & { url: string; entryId?: string };

/**
 * The shots the monitor sends (untrusted): each with its url, kind, line and entry; null when it
 * isn't a list of them, or too many.
 */
export function soundLineLevelsShots(raw: unknown): SoundLineLevelsShot[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SOUND_LINE_LEVELS_MAX_SHOTS) {
    return null;
  }
  const text = (value: unknown, max: number) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';
  return raw.map(entry => {
    const shot = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const entryId = text(shot.entryId, 200);
    const spoken = text(shot.spoken, 2000);
    return {
      url: text(shot.url, 4000),
      kind: shot.kind === 'clip' ? 'clip' : 'still',
      ...(spoken ? { spoken } : {}),
      ...(entryId ? { entryId } : {}),
    };
  });
}

/** A raise as the monitor's levels route answers it (untrusted JSON), or null. */
export function normalizeSoundLineRaise(raw: unknown): SoundLineRaise | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.raised !== true) return null;
  const gainDb = Number(value.gainDb);
  if (!Number.isFinite(gainDb) || gainDb <= 0 || gainDb > SOUND_LINE_MAX_RAISE_DB) return null;
  const limit = value.limitDbtp === null ? null : Number(value.limitDbtp);
  return {
    raised: true,
    gainDb,
    limitDbtp: limit !== null && Number.isFinite(limit) ? limit : null,
    capped: value.capped === true,
    targetLufs: Number.isFinite(Number(value.targetLufs)) ? Number(value.targetLufs) : 0,
  };
}

/** The levels route's `unraised` when the server has no ffmpeg to measure the clips with. */
export const SOUND_LINE_RAISES_NO_FFMPEG = 'no-ffmpeg';
