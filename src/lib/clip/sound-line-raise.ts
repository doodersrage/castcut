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

import { speechBursts } from '../audio/line-fit';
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
 * Where in a clip's file a shared clip's sound is (issue #307): file seconds, `endSec` null to the
 * end of the file. Worked out from the clip's sound each time it is read, never stored.
 */
export type SoundLineWindow = { startSec: number; endSec: number | null };

/**
 * A shared clip's sound part, read on its own (sharedSoundWindow), and its spoken part's loudness
 * (`spoken`: the spoken stretch alone — the sound is never raised over its own line, #328).
 */
export type SharedSoundReading = {
  window: SoundLineWindow;
  loudness: ClipLoudness | null;
  level: SoundLevel | null;
  spoken: ClipLoudness | null;
};

/** A shared clip's two parts in its file (sharedSoundSplit): the sound's window, the spoken one. */
export type SharedSoundSplit = { sound: SoundLineWindow; spoken: SoundLineWindow };

/**
 * What the film build reads of a clip: its loudness and, for a sound-only line, its level as the
 * heard check reads it (sound-line.ts soundLevel). Null parts: it couldn't be read. A shared clip
 * (soundLineRole 'shared') also has its sound part read on its own: `shared`, null when the clip's
 * sound couldn't be split into the line and its reply, unset when its samples couldn't be read.
 */
export type SoundLineReading = {
  loudness: ClipLoudness | null;
  level: SoundLevel | null;
  shared?: SharedSoundReading | null;
};

/**
 * Why a sound-only clip was not raised. `unsplit`: the sound shares its clip with a spoken line
 * and the two couldn't be told apart by time (sharedSoundWindow), so neither is raised.
 */
export type SoundLineHeld = 'too-quiet' | 'room-tone' | 'unreadable' | 'unsplit' | 'at-target';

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
      /**
       * Only this part of the clip (a sound sharing its clip with a spoken line, #307); unset:
       * the whole clip.
       */
      window?: SoundLineWindow;
    }
  | { raised: false; held: SoundLineHeld };

/** A shot as the raise reads it (FilmPlaylistShot's own fields). */
export type SoundLineShot = { kind: string; spoken?: string };

/** How a line and its reply are joined in a shot's `spoken` (planner.ts dayWatchPlaylist). */
const LINE_AND_REPLY_RE = /\s+—\s+/;

/**
 * Which part of a line and its reply ("Mmm... — Yes.", "Yes. — Haaah...") is only a sound
 * (lineSounds): 'first' or 'last'; null when it isn't exactly a line and a reply, one only a
 * sound and the other spoken.
 */
export function sharedSoundSide(spoken: string): 'first' | 'last' | null {
  const parts = spoken.trim().split(LINE_AND_REPLY_RE);
  if (parts.length !== 2) return null;
  const [first, last] = parts.map(part => Boolean(lineSounds(part)));
  if (first && !last) return 'first';
  if (last && !first) return 'last';
  return null;
}

/**
 * A shot's part in the raise: `sound` — a clip whose line is only a sound (lineSounds), raised;
 * `spoken` — a clip with a spoken line, the reference; `shared` — a line and its reply, one only a
 * sound (sharedSoundSide): the reference as a spoken clip, and its sound part raised on its own
 * when it can be found by time (#307); null — neither (a still, a clip with no line).
 */
export function soundLineRole(shot: SoundLineShot): 'sound' | 'spoken' | 'shared' | null {
  if (shot.kind !== 'clip') return null;
  const spoken = shot.spoken?.trim() ?? '';
  if (!spoken) return null;
  if (lineSounds(spoken)) return 'sound';
  return sharedSoundSide(spoken) ? 'shared' : 'spoken';
}

/** A shot whose sound (all of it, or its sound part) may be raised. */
export function soundLineRaisable(shot: SoundLineShot): boolean {
  const role = soundLineRole(shot);
  return role === 'sound' || role === 'shared';
}

/**
 * The sound side's stretch must be at least this much quieter than the spoken side's (dB, mean
 * power over each stretch). H3's sound-only lines came out 3–15 LU under the spoken ones (#280),
 * while two halves of one spoken line, split by a pause, are about as loud as each other: a
 * "sound" as loud as the speech is more likely speech, its own sound lost under the burst gate.
 */
export const SHARED_SOUND_UNDER_DB = 3;

/**
 * The spoken side's stretch must last at least this long per word of its text (s). Fast speech
 * runs about 0.25 s a word; a stretch shorter than this can't be the whole spoken line — it is
 * half of it, the other half taken for the sound.
 */
export const SHARED_SPOKEN_MIN_SEC_PER_WORD = 0.15;

/**
 * A shared clip's window reaches this far past each edge of the sound's own stretch (s), never
 * over the middle of the pause nor past the file: the room tone around it stays as recorded (the
 * whole stretch up to the pause was raised before, #328).
 */
export const SHARED_SOUND_EDGE_SEC = 0.15;

/** Mean power over a stretch of mono samples (dBFS). */
function stretchDb(
  samples: ArrayLike<number>,
  rate: number,
  stretch: { startSec: number; endSec: number }
): number {
  const from = Math.max(0, Math.floor(stretch.startSec * rate));
  const to = Math.min(samples.length, Math.ceil(stretch.endSec * rate));
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += samples[i]! * samples[i]!;
  return 10 * Math.log10(sum / Math.max(1, to - from) + 1e-12);
}

const wordCount = (text: string) => text.split(/[^\p{L}\p{N}’']+/u).filter(Boolean).length;

/**
 * Where a shared clip's sound part is in its file (mono samples, −1…1), for its `spoken` text
 * ("Mmm... — Yes."): only when the clip's sound is exactly two stretches of speech (line-fit.ts
 * speechBursts: apart by at least 0.45 s, each at least 0.3 s) that fit the text — the sound's
 * stretch at least SHARED_SOUND_UNDER_DB quieter than the spoken one, and the spoken one at least
 * SHARED_SPOKEN_MIN_SEC_PER_WORD a word long. The window is the sound's own stretch and
 * SHARED_SOUND_EDGE_SEC either side of it, never over the middle of the pause between the two, so
 * the gain steps in the pause and the room tone further out stays as recorded. Anything else — one stretch (said straight into each other), three or more
 * (a pause inside a line, talk after it), none, or two that don't fit the text (a soft sound lost
 * under the burst gate and the spoken line split by a pause) — is null: the sound can't be told
 * apart by time and is left unraised rather than guessed.
 */
export function sharedSoundWindow(
  samples: ArrayLike<number>,
  rate: number,
  spoken: string
): SoundLineWindow | null {
  return sharedSoundSplit(samples, rate, spoken)?.sound ?? null;
}

/**
 * sharedSoundWindow with the spoken part's stretch too (the same edge, the same limit at the
 * middle of the pause), for reading the spoken part's loudness on its own.
 */
export function sharedSoundSplit(
  samples: ArrayLike<number>,
  rate: number,
  spoken: string
): SharedSoundSplit | null {
  const side = sharedSoundSide(spoken);
  if (!side) return null;
  const bursts = speechBursts(samples, rate);
  if (bursts.length !== 2) return null;
  const [line, reply] = bursts as [
    { startSec: number; endSec: number },
    { startSec: number; endSec: number },
  ];
  const [sound, said] = side === 'first' ? [line, reply] : [reply, line];
  const saidText = spoken.trim().split(LINE_AND_REPLY_RE)[side === 'first' ? 1 : 0] ?? '';
  if (stretchDb(samples, rate, said) - stretchDb(samples, rate, sound) < SHARED_SOUND_UNDER_DB) {
    return null;
  }
  if (said.endSec - said.startSec < wordCount(saidText) * SHARED_SPOKEN_MIN_SEC_PER_WORD) {
    return null;
  }
  const cut = (line.endSec + reply.startSec) / 2;
  const fileEnd = samples.length / rate;
  const round = (sec: number) => Number(sec.toFixed(3));
  const firstPart = {
    startSec: round(Math.max(0, line.startSec - SHARED_SOUND_EDGE_SEC)),
    endSec: round(Math.min(cut, line.endSec + SHARED_SOUND_EDGE_SEC)),
  };
  const lastPart = {
    startSec: round(Math.max(cut, reply.startSec - SHARED_SOUND_EDGE_SEC)),
    endSec: round(Math.min(fileEnd, reply.endSec + SHARED_SOUND_EDGE_SEC)),
  };
  return side === 'first'
    ? { sound: firstPart, spoken: lastPart }
    : { sound: lastPart, spoken: firstPart };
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
  // A shared clip is a spoken clip for the reference, read whole as before (#307).
  const spoken = roles.flatMap((role, i) =>
    role === 'spoken' || role === 'shared' ? [readings[i]?.loudness ?? null] : []
  );
  const fallback = !spoken.some(readable);
  const referenceLufs = spokenReferenceLufs(spoken);
  const counts: SoundLineRaiseCounts = {
    raised: 0,
    capped: 0,
    limited: 0,
    held: { 'too-quiet': 0, 'room-tone': 0, unreadable: 0, unsplit: 0 },
    atTarget: 0,
    referenceLufs,
    fallback,
  };
  const raiseOf = (role: 'sound' | 'shared', i: number): SoundLineRaise => {
    const reading = readings[i];
    if (role === 'sound')
      return soundLineRaise(reading ?? { loudness: null, level: null }, referenceLufs);
    // A shared clip: only its sound part, read on its own; the spoken part is never raised.
    // Its sound not read (the file, or its samples): unreadable, not "couldn't be told apart".
    if (!reading || reading.shared === undefined) return { raised: false, held: 'unreadable' };
    if (reading.shared === null) return { raised: false, held: 'unsplit' };
    // Never over its own line (#328): the target is the lower of the film's and the clip's own
    // spoken part's, each 1 LU under; that part unread, nothing is raised.
    const own = reading.shared.spoken;
    if (!readable(own)) return { raised: false, held: 'unreadable' };
    const raise = soundLineRaise(reading.shared, Math.min(referenceLufs, own.lufs));
    return raise.raised ? { ...raise, window: reading.shared.window } : raise;
  };
  const raises = roles.map((role, i): SoundLineRaise | null => {
    if (role !== 'sound' && role !== 'shared') return null;
    const raise = raiseOf(role, i);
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
 *
 * A windowed raise (#307) — `offsetSec`: the file second the chain's t = 0 is at (the clip's sound
 * is trimmed before the raise); `label`: unique in the graph. The sound is split: one copy as it
 * is, one through the gain and limiter, each muted where the other plays (on the same frames,
 * before the raise, so the two mutes meet exactly; timeline `enable` switches per frame, so the
 * step lands within a frame of the window's edge, in the pause), then summed — inside
 * the window the raised copy, outside it the sound sample for sample as recorded (the limiter's
 * lookahead and the resampling only ever touch the raised copy; a limiter switched off by
 * `enable` instead moved the rest of the clip by its 1 ms lookahead, measured).
 */
export function soundLineRaiseFilter(
  raise: SoundLineRaise | null | undefined,
  offsetSec = 0,
  label = 'sl'
): string {
  if (!raise?.raised) return '';
  const pass = loudnessPassFilter(raise.gainDb, raise.limitDbtp);
  if (!raise.window) return `${pass},`;
  const at = (sec: number) => Math.max(0, Number((sec - Math.max(0, offsetSec)).toFixed(3)));
  const { startSec, endSec } = raise.window;
  const inside =
    endSec === null ? `gte(t,${at(startSec)})` : `between(t,${at(startSec)},${at(endSec)})`;
  const [kept, raised] = [`${label}k`, `${label}r`];
  return (
    `asplit=2[${kept}][${raised}];` +
    `[${kept}]volume=0:enable='${inside}'[${kept}2];` +
    `[${raised}]volume=0:enable='not(${inside})',${pass}[${raised}2];` +
    `[${kept}2][${raised}2]amix=inputs=2:normalize=0:duration=first,`
  );
}

/** Whether a file second is inside a raise's window (a raise with no window: always). */
export function soundLineRaiseOpenAt(
  raise: SoundLineRaise | null | undefined,
  fileSec: number | undefined
): boolean {
  if (!raise?.raised) return false;
  if (!raise.window || fileSec === undefined || !Number.isFinite(fileSec)) return true;
  const { startSec, endSec } = raise.window;
  return fileSec >= startSec && (endSec === null || fileSec <= endSec);
}

/** The raise as a gain factor (Web Audio's GainNode in Cut's monitor); 1 with no raise. */
export function soundLineLinearGain(raise: SoundLineRaise | null | undefined): number {
  return raise?.raised ? 10 ** (raise.gainDb / 20) : 1;
}

const HELD_WORDS: Record<Exclude<SoundLineHeld, 'at-target'>, string> = {
  'too-quiet': 'too quiet',
  'room-tone': 'only room tone',
  unreadable: 'its sound couldn’t be read',
  unsplit: 'shares its clip with a spoken line and couldn’t be told apart from it',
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
  // A windowed raise whose window can't be read is no raise: the whole clip would be raised.
  let window: SoundLineWindow | undefined;
  if (value.window !== undefined) {
    const raw = (value.window ?? {}) as Record<string, unknown>;
    const startSec = Number(raw.startSec);
    const endSec = raw.endSec === null ? null : Number(raw.endSec);
    if (
      !Number.isFinite(startSec) ||
      startSec < 0 ||
      (endSec !== null && !(Number.isFinite(endSec) && endSec > startSec))
    ) {
      return null;
    }
    window = { startSec, endSec };
  }
  return {
    raised: true,
    gainDb,
    limitDbtp: limit !== null && Number.isFinite(limit) ? limit : null,
    capped: value.capped === true,
    targetLufs: Number.isFinite(Number(value.targetLufs)) ? Number(value.targetLufs) : 0,
    ...(window ? { window } : {}),
  };
}

/** The levels route's `unraised` when the server has no ffmpeg to measure the clips with. */
export const SOUND_LINE_RAISES_NO_FFMPEG = 'no-ffmpeg';
