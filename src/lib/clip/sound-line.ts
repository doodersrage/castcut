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
  // mm, mmm, hm, hmm, mhm, mmhmm; uh-huh is split in two ("uh", "huh").
  ['hum', /^(?:h*m+|m+h+m+|uh+|huh|hums?|humming)$/],
  // haa, ahh, aah; "ha" alone is a laugh.
  ['sigh', /^(?:sighs?|sighing|a+h+|ha{2,}h*)$/],
  [
    'laugh',
    /^(?:(?:ha)+h?|heh|(?:he){2,}h?|laughs?|laughing|laughter|chuckles?|chuckling|giggles?|giggling)$/,
  ],
];

/**
 * Whisper's marks for no speech — `[BLANK_AUDIO]`, `(silence)`, `[no speech]`, `(inaudible)` —
 * heard as nothing said.
 */
const NO_SPEECH_MARK_RE = /[[(*]\s*(?:blank[ _]audio|silence|no speech|inaudible)\s*[\])*]/gi;

const soundWords = (text: string) =>
  text
    .replace(NO_SPEECH_MARK_RE, ' ')
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const soundOf = (word: string): LineSound | null =>
  SOUND_WORDS.find(([, pattern]) => pattern.test(word))?.[0] ?? null;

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
 * "Mmm..."). Nothing heard (no words, or only Whisper's no-speech marks) passes only a line that
 * is all sighs: a sigh is breath, often too soft for Whisper to write, while a hum or a laugh is
 * voiced, and the word check already counts silence as not said. Null when the line is not only
 * a sound: the word check decides as before.
 */
export function soundLineHeardRight(transcript: string, line: string): boolean | null {
  const sounds = lineSounds(line);
  if (!sounds) return null;
  const heard = soundWords(transcript);
  if (!heard.length) return sounds.size === 1 && sounds.has('sigh');
  return heard.every(word => {
    const sound = soundOf(word);
    return sound !== null && sounds.has(sound);
  });
}
