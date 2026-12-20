/**
 * A line that is only a sound — a hum ("Mmm..."), a sigh ("*sighs*"), a laugh ("(laughs)") — and
 * whether what Whisper heard is that sound. The word check (extend.ts lineHeardWrong) compares
 * words, so a partner's "Mmm..." hummed right and written "Hmm." by Whisper was heard wrong and a
 * good take made again (issue #114, 2026-12-12). Pure.
 */

export type LineSound = 'hum' | 'sigh' | 'laugh';

/**
 * Each sound as a line or Whisper writes it: the sound itself ("hmm", "haa", "haha") or the
 * stage direction naming it ("sighs", "laughter"), one word at a time, letters only. Stretched
 * letters are part of each pattern ("Mmmmm", "Ahhhh", "Hahahaha").
 */
const SOUND_WORDS: ReadonlyArray<[LineSound, RegExp]> = [
  // mm, mmm, hm, hmm, mhm, mmhmm, uh, um, umm, uh-huh (one word, soundWords). Whisper writes a
  // hummed "Mmm..." as "Um." (sigh-leak test, 2026-12-12). "Huh?" alone is a question, a spoken
  // line for the word check.
  ['hum', /^(?:h*m+|m+h+m+|uh+|um+|uh+huh|hums?|humming)$/],
  // haa, ahh, aah; "ha" alone is a laugh.
  ['sigh', /^(?:sighs?|sighing|a+h+|ha{2,}h*)$/],
  [
    'laugh',
    /^(?:(?:ha)+h?|heh|(?:he){2,}h?|laughs?|laughing|laughter|chuckles?|chuckling|giggles?|giggling)$/,
  ],
];

/**
 * Whisper's marks for no speech — `[BLANK_AUDIO]`, `(silence)`, `[no speech]`, `(inaudible)` —
 * heard as nothing said (not said, as by the word check).
 */
const NO_SPEECH_MARK_RE = /[[(*]\s*(?:blank[ _]audio|silence|no speech|inaudible)\s*[\])*]/gi;

const soundWords = (text: string) =>
  text
    .replace(NO_SPEECH_MARK_RE, ' ')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\buh+[\s-]*huh\b/g, 'uhhuh')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const soundOf = (word: string): LineSound | null =>
  SOUND_WORDS.find(([, pattern]) => pattern.test(word))?.[0] ?? null;

/**
 * Heard for a sigh line, a sigh: Whisper writes a breathed "Haaah..." as "Ha!", "Hah" or "Ah."
 * (sigh-leak test, 2026-12-12). The ah/ha/hah family only: "Haha" stays a laugh, "Hi" a word.
 */
const SIGH_HEARD_RE = /^(?:a+h+|h+a+h*)$/;

/**
 * Heard for a sigh line, a sigh too: Whisper writes a sighed "Haaah..." or "Ahh..." as "Uh..."
 * (sigh-leak test, 2026-12-12; owner: ""Uh..." counts as a sigh; "Ugh." doesn't."). A hum's word
 * otherwise, so not counted with SIGH_HA_MAX's "ha"s.
 */
const SIGH_UH_RE = /^u+h+$/;

/**
 * A sigh line heard as two or more "ha"s ("Ha ha.", "Ha! Ha! Ha!") was laughed, not sighed: only
 * one is let through as the sigh's own sound.
 */
const SIGH_HA_MAX = 1;

/** A heard word a sigh line takes only through SIGH_HEARD_RE: another sound's word ("Ha!"). */
const borrowedForSigh = (word: string, sounds: ReadonlySet<LineSound>): boolean => {
  const sound = soundOf(word);
  return sounds.has('sigh') && sound !== null && !sounds.has(sound) && SIGH_HEARD_RE.test(word);
};

/** Whether a heard word is one of the line's sounds. */
const heardAsLineSound = (word: string, sounds: ReadonlySet<LineSound>): boolean => {
  const sound = soundOf(word);
  if (sound !== null && sounds.has(sound)) return true;
  return sounds.has('sigh') && (SIGH_HEARD_RE.test(word) || SIGH_UH_RE.test(word));
};

/**
 * The sounds a line is made of when it is only sounds ("Mmm...", "*sighs*", "(laughs)", "Uh-huh.",
 * "Haha!"); null when it has a word in it ("Mm. The bus leaves at noon.") or nothing at all. A
 * stage direction is read as the sound it names, whether in stars, brackets or bare.
 */
export function lineSounds(line: string): ReadonlySet<LineSound> | null {
  const words = soundWords(line);
  if (!words.length) return null;
  const sounds = new Set<LineSound>();
  for (const word of words) {
    const sound = soundOf(word);
    if (!sound) return null;
    sounds.add(sound);
  }
  return sounds;
}

/**
 * For a line that is only a sound (lineSounds): whether the transcript is that sound — every word
 * heard is one of the line's own sounds, and at least one is heard. Any other word fails, real
 * ("Okay", "Thank you") or babble ("Vosio-Listic. Hmm."); so does another sound ("Haha" for
 * "Mmm..."). Nothing heard (no words, or only Whisper's no-speech marks) is not said, as the word
 * check counts silence — unless `soundHeard`: the clip's own level says a sound is there
 * (soundLevelSays, owner 2026-12-12), and a sigh or a breath Whisper writes nothing for passes.
 * Null when the line is not only a sound: the word check decides as before.
 */
export function soundLineHeardRight(
  transcript: string,
  line: string,
  options: { soundHeard?: boolean } = {}
): boolean | null {
  const sounds = lineSounds(line);
  if (!sounds) return null;
  const heard = soundWords(transcript);
  // No words: right only when the clip's level says a sound is there (soundLevelSays).
  if (!heard.length) return options.soundHeard === true;
  if (heard.filter(word => borrowedForSigh(word, sounds)).length > SIGH_HA_MAX) return false;
  return heard.every(word => heardAsLineSound(word, sounds));
}

/**
 * The level a sound-only line must reach (owner 2026-12-12, "B"): its second-loudest 50 ms window
 * (so at least 100 ms of sound, not one click), read mono at 16 kHz as loudestDb reads a clip.
 * Set from 74 measured clips: the quietest clip confirmed by ear to have its sound (13146) is at
 * −34.2 dBFS, 5.8 dB over; the two digital-silence clips (15122, 14855) at about −91.5. Every
 * line from −36 to −42 flags the same clips; −40 leaves the most room under the quietest sound.
 */
export const SOUND_LINE_MIN_DB = -40;

/**
 * How far over its own floor (the 10th-percentile 50 ms window) that window must be: steady room
 * tone is loud enough on some clips (13201 at −37.9) but only 3.9–7.8 dB over its floor; the
 * confirmed sounds are 14.6 dB (13154) or more over theirs.
 */
export const SOUND_LINE_OVER_FLOOR_DB = 10;

/**
 * The floor guard holds only for clips quieter than this (owner 2026-12-12, "A"): a loud, even
 * scene (music, rain, waves, traffic) passes a sound-only line. The measured room tone tops out
 * at −37.9 (13201), 7.9 dB under; of 74 clips only 07730 (−10.6, 6.0 dB over its floor) changes,
 * from not said to pass.
 */
export const SOUND_LINE_ROOM_TONE_MAX_DB = -30;

/** A clip's sound level: its second-loudest 50 ms window and its floor (dBFS). */
export type SoundLevel = { loudDb: number; floorDb: number };

const LEVEL_WINDOW_SEC = 0.05;
/** dBFS of a window with no sound at all (as loudestWindow's 1e-12, and ffmpeg's −inf). */
const SILENT_WINDOW_DB = -120;

/**
 * A clip's sound level from mono 16-bit samples: back-to-back 50 ms RMS windows (the last, partial
 * one dropped), the second-loudest and the 10th percentile. Null with fewer than two windows: the
 * sound couldn't be read.
 */
export function soundLevel(samples: Int16Array, sampleRate: number): SoundLevel | null {
  const size = Math.max(1, Math.round(LEVEL_WINDOW_SEC * sampleRate));
  const windows: number[] = [];
  for (let from = 0; from + size <= samples.length; from += size) {
    let sum = 0;
    for (let i = from; i < from + size; i += 1) sum += (samples[i]! / 32768) ** 2;
    windows.push(Math.max(SILENT_WINDOW_DB, 10 * Math.log10(sum / size + 1e-12)));
  }
  if (windows.length < 2) return null;
  const sorted = [...windows].sort((a, b) => a - b);
  // The 10th percentile, between two windows as numpy's default.
  const at = (sorted.length - 1) * 0.1;
  const low = Math.floor(at);
  const floorDb =
    sorted[low]! + (sorted[Math.min(low + 1, sorted.length - 1)]! - sorted[low]!) * (at - low);
  return { loudDb: sorted[sorted.length - 2]!, floorDb };
}

/**
 * What a clip's level says for a sound-only line: `too-quiet` under SOUND_LINE_MIN_DB;
 * `room-tone` under SOUND_LINE_ROOM_TONE_MAX_DB and less than SOUND_LINE_OVER_FLOOR_DB over its
 * floor (nothing stands out of a quiet room); otherwise `sound`. Scene sound alone reads as
 * `sound` too — waves or traffic that stand out, or any loud even scene — and a clip of only that
 * passes: the check can't confirm the line's sound was made.
 */
export function soundLevelSays(level: SoundLevel): 'sound' | 'too-quiet' | 'room-tone' {
  if (!(level.loudDb >= SOUND_LINE_MIN_DB)) return 'too-quiet';
  if (
    level.loudDb < SOUND_LINE_ROOM_TONE_MAX_DB &&
    !(level.loudDb - level.floorDb >= SOUND_LINE_OVER_FLOOR_DB)
  ) {
    return 'room-tone';
  }
  return 'sound';
}

/** The level in words for the run log: "sound −34.2 dB, 32.4 dB over its floor". */
export function soundLevelText(level: SoundLevel): string {
  const db = (value: number) => value.toFixed(1).replace('-', '−');
  return `sound ${db(level.loudDb)} dB, ${db(level.loudDb - level.floorDb)} dB over its floor`;
}

/** How a sound-only line was heard (hearSoundLine). */
export type SoundLineHearing =
  /** Its sound couldn't be read, or Whisper couldn't run: why. Listed to check, never passed. */
  | { unheard: string; level?: SoundLevel }
  /** Too quiet, or only room tone: not said (wrong), with no Whisper call. */
  | { notSaid: 'too-quiet' | 'room-tone'; level: SoundLevel }
  /** Whisper heard it: words or babble (or another sound) are wrong; nothing or its sound right. */
  | { heard: string; wrong: boolean; level: SoundLevel };

/**
 * A sound-only line's hearing (owner 2026-12-12, "B"), the same for a single clip (hearClip, the
 * page's run and the server's) and a Make it 30 s part (partHeardWrong). Its level first
 * (soundLevelSays): unreadable is unheard; too quiet or room tone is not said. Then Whisper
 * (`transcribe`): words or babble fail; no words, or the line's own sound, pass.
 */
export async function hearSoundLine(input: {
  line: string;
  /** The clip's level; null when its sound couldn't be read (no track, too short, no ffmpeg). */
  level: SoundLevel | null;
  /** Why the level is null, said on the take ("its sound couldn’t be read"). */
  unreadable?: string;
  transcribe: () => Promise<{ heard: string } | { unheard: string }>;
}): Promise<SoundLineHearing> {
  const { level } = input;
  if (!level) return { unheard: input.unreadable?.trim() || 'its sound couldn’t be read' };
  const says = soundLevelSays(level);
  if (says !== 'sound') return { notSaid: says, level };
  const hearing = await input.transcribe();
  if ('unheard' in hearing) return { unheard: hearing.unheard, level };
  return {
    heard: hearing.heard,
    wrong: soundLineHeardRight(hearing.heard, input.line, { soundHeard: true }) !== true,
    level,
  };
}

/** Why a sound line was not said, for the run log: "too quiet", "only room tone". */
export function soundNotSaidText(notSaid: 'too-quiet' | 'room-tone'): string {
  return notSaid === 'too-quiet' ? 'too quiet' : 'only room tone';
}
