/**
 * "Make it 30 s": a finished Day / Story clip grows to about 30 seconds in chained segments
 * (clip-extend-server.ts). LTX-2.5 clips continue from their last 17 frames
 * (ltx25-renderer buildLtx25ExtendGraph); WAN clips replay their own graph from the last frame,
 * so the engine, LoRAs and settings stay those of the clip. Pure helpers, shared with the client.
 */

import { markServerNoticeSaid } from '../app/server-notices-client';
import type { SpokenLineHeat } from '../audio/spoken-line';
import type { GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import { uncheckedEntry } from '../gallery/play-checks';
import { LLM_FALLBACK_REASON_TEXT, type LlmFallbackReason } from '../llm/fallback-tally';
import { lineSounds, soundLineHeardRight } from './sound-line';
import { getModelsPath } from '../app/ui-labels';

/** Where "Make it 30 s" stops. */
export const CLIP_EXTEND_TARGET_SECONDS = 30;
/** At most this many new segments in one job. */
export const CLIP_EXTEND_MAX_SEGMENTS = 8;
/**
 * Frames the stitch blends at a WAN or H3 seam: none, a hard cut (2026-12-05). Its new segment
 * starts on the previous part's last frame, which is dropped; a 2-frame crossfade after that
 * overlapped frames from two different moments and lost 2 frames of time (83 ms), picture and
 * sound, at every seam.
 */
export const WAN_EXTEND_BLEND_FRAMES = 0;

/** New segments to reach `targetSec` from a clip of `currentSec`, each adding `segmentSec - overlapSec`. */
export function extendSegmentCount(input: {
  currentSec: number;
  targetSec?: number;
  segmentSec: number;
  overlapSec: number;
}): number {
  const gain = Math.max(0.5, input.segmentSec - input.overlapSec);
  const missing = (input.targetSec ?? CLIP_EXTEND_TARGET_SECONDS) - Math.max(0, input.currentSec);
  if (missing <= 1) return 0;
  return Math.min(CLIP_EXTEND_MAX_SEGMENTS, Math.ceil(missing / gain));
}

const BEAT_HEAT: Record<SpokenLineHeat, string> = {
  clean: 'Everyday, natural actions.',
  flirty: 'Playful and flirty is fine; nothing explicit.',
  sensual:
    'An intimate moment between consenting adults: the closeness continues — kisses, touches, slow movement. No position changes that need a new camera angle.',
  explicit:
    'An explicit scene between consenting adults: the same act continues — rhythm, touches, kisses, expressions change; no new position, no new people.',
};

/**
 * A talking clip's parts: one person speaking to the camera the whole time. Live (2026-10-24, a
 * 30 s dialogue): beats like "moving a little" / "looks toward the camera" each nudged her
 * forward, and since every part starts from the last one's frames, by the end she was talking
 * into the lens — so she stays put, and only her hands, head and face move.
 */
const TALK_BEATS =
  'One person is talking to the camera the whole time. Each beat is a small gesture made where they are — a nod, a hand gesture, a smile, a tilt of the head, a glance aside and back. They stay exactly where they are, at the same distance from the camera: never stepping, leaning or moving toward it, never sitting down or standing up.';

/** Two people talking (M11 T21): they stay where they are, turned to each other. */
const TALK_BEATS_TWO =
  'Two people are talking together the whole time, where they are. Each beat is a small gesture or reaction — a nod, a smile, a look at the other, a hand gesture, a laugh. They stay exactly where they are, at the same distance from the camera: never stepping, leaning or moving toward it, never sitting down or standing up.';

const TALK_HEAT: Record<SpokenLineHeat, string> = {
  clean: 'Everyday, natural gestures.',
  flirty: 'Playful and flirty is fine in the looks and smiles; nothing explicit.',
  sensual:
    'Warm and teasing in the looks, smiles and small touches (hair, collar); one person only.',
  explicit: 'Bold and teasing in the looks, smiles and small touches; one person only.',
};

/** Ask the LLM for `count` beats that carry the clip on from `scene`. */
export function buildExtendBeatsMessages(input: {
  scene: string;
  setting?: string;
  count: number;
  heat?: SpokenLineHeat;
  /** Where the player wants it to go ("she finishes her coffee and heads out"). */
  direction?: string;
  /** Every part says a line: a talking clip, so the speaker stays put. */
  talking?: boolean;
  /** What the first frame shows them holding (shotInventory): kept in hand through every beat. */
  held?: readonly string[];
  /** What the first frame shows, in a sentence — followed over the shot's words. */
  shows?: string;
  /** People in view (shotInventory): two write beats for both (M11 T21). */
  people?: number;
  /**
   * The whole clip, start to end, as the player wrote it (the Animate sheet's scene field): split
   * in order over the beats, beat 1 opening the clip. As the "shot so far" it was continued from
   * its last sentence, and every part came out as that sentence (2026-11-05).
   */
  whole?: string;
}) {
  const whole = input.whole?.trim();
  const two = (input.people ?? 1) >= 2;
  const held = (input.held ?? []).filter(item => item.trim()).slice(0, 3);
  const direction = input.direction?.trim();
  const heat = input.heat ?? 'clean';
  const system = [
    whole
      ? `Plan a short video shot from its first second. Write ${input.count} beats, numbered 1-${input.count}, one per line.`
      : `Continue a short video shot. Write ${input.count} beats, numbered 1-${input.count}, one per line.`,
    whole
      ? 'Each beat is what happens in its part of the clip, about 4 seconds, carrying on from the one before it: one simple, physical action in present tense, 8 to 20 words.'
      : 'Each beat is what happens in the next 4 seconds, carrying on from the one before it: one simple, physical action in present tense, 8 to 20 words.',
    'Same people, same clothes, same place; the camera does not move or cut. No new people, no dialogue, no time skips, nobody leaves the frame or the room.',
    // M11: "picking something up" brought a glass and a phone, and the room grew a TV.
    'Only what is already in the shot: no new objects — no phone, drink, screen or prop that the shot so far does not name.',
    // Live (2026-10-30): "breath visible in air" drew a puff of smoke, "Steps pause mid-stair" on a
    // flat balcony sent her walking off and snapping back.
    'Nothing appears or disappears: no smoke, breath, mist, rain, sparks or new lights; no stairs, doors or furniture that are not already there.',
    // Live: "the torch beam centred on hanging string lamps above" hung a chandelier.
    'Whatever they look at, point at or light up is already in the picture — never name a new thing to look at.',
    // Live (v3.4.6): a sip from a glass left the same glass standing on the table.
    direction || whole
      ? ''
      : 'Nobody picks anything up, puts anything down or drinks from anything that is not already in their hand.',
    // Live (2026-10-31): a beat put sunglasses on her that the first frame never showed, and a
    // later keyframe took them off again — they popped in and out.
    "What they wear stays exactly as in the first frame, in every beat: nothing is put on, taken off or brought in — no sunglasses, glasses, hat, jewellery or bag that the picture does not show, whatever the shot's words say.",
    held.length
      ? // Live (two people): one glass they shared became a glass each in the next part.
        `In the first frame they hold ${held.join(' and ')}: it stays in that hand in every beat, held the same way — the same number of each thing (one shared glass stays one shared glass) — never put down, dropped, doubled or swapped for something else.`
      : '',
    'Start each beat with who does it (She, He or They) and a verb.',
    // M11 T21: two people in the shot — the keyframes kept dropping one.
    two
      ? 'Two people are in the shot and both stay in it, in view, in every beat — never one alone. Each beat is something they do together or to each other, or one of them does while the other reacts: a look, a laugh, a touch on the arm, leaning closer, passing something already there.'
      : '',
    // M11 T4: a beat that ended with the face turned away made the next part invent a new face.
    two
      ? 'Each beat ends with both faces in view.'
      : 'Each beat ends with the face in view, turned toward the camera.',
    // Live: beats that ended mid-gesture ("stretches one arm overhead") became keyframes held for
    // the rest of the part — the arm went up in a second and stayed there.
    'Each beat is one whole small gesture that finishes within it and ends settled and relaxed — hands resting, arms down or back where they were; never end on an arm raised, a hand in the air or a limb held out.',
    input.talking && two
      ? TALK_BEATS_TWO
      : input.talking
        ? TALK_BEATS
        : 'Small, believable actions — a gesture, a look, touching something already there, shifting a little in place — that add up to a tiny story.',
    input.talking ? TALK_HEAT[heat] : BEAT_HEAT[heat],
    direction
      ? 'The player said where it should go: follow that, spread over the beats in small steps so the last beat gets there.'
      : '',
    whole
      ? `The player wrote the whole clip, start to end. Split all of it over the ${input.count} beats in the order it is written: beat 1 is how the clip opens, the last beat is how it ends. Every part of what they wrote lands in a beat — nothing skipped, nothing repeated; where they wrote less than ${input.count} actions, fill the gaps with small steps between them.`
      : '',
    'Reply with the numbered beats only.',
  ]
    .filter(Boolean)
    .join('\n');
  const user = [
    `The shot so far: ${input.scene.trim().slice(0, 500)}`,
    // Live: the clip's words said "climbing the stairs", the picture was a flat balcony.
    input.shows?.trim()
      ? `What the picture actually shows: ${input.shows.trim()} Where the shot's words and the picture disagree, follow the picture.`
      : '',
    input.setting?.trim() ? `Where: ${input.setting.trim().slice(0, 200)}` : '',
    direction ? `Where it should go: ${direction.slice(0, 300)}` : '',
    whole ? `The whole clip, start to end: ${whole.slice(0, 600)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: user },
  ];
}

const spokenWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

/**
 * Whether a part said more than its line (M11 T19): the transcript (Whisper, CastcutTranscribe)
 * with the line's words taken out leaves `extra` or more words, or says the line twice. Live
 * transcripts: "The water is still warm, you should come in. I will just sit on to cause you grow
 * was that." (more), "…come in. The water is still warm, you should come in." (twice), "We could
 * stay until the sun goes down." (clean); a word misheard inside the line is not more.
 */
export function saysMoreThanLine(transcript: string, line: string, extra = 3): boolean {
  if (!saysLine(transcript, line)) return false;
  return saysMoreThanLineHeard(transcript, line, extra);
}

/**
 * Whether the transcript has the line: most of its words heard (`share`), in any order — a word
 * misheard is fine. Live (no voice to keep, the plain model): "Brought out yet, and I'll come.
 * I'd snore at the area in Van Mengse. Come on." for "I really need to get back to reading my
 * book." — not said; silence ('') is not said either.
 */
export function saysLine(transcript: string, line: string, share = 0.6): boolean {
  const said = spokenWords(line);
  if (!said.length) return true;
  const left = spokenWords(transcript);
  let found = 0;
  for (const word of said) {
    const at = left.indexOf(word);
    if (at >= 0) {
      left.splice(at, 1);
      found += 1;
    }
  }
  return found >= said.length * share;
}

/**
 * What Whisper makes up on room tone, music or waves (heard on 71 live parts): taken out before
 * counting words, so a wordless part is not re-rendered for a phrase nobody said.
 */
const WHISPER_STOCK = [
  /thank you( (so|very) much)?( for watching)?/g,
  /i'?ll see you in the next video/g,
  /don'?t forget to like,? share and subscribe/g,
  /\bmusic( playing)?\b/g,
  /\bbye( bye)?\b/g,
  /\byou\b/g,
];

/** The loudest 50 ms of a wordless part (dBFS) above which it may hold a voice, not just a room. */
export const WORDLESS_SPEECH_DB = -12;

/**
 * Whether a part meant to be wordless (in a talking clip) speaks: loud enough to be a voice and
 * three or more different words heard once Whisper's stock phrases are out — a word looped ("No,
 * no, no…") is Whisper on a quiet room. Live: "Brought out yet, and I'll come. I'd snore at the
 * area in Van Mengse." (−2 dB) and "between the two sides and the other side." (−3 dB) speak;
 * "Thank you for watching." on music at −2 dB and "I'm sorry, I'm sorry…" at −22 dB do not.
 */
export function wordlessSpeaks(transcript: string, loudestDb: number): boolean {
  if (!(loudestDb > WORDLESS_SPEECH_DB)) return false;
  let text = transcript.toLowerCase().replace(/[’]/g, "'");
  for (const stock of WHISPER_STOCK) text = text.replace(stock, ' ');
  return new Set(spokenWords(text)).size >= 3;
}

/**
 * Hesitation sounds that are not counted as words said over the line. Kept small: "okay", "so",
 * "like", "you know" and the rest are left out — "Okay, okay, okay then." and "So, like what's
 * it?" after a line are made-up words, not a voice settling in.
 */
export const HEARD_FILLER_WORDS: ReadonlySet<string> = new Set([
  'oh',
  'ah',
  'uh',
  'um',
  'umm',
  'mm',
  'hmm',
  'mmhmm',
  'well',
]);

/** Three or more of the same letter as two: Whisper writes a long hum "Mmmmm" for "Mm". */
const squashStretched = (word: string) => word.replace(/(.)\1{2,}/g, '$1$1');

/** The most words a partner line may be heard with before it, nothing after (lenient check). */
export const PARTNER_LEAD_IN_WORDS = 3;

export type LineHearingOptions = {
  /** The clip's line is the partner's (a two-shot where only the partner speaks). */
  partner?: boolean;
  /**
   * What each voice clip sent with the part says (CastVoice.clipWords; both people's in a
   * two-person part): two of its words in a row heard outside the line make it wrong (#275).
   */
  voiceClipWords?: ReadonlyArray<string | undefined>;
  /** The lines the part says, each taken out as one span (a line and its reply): `line` alone by default. */
  lines?: readonly string[];
  /**
   * The part's own prompt as sent (picture labels, look and clothes sentences, headings): two of
   * its words in a row heard outside the line make it wrong (promptWordsHeard, #554).
   */
  promptText?: string;
};

/**
 * A part that did not say its line as written: said something else, or more than it.
 *
 * What passes the strict check (`lineHeardWrong` before 2026-12-08) still passes; on top of it,
 * a hearing is let through when, with stretched letters squashed ("Mmmmm" = "mm"), the line is
 * heard, no part of it is said again, it is not heard twice, and fewer than three words are left
 * over once hesitation sounds (HEARD_FILLER_WORDS) are out — or, for a partner's line, the words
 * left over are a lead-in of PARTNER_LEAD_IN_WORDS or fewer before it with nothing after. A
 * greeting in front of a line that has none ("Hi, …", the voice sample) is never let through.
 * A replay of 28 stored rejections (2026-12-08; a small sample, 18 partner hearings) with a
 * wider filler list accepted 2 of 5 wrongly flagged clips and let none of 14 real misses through.
 */
export function lineHeardWrong(
  transcript: string,
  line: string,
  options: LineHearingOptions = {}
): boolean {
  // A line that is only a sound ("Mmm...", "*sighs*"): the matching sound is right, words are not.
  const soundRight = soundLineHeardRight(transcript, line);
  if (soundRight !== null) return !soundRight;
  if (
    options.voiceClipWords?.length &&
    voiceClipWordsHeard(transcript, options.lines ?? [line], options.voiceClipWords)
  ) {
    return true;
  }
  if (
    options.promptText &&
    promptWordsHeard(transcript, options.lines ?? [line], options.promptText)
  ) {
    return true;
  }
  if (!lineHeardWrongStrict(transcript, line)) return false;
  if (opensWithSampleGreeting(transcript, line)) return true;
  const heard = spokenWords(transcript).map(squashStretched);
  const said = spokenWords(line).map(squashStretched);
  const heardText = heard.join(' ');
  const saidText = said.join(' ');
  if (!said.length || !saysLine(heardText, saidText) || saysPartAgain(heardText, saidText)) {
    return true;
  }
  const left = [...heard];
  for (const word of said) {
    const at = left.indexOf(word);
    if (at >= 0) left.splice(at, 1);
  }
  // The line heard twice (saysMoreThanLine's rule), whatever else is said.
  if (said.length >= 3 && said.filter(word => left.includes(word)).length >= said.length * 0.7) {
    return true;
  }
  if (left.filter(word => !HEARD_FILLER_WORDS.has(word)).length < 3) return false;
  return !(options.partner && partnerLeadInOnly(heard, said, left.length));
}

/**
 * A talking clip's verdict (hearClip): its sound says a one-sentence line twice (the burst check,
 * singleLineSaidTwice — never relaxed by the words), or its words are wrong. A line that is only a
 * sound (lineSounds) has no burst check: a laugh or a hum comes in bursts.
 */
export function talkingClipHeardWrong(
  transcript: string,
  line: string,
  options: LineHearingOptions & { soundSaysTwice: boolean }
): boolean {
  return (
    (options.soundSaysTwice && !lineSounds(line)) ||
    lineHeardWrong(transcript, line, { partner: options.partner })
  );
}

function lineHeardWrongStrict(transcript: string, line: string): boolean {
  return (
    !saysLine(transcript, line) ||
    saysMoreThanLine(transcript, line) ||
    saysPartAgain(transcript, line) ||
    opensWithSampleGreeting(transcript, line)
  );
}

/**
 * Every word over the line is heard before its first word (PARTNER_LEAD_IN_WORDS or fewer), and
 * the line's last word is the last heard: someone settling in before the partner's line, not
 * words made up after it.
 */
function partnerLeadInOnly(heard: string[], said: string[], leftOver: number): boolean {
  const first = heard.indexOf(said[0]!);
  const last = heard.lastIndexOf(said[said.length - 1]!);
  if (first < 0 || last < first) return false;
  return first <= PARTNER_LEAD_IN_WORDS && last === heard.length - 1 && leftOver === first;
}

/**
 * Part of the line said again after it: the words left once the line's are taken out are two or
 * more, all the line's own. "Not enough. Keep going. Keep going." (the flagship's 7C, 2026-11-16)
 * — two words, under saysMoreThanLine's three, and not the whole line again.
 */
export function saysPartAgain(transcript: string, line: string): boolean {
  const said = spokenWords(line);
  if (!said.length || !saysLine(transcript, line)) return false;
  const left = spokenWords(transcript);
  for (const word of said) {
    const at = left.indexOf(word);
    if (at >= 0) left.splice(at, 1);
  }
  return left.length >= 2 && left.every(word => said.includes(word));
}

/**
 * Where a line was said in what was heard: the span of `heard` holding most of the line's words in
 * order (a word misheard is skipped), the shortest such span; null when none of them is heard.
 */
function lineSpan(
  heard: readonly string[],
  said: readonly string[]
): { from: number; to: number; found: number } | null {
  let best: { from: number; to: number; found: number } | null = null;
  for (let from = 0; from < heard.length; from += 1) {
    if (!said.includes(heard[from]!)) continue;
    // In-order matches of the line in heard[from..to], grown one heard word at a time.
    let row = new Array<number>(said.length + 1).fill(0);
    for (let to = from; to < heard.length; to += 1) {
      const next = new Array<number>(said.length + 1).fill(0);
      for (let j = 1; j <= said.length; j += 1) {
        next[j] = said[j - 1] === heard[to] ? row[j - 1]! + 1 : Math.max(row[j]!, next[j - 1]!);
      }
      row = next;
      const found = row[said.length]!;
      if (!said.includes(heard[to]!)) continue;
      if (
        !best ||
        found > best.found ||
        (found === best.found && to - from < best.to - best.from)
      ) {
        best = { from, to, found };
      }
    }
  }
  return best;
}

/**
 * A voice clip's own words heard outside the part's lines (#275): two or more in a row, as the
 * clip says them. Each line (a line and its reply) is taken out as one span, in order, so a word
 * the line shares with the clip ("I") is not taken from the clip's words in front of it. Live
 * (2026-12-11, a two-person Make it 30 s part): "I honestly... You never told me you were
 * leaving." — the other person's clip says "I honestly"; two words over passed the line check.
 */
export function voiceClipWordsHeard(
  transcript: string,
  lines: readonly string[],
  clipWords: ReadonlyArray<string | undefined>
): boolean {
  const pairs = new Set<string>();
  for (const words of clipWords) {
    const said = spokenWords(words ?? '').map(squashStretched);
    for (let i = 0; i + 1 < said.length; i += 1) pairs.add(`${said[i]} ${said[i + 1]}`);
  }
  if (!pairs.size) return false;
  return heardOutsideLines(transcript, lines).some(piece =>
    piece.some((word, i) => i + 1 < piece.length && pairs.has(`${word} ${piece[i + 1]}`))
  );
}

/**
 * Short words too common to tell a prompt's run from everyday speech: a run of two counts only
 * when one of its words is not one of these ("look reference", "exactly as" count; "in the",
 * "as in", "of her" do not).
 */
const PROMPT_RUN_COMMON_WORDS: ReadonlySet<string> = new Set(
  (
    'a an the and or but nor so if as at by for from in into of off on onto out over to up ' +
    'with is are was were be been am it its this that these those there here then than ' +
    'i im me my you your youre he him his she her hers we us our they them their not no ' +
    'do does did can will just all one have has had would could should ' +
    'what who how when where why about like'
  ).split(' ')
);

/**
 * Words of the part's own prompt heard outside its lines (#554): two or more in a row, as the
 * prompt has them. Live (2026-12-18, Make longer, MiniMax-H3): "Look reference. I kept your …"
 * — the picture label "<Picture 2>: look reference." said before the line; two words over passed
 * the line check. Words the lines say are not the prompt's, and a run of only common short words
 * (PROMPT_RUN_COMMON_WORDS) is not counted. Each line is taken out as one span, as
 * voiceClipWordsHeard does.
 */
export function promptWordsHeard(
  transcript: string,
  lines: readonly string[],
  promptText: string
): boolean {
  const lineWords = new Set(lines.flatMap(line => spokenWords(line).map(squashStretched)));
  const counts = (word: string) => !lineWords.has(word);
  const pairs = new Set<string>();
  // Sentence by sentence: the last word of one and the first of the next are not a run.
  for (const sentence of promptText.split(/[.!?:;\n]+/)) {
    const said = spokenWords(sentence).map(squashStretched);
    for (let i = 0; i + 1 < said.length; i += 1) {
      const [a, b] = [said[i]!, said[i + 1]!];
      if (!counts(a) || !counts(b)) continue;
      if (PROMPT_RUN_COMMON_WORDS.has(a) && PROMPT_RUN_COMMON_WORDS.has(b)) continue;
      pairs.add(`${a} ${b}`);
    }
  }
  if (!pairs.size) return false;
  return heardOutsideLines(transcript, lines).some(piece =>
    piece.some((word, i) => i + 1 < piece.length && pairs.has(`${word} ${piece[i + 1]}`))
  );
}

/**
 * What was heard, in pieces, once each line is taken out as one span (in order, lineSpan): words
 * either side of a line taken out are not in a row. A line heard too little (under 60 % of its
 * words) is left in.
 */
function heardOutsideLines(transcript: string, lines: readonly string[]): string[][] {
  const pieces: string[][] = [spokenWords(transcript).map(squashStretched)];
  for (const line of lines) {
    const said = spokenWords(line).map(squashStretched);
    if (!said.length) continue;
    let best: { piece: number; from: number; to: number; found: number } | null = null;
    pieces.forEach((piece, at) => {
      const span = lineSpan(piece, said);
      if (
        span &&
        (!best ||
          span.found > best.found ||
          (span.found === best.found && span.to - span.from < best.to - best.from))
      ) {
        best = { piece: at, ...span };
      }
    });
    const found = best as { piece: number; from: number; to: number; found: number } | null;
    if (!found || found.found < said.length * 0.6) continue;
    const piece = pieces[found.piece]!;
    pieces.splice(found.piece, 1, piece.slice(0, found.from), piece.slice(found.to + 1));
  }
  return pieces;
}

/** One render of a Make longer part, as it is ranked against the part's other renders. */
export type PartTry = {
  /** It cuts to a new shot part-way (never heard then). */
  cut: boolean;
  /** Judged wrong: its words, or the other person's voice. */
  wrong: boolean;
  /** Spoken in the other person's voice (spokeInOtherVoice), whatever its words. */
  otherVoice: boolean;
  /** What Whisper heard in it ('' for nothing); undefined when it wasn't or couldn't be heard. */
  words?: string;
  /** Why it couldn't be heard. */
  unheard?: string;
};

/** A heard try's words against its lines, by the line check's own rules (lineHeardWrong). */
function partTryWords(words: string, lines: readonly string[]): { said: boolean; extra: number } {
  const left = spokenWords(words).map(squashStretched);
  const said = lines.map(line => spokenWords(line).map(squashStretched));
  const all = said.every(line => saysLine(left.join(' '), line.join(' ')));
  for (const word of said.flat()) {
    const at = left.indexOf(word);
    if (at >= 0) left.splice(at, 1);
  }
  return { said: all, extra: left.filter(word => !HEARD_FILLER_WORDS.has(word)).length };
}

/**
 * Which render of a part to keep (#443 review; the last one was kept whatever it said): no cut to
 * a new shot, then heard right in the right voice, then every line said (saysLine, so a word
 * misheard is fine), then the right voice, then the fewest words over the lines (#531 review: a
 * line with words over it in the right voice beats it said exactly in the other person's voice).
 * A tie keeps the earlier one. One that couldn't be heard counts
 * as not saying its line, with no telling how much more it says: it never beats one that was heard.
 * `lines` is empty for a wordless part, where every word heard is one too many.
 */
export function bestPartTry(tries: readonly PartTry[], lines: readonly string[]): number {
  const score = (entry: PartTry): number[] => {
    const voice = entry.otherVoice ? 1 : 0;
    if (entry.cut) return [1, 0, 0, 0, 0];
    if (entry.unheard) return [0, 1, 1, voice, Infinity];
    if (!entry.wrong) return [0, 0, 0, 0, 0];
    const { said, extra } = partTryWords(entry.words ?? '', lines);
    return [0, 1, said ? 0 : 1, voice, extra];
  };
  const scores = tries.map(score);
  let best = 0;
  scores.forEach((entry, at) => {
    const differs = entry.findIndex((value, i) => value !== scores[best]![i]);
    if (differs >= 0 && entry[differs]! < scores[best]![differs]!) best = at;
  });
  return best;
}

const GREETING_RE = /^\W*(?:hi|hello|hey)\b/i;

/**
 * The voice sample's opening leaked in front of the line: every kept voice's sample starts "Hi,
 * I'm …", and MiniMax-H3 put its "Hi," before a line that has none (the flagship's 10C, "Hi,
 * Leaning Tower.", 2026-11-16) — one word, under saysMoreThanLine's three.
 */
function opensWithSampleGreeting(transcript: string, line: string): boolean {
  return GREETING_RE.test(transcript) && !GREETING_RE.test(line);
}

function saysMoreThanLineHeard(transcript: string, line: string, extra: number): boolean {
  const heard = spokenWords(transcript);
  const said = spokenWords(line);
  if (!said.length || !heard.length) return false;
  // Every word of the line taken out once (in any order: Whisper reorders nothing, but a word
  // misheard stays in as one word over).
  const left = [...heard];
  for (const word of said) {
    const at = left.indexOf(word);
    if (at >= 0) left.splice(at, 1);
  }
  const twice =
    said.length >= 3 && said.filter(word => left.includes(word)).length >= said.length * 0.7;
  return twice || left.length >= extra;
}

/** Below this RMS (dBFS) a clip's loudest window is not speech worth anchoring a voice on. */
export const VOICE_ANCHOR_MIN_DB = -40;

/**
 * Where a clip speaks most (M11 T16): the start (s) of its loudest `windowSec` window, stepping
 * `stepSec`, and that window's RMS in dBFS — the voice reference for its talking parts.
 */
export function loudestWindow(
  samples: Int16Array,
  sampleRate: number,
  windowSec: number,
  stepSec = 0.1
): { start: number; db: number } {
  const size = Math.max(1, Math.round(windowSec * sampleRate));
  const step = Math.max(1, Math.round(stepSec * sampleRate));
  let best = { start: 0, db: -Infinity };
  for (let from = 0; from + size <= Math.max(size, samples.length); from += step) {
    let sum = 0;
    const end = Math.min(samples.length, from + size);
    for (let i = from; i < end; i += 1) sum += (samples[i]! / 32768) ** 2;
    const db = 10 * Math.log10(sum / size + 1e-12);
    if (db > best.db) best = { start: from / sampleRate, db };
    if (from + size >= samples.length) break;
  }
  return best;
}

/** How long each end of a voice clip must be quiet, and how far under the clip's level. */
const ANCHOR_EDGE_SEC = 0.06;
const ANCHOR_EDGE_UNDER_DB = 25;

/**
 * The voice clip's window (M11 T16): the loudest `windowSec` whose first and last
 * ANCHOR_EDGE_SEC are quiet — it starts and ends between words. Live (2026-11-03, six 5 s
 * talking clips): the loudest window had opened on the tail of a word, and H3's reference model
 * copied that opening into the new clip's first 0.2 s (a blip before the line; the clip's first
 * 0.2 s correlated 0.70 with the reference's). The loudest window when no window has quiet ends.
 */
export function voiceAnchorWindow(
  samples: Int16Array,
  sampleRate: number,
  windowSec: number
): { start: number; db: number } {
  const size = Math.max(1, Math.round(windowSec * sampleRate));
  const edge = Math.max(1, Math.round(ANCHOR_EDGE_SEC * sampleRate));
  const step = Math.max(1, Math.round(0.02 * sampleRate));
  const rms = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i += 1) sum += (samples[i]! / 32768) ** 2;
    return 10 * Math.log10(sum / Math.max(1, to - from) + 1e-12);
  };
  let best = { start: -1, db: -Infinity };
  for (let from = 0; from + size <= samples.length; from += step) {
    const db = rms(from, from + size);
    if (db <= best.db) continue;
    const quiet = db - ANCHOR_EDGE_UNDER_DB;
    if (rms(from, from + edge) > quiet || rms(from + size - edge, from + size) > quiet) continue;
    best = { start: from / sampleRate, db };
  }
  return best.start < 0 ? loudestWindow(samples, sampleRate, windowSec) : best;
}

/** What the first frame shows: what the person holds, read once by the vision model. */
export type ShotInventory = {
  held: string[];
  shows?: string;
  /** How many people are clearly in view (M11 T21: two-person parts); 1 when it can't say. */
  people?: number;
};

/** The vision model's instructions for {@link parseShotInventory}. */
export const SHOT_INVENTORY_SYSTEM =
  'Look at the photo. Say in one plain sentence what it shows: who, where they are and what is around them (e.g. "a woman in a dress standing by the railing of a narrow balcony at night"). Count the people clearly in view (not tiny figures far in the background). Then list only the objects that are in someone\'s hand right now, each object once, saying how many there are and who holds it, e.g. "a phone in her right hand", "one glass shared by both women", "a cup in each woman\'s hand" — not things standing on a table or lying nearby, not clothes, jewellery or bags worn, and not straws, lids or other parts of something already listed. Reply with JSON only: {"shows":"...","people":1,"held":["..."]}, held empty when the hands are empty.';

/** The objects held, from the vision model's reply (at most three, each short). */
export function parseShotInventory(reply: string | null | undefined): ShotInventory {
  const text = (reply ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '');
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return { held: [] };
  try {
    const parsed = JSON.parse(json) as { held?: unknown; shows?: unknown; people?: unknown };
    const held = Array.isArray(parsed.held)
      ? parsed.held
          .filter((item): item is string => typeof item === 'string')
          .map(item => item.replace(/\s+/g, ' ').trim().replace(/[.]+$/, ''))
          .filter(item => item.length > 1 && item.length <= 80 && !/^(nothing|none)\b/i.test(item))
      : [];
    const shows =
      typeof parsed.shows === 'string'
        ? parsed.shows.replace(/\s+/g, ' ').trim().slice(0, 240)
        : '';
    const people =
      typeof parsed.people === 'number' && Number.isFinite(parsed.people)
        ? Math.min(4, Math.max(1, Math.round(parsed.people)))
        : undefined;
    return {
      held: held.slice(0, 3),
      ...(shows ? { shows } : {}),
      ...(people && people > 1 ? { people } : {}),
    };
  } catch {
    return { held: [] };
  }
}

/** The numbered beats from the LLM's reply (stage directions and quotes dropped). */
export function parseExtendBeats(reply: string | null | undefined): string[] {
  return (reply ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split('\n')
    .map(line => line.match(/^\s*\d+\s*[.):-]\s*(.+)$/)?.[1] ?? '')
    .map(line =>
      line
        .replace(/["“”]/g, '')
        .replace(/\*[^*]+\*/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(line => line.split(' ').length >= 3)
    .map(line => line.slice(0, 240));
}

/** Beats when the LLM is off or says nothing usable: the shot carries on, gently. */
/** Things worn that a beat may not put on or take off unless the picture already shows them. */
const WORN_THINGS =
  /\b(sun ?glasses|glasses|shades|hats?|caps?|scarf|scarves|necklaces?|earrings?|bracelets?|jewell?ery|bags?|purses?|watch(es)?)\b/gi;
/** Picking something up, putting it down, or drinking from it. */
const HANDLES_THINGS =
  /\b(picks?|picking) up\b|\b(puts?|putting|sets?|setting|places?|placing) (it |them |her \w+ |his \w+ |the \w+ )?down\b|\b(grabs?|lifts?|reaches for|sips?|drinks?|takes? a (sip|drink))\b/i;

/**
 * A written beat that would make something pop in or out, swapped for a safe one (live, v3.4.6:
 * every draft of a keyframe put sunglasses on her that the first frame never showed, and another
 * had her sip from a glass while the same glass stayed on the table). Unsafe: a worn thing the
 * first frame (`shows`), what she holds and the player's direction don't name; picking up,
 * putting down or drinking when her hands are empty and the direction doesn't ask for it — the
 * player can still have her finish her drink. The player's own beats are never screened.
 */
export function screenExtendBeat(
  beat: string,
  context: { shows?: string; held?: readonly string[]; direction?: string; people?: number },
  index = 0
): string {
  const known = [context.shows, ...(context.held ?? []), context.direction].join(' ').toLowerCase();
  const worn = (beat.match(WORN_THINGS) ?? []).some(word => {
    const stem = word
      .toLowerCase()
      .replace(/(es|s)$/, '')
      .replace(/\s+/g, ' ');
    return !known.includes(stem);
  });
  const handles =
    HANDLES_THINGS.test(beat) &&
    !(context.held ?? []).length &&
    !(context.direction && HANDLES_THINGS.test(context.direction));
  return worn || handles ? safeExtendBeat(index, context.people) : beat;
}

/** A small movement where they are, nothing handled or put on: what a screened beat becomes. */
export function safeExtendBeat(index = 0, people = 1): string {
  const steps =
    people >= 2
      ? [
          'They stay where they are, sharing a look and a small smile.',
          'They shift a little where they are and settle, relaxed.',
          'They lean a little closer and laugh softly, staying where they are.',
        ]
      : [
          'She shifts a little where she is and settles, relaxed.',
          'She turns her head slowly, takes a breath, and smiles to herself.',
          'She stretches a little where she is, then relaxes again.',
        ];
  return steps[index % steps.length]!;
}

export function fallbackExtendBeats(
  count: number,
  heat: SpokenLineHeat = 'clean',
  /** A talking clip's parts: gestures in place (see TALK_BEATS). */
  talking?: { speaker?: 'She' | 'He' }
): string[] {
  if (talking) {
    const who = talking.speaker ?? 'She';
    const her = who === 'He' ? 'his' : 'her';
    const steps = [
      `${who} keeps talking where ${who === 'He' ? 'he' : 'she'} is, with a small nod and a hand gesture.`,
      `${who} smiles and tilts ${her} head a little, staying exactly where ${who === 'He' ? 'he' : 'she'} is.`,
      `${who} glances aside for a moment, then back at the camera.`,
      `${who} gestures with one hand as ${who === 'He' ? 'he' : 'she'} talks, the same distance from the camera.`,
    ];
    return Array.from({ length: count }, (_, index) => steps[index % steps.length]!);
  }
  const steps =
    heat === 'sensual' || heat === 'explicit'
      ? [
          'They keep going, the same moment continuing, slow and close.',
          'A slow kiss, hands moving over each other, breathing deeper.',
          'They hold each other closer, the rhythm steady, eyes half closed.',
          'A small smile between them as the moment goes on.',
        ]
      : [
          'She carries on with what she is doing, relaxed and natural.',
          'She pauses, glances around, and smiles to herself.',
          'She shifts her weight and picks up where she left off.',
          'She looks toward the camera for a moment, then back to what she is doing.',
        ];
  return Array.from({ length: count }, (_, index) => steps[index % steps.length]!);
}

type GraphNode = { class_type?: string; inputs?: Record<string, unknown> };
type Graph = Record<string, GraphNode>;

const WAN_I2V = /^Wan.*(ImageToVideo|FirstLastFrame)/;
const SAVE_NODES = /^(SaveAnimatedWEBP|SaveAnimatedPNG|SaveVideo|SaveWEBM|VHS_VideoCombine)$/;

/** The graph is a WAN image-to-video clip this module can replay. */
export function isWanClipGraph(graph: Graph): boolean {
  return Object.values(graph).some(node => WAN_I2V.test(node?.class_type ?? ''));
}

function linkId(value: unknown): string | null {
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : null;
}

/** The text-encode node feeding `ref` (through conditioning / LoRA nodes, a few hops). */
function findTextNode(graph: Graph, ref: unknown, depth = 0): GraphNode | null {
  const id = linkId(ref);
  const node = id ? graph[id] : undefined;
  if (!node || depth > 6) return null;
  if (typeof node.inputs?.text === 'string') return node;
  for (const key of ['conditioning', 'positive', 'conditioning_to', 'conditioning_1']) {
    const found = findTextNode(graph, node.inputs?.[key], depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * The clip's own WAN graph (from ComfyUI history) as the next segment: starts on `lastFrame`,
 * says `beat` before its own prompt, a new seed, no end pose, saved under `prefix`. Returns the
 * patched copy and its save node, or null when it is not a graph this can replay.
 */
export function patchWanReplayGraph(
  source: Graph,
  input: {
    lastFrame: string;
    beat: string;
    seed: number;
    prefix: string;
  }
): { graph: Graph; saveNode: string } | null {
  const graph = JSON.parse(JSON.stringify(source)) as Graph;
  const i2v = Object.values(graph).find(node => WAN_I2V.test(node?.class_type ?? ''));
  const startId = linkId(i2v?.inputs?.start_image);
  const loader = startId ? graph[startId] : undefined;
  if (!i2v?.inputs || !loader?.inputs || !/LoadImage/.test(loader.class_type ?? '')) return null;
  loader.inputs.image = input.lastFrame;
  delete i2v.inputs.end_image;
  const text = findTextNode(graph, i2v.inputs.positive);
  if (text?.inputs) {
    // The clip's own prompt with the part's beat as its action (M11 T1); else the beat in front.
    const own = String(text.inputs.text ?? '');
    text.inputs.text = withPartAction(own, input.beat) ?? `${input.beat.trim()} ${own}`.trim();
  }
  let seeded = 0;
  for (const node of Object.values(graph)) {
    for (const key of ['seed', 'noise_seed']) {
      if (typeof node?.inputs?.[key] === 'number') {
        node.inputs[key] = (input.seed + seeded) % 2 ** 32;
        seeded += 1;
      }
    }
  }
  const save = Object.entries(graph).find(([, node]) => SAVE_NODES.test(node?.class_type ?? ''));
  if (!save) return null;
  if (save[1].inputs) save[1].inputs.filename_prefix = input.prefix;
  return { graph, saveNode: save[0] };
}

/** How far back from a part's end its start frame for the next part may be picked (frames). */
export const FACE_ANCHOR_WINDOW = 24;
/** Frames apart, the candidates looked at in that window. */
export const FACE_ANCHOR_STEP = 4;

/**
 * Which frame the next part starts from (M11 T4): a part that ended on a turned or small face made
 * the next part invent a new one (face match 0.30 by the third part, against 0.54 when the face
 * stayed in view). The candidate whose face best matches the Cast's, the latest within 0.03 of the
 * best (the part is cut there; no shorter than needed); no face anywhere: the last frame.
 */
export function pickAnchorFrame(
  candidates: ReadonlyArray<{ index: number; similarity: number | null }>,
  lastIndex: number
): { index: number; similarity: number | null } {
  const scored = candidates.filter(
    (entry): entry is { index: number; similarity: number } => typeof entry.similarity === 'number'
  );
  if (!scored.length) return { index: lastIndex, similarity: null };
  const best = Math.max(...scored.map(entry => entry.similarity));
  const near = scored.filter(entry => entry.similarity >= best - 0.03);
  return near.reduce((latest, entry) => (entry.index > latest.index ? entry : latest));
}

/**
 * The look's <Picture N> tags once some references could not be had: `kept` lists which of the
 * references (0-based, in the order sent) made it. Picture 1 is the start frame; a tag for a
 * missing one points there instead.
 */
export function renumberH3Pictures(look: string | undefined, kept: number[]): string | undefined {
  return look?.replace(/<Picture (\d+)>/g, (_tag, n: string) => {
    const at = kept.indexOf(Number(n) - 2);
    return `<Picture ${at < 0 ? 1 : at + 2}>`;
  });
}

/**
 * The look's <Picture N> tags for a part whose start frame is pinned, not sent as a picture (a
 * talking part, withH3VoiceAnchor): the Cast's pictures are numbered from 1 there, so each tag
 * moves down one and a tag for the start frame (<Picture 1>) says "the first frame". Numbered as
 * withH3References numbers them, a talking part's "clothes as in <Picture 3>" pointed at no
 * picture, and "as in <Picture 1>" at her face picture (plate test, 2026-12-09).
 */
export function h3LookWithoutStartFrame(look: string | undefined): string | undefined {
  return look?.replace(/<Picture (\d+)>/g, (_tag, n: string) =>
    Number(n) <= 1 ? 'the first frame' : `<Picture ${Number(n) - 1}>`
  );
}

/**
 * The Cast's pictures and words for H3's reference model (M11), as tested: the face lock as her
 * face, the look plate for her face, hair and build — not her clothes, which stay as in the frame
 * a part starts from (<Picture 1>) — and her appearance said. A plate in another outfit did not
 * change the clothes; faces held 0.64–0.69 from a start at 0.30.
 *
 * `outfit`: the dressed plate the take was rendered from (the slot's own clothes). It takes the
 * look plate's place and shows her clothes too. Live on a T5 Cast (2026-10-29) whose mint dress
 * had drifted to beige inside the first clip: the dress came back to mint with her pink shoes and
 * the framing held wide, where the look plate let the clothes go white and the camera push in.
 */
export function castReferencesForExtend(
  cast: { face?: string; body?: string; look?: string; outfit?: string },
  lead: 'man' | 'woman' = 'woman'
): {
  references?: Array<{ url: string; shows: string }>;
  look?: string;
} {
  const [their, Their] = lead === 'man' ? ['his', 'His'] : ['her', 'Her'];
  const outfit = cast.outfit?.trim();
  const references = [
    ...(cast.face ? [{ url: cast.face, shows: `${their} face` }] : []),
    ...(outfit
      ? [
          {
            url: outfit,
            shows: `${their} face, hair, build and the clothes ${lead === 'man' ? 'he' : 'she'} is wearing`,
          },
        ]
      : cast.body
        ? [{ url: cast.body, shows: `${their} face, hair and build, not ${their} clothes` }]
        : []),
  ];
  if (!references.length) return {};
  // Picture 1 is the frame the part starts from; the references follow it.
  const clothes = outfit
    ? `${Their} clothes are exactly as in <Picture ${references.length + 1}>: the same garment, colour and shoes.`
    : `${Their} clothes are exactly as in <Picture 1>.`;
  return {
    references,
    look: [cast.look?.trim(), clothes].filter(Boolean).join(' '),
  };
}

/** Below this a part's face is likely someone else's (the Cast's own plate scores 0.40–0.70). */
export const FACE_HELD_MIN = 0.4;

/**
 * What to say about the faces of a longer clip's parts (M11 T4): '' when every scored part held,
 * else which parts may not look like the Cast. `faces[k]` is the start frame of new part k + 1
 * (the first clip isn't counted, #392).
 */
export function extendFacesNote(faces: ReadonlyArray<number | null> | undefined): string {
  const off = (faces ?? []).flatMap((similarity, k) =>
    // The first new part is part 1, as the page and the other notes number them (#392).
    typeof similarity === 'number' && similarity < FACE_HELD_MIN ? [extendPartNumber(k)] : []
  );
  if (!off.length) return '';
  const parts =
    off.length === 1
      ? `Part ${off[0]}`
      : `Parts ${off.slice(0, -1).join(', ')} and ${off[off.length - 1]}`;
  return `${parts} of the longer clip may not look like the Cast — the face changed. Make it again, or cut there in Cut.`;
}

/**
 * Why a start frame between parts went on without its detail restored (#373): this ComfyUI has
 * no SeedVR2 model, ComfyUI couldn't be checked for it (the read failed or timed out), or the
 * restore itself failed. The frame is then sharpened instead, as before.
 */
export type ExtendRestoreSkip = 'not-installed' | 'unchecked' | 'failed';

const RESTORE_SKIP_WHY: Record<ExtendRestoreSkip, string> = {
  'not-installed': 'this ComfyUI has no SeedVR2 model',
  unchecked: 'ComfyUI couldn’t be checked for the SeedVR2 model',
  failed: 'the SeedVR2 restore failed',
};

/**
 * A job's skipped restores (#373): the first reason, how many part joins were skipped, of how
 * many went through the restore step. Live answer only: never journaled (storedExtendJob).
 */
export type ExtendRestoreReport = {
  restoreSkipped?: ExtendRestoreSkip;
  restoreSkippedParts?: number;
  restoreJoins?: number;
};

/**
 * What to do next, after "…sharpened instead" (#380, the owner's words): install SeedVR2 from
 * Get models — its path built from the menus' own labels (ui-labels.ts), so NoteText makes it a
 * link — or make it longer again to retry.
 */
function restoreSkipNextStep(reason: ExtendRestoreSkip, one = false): string {
  return reason === 'not-installed'
    ? `, so the ${one ? 'join' : 'joins'} may look a little softer. To restore detail, install SeedVR2 from ${getModelsPath()}, then make it longer again.`
    : '. Make it longer again to retry.';
}

/**
 * What a longer clip's notice says about its skipped restores (#373), or '' when none was:
 * "Detail wasn’t restored at 2 of 5 part joins: <why>. Those start frames were sharpened
 * instead<next step>."
 */
export function extendRestoreSkippedNote(job: ExtendRestoreReport): string {
  const reason: unknown = job.restoreSkipped;
  if (typeof reason !== 'string' || !Object.hasOwn(RESTORE_SKIP_WHY, reason)) return '';
  const why = RESTORE_SKIP_WHY[reason as ExtendRestoreSkip];
  const skipped = job.restoreSkippedParts;
  const joins = job.restoreJoins;
  if (
    typeof skipped === 'number' &&
    typeof joins === 'number' &&
    Number.isInteger(skipped) &&
    Number.isInteger(joins) &&
    skipped >= 1 &&
    joins >= skipped
  ) {
    // One skipped: "That start frame … so the join may look …" (#380 review).
    const one = skipped === 1;
    return `Detail wasn’t restored at ${skipped} of ${joins} part ${joins === 1 ? 'join' : 'joins'}: ${why}. ${one ? 'That start frame was' : 'Those start frames were'} sharpened instead${restoreSkipNextStep(reason as ExtendRestoreSkip, one)}`;
  }
  return `Detail between parts wasn’t restored: ${why}. The start frames were sharpened instead${restoreSkipNextStep(reason as ExtendRestoreSkip)}`;
}

/**
 * The longer clip's keyframe check for its Gallery entry (M12 T3): every part whose keyframe failed
 * all its drafts, or '' (a check that ran and passed — clears an earlier miss when merged).
 */
export function extendKeyframeMiss(misses: readonly string[] | undefined): string {
  return (misses ?? [])
    .map(miss => miss.trim())
    .filter(Boolean)
    .join('; ');
}

/**
 * One vision question asked of a keyframe draft (extend-server.ts addsSomething, personChanged,
 * stillHolds): its answer, or null with why it couldn't say (2026-12-06: a check that didn't run
 * was read as "no", so a keyframe never looked at was called clean).
 */
export type KeyframeCheckAnswer = { answer: boolean | null; reason?: LlmFallbackReason };

/** What one keyframe draft was found to have (extend-server.ts keyframeEditor). */
export type KeyframeDraftChecks = {
  /** Still held, one answer per thing held before. */
  held: readonly KeyframeCheckAnswer[];
  /** Something new in the place. */
  adds: KeyframeCheckAnswer;
  /** Something put on, taken off or brought in on the person. */
  personChanged: KeyframeCheckAnswer;
  /** Faces more or fewer than the shot has (0 when not counted). */
  faceOff: number;
  /** Hands over two a person (0 when not counted). */
  handsOver: number;
  /** True when the face/hand detector could not answer (#993). */
  facesUnchecked?: boolean;
  /** Specific unchecked note for a failed or partial face/hand count (#993). */
  countUnchecked?: string | null;
  /** Share of the picture that changed (0–1). */
  moved: number;
};

/** A keyframe draft's score: its weighted misses, the misses said, and the checks it didn't get. */
export type KeyframeDraftScore = {
  extra: number;
  misses: string[];
  /** "new things in the place not checked (the LLM timed out)" — empty when every check answered. */
  unchecked: string[];
  /** Why each unanswered check couldn't say (same order as `unchecked`). */
  uncheckedReasons: LlmFallbackReason[];
};

/** Share of a picture's cells that changed past which a keyframe has left the place. */
export const KEYFRAME_PLACE_CHANGED = 0.5;

/**
 * A keyframe draft's checks scored (pure). Misses weigh as they always did (a dropped thing 5, a
 * new thing or a change on the person 4, the place gone 10, a face or hand 1); a check that
 * couldn't answer is not a pass — it is listed as unchecked, with why.
 */
export function scoreKeyframeDraft(checks: KeyframeDraftChecks): KeyframeDraftScore {
  const dropped = checks.held.filter(item => item.answer === false).length;
  const added = checks.adds.answer === true ? 4 : 0;
  const changed = checks.personChanged.answer === true ? 4 : 0;
  const moved = checks.moved > KEYFRAME_PLACE_CHANGED;
  const extra =
    dropped * 5 + added + changed + checks.faceOff + checks.handsOver + (moved ? 10 : 0);
  const misses = [
    dropped ? `dropped ${dropped === 1 ? 'what was held' : `${dropped} things held`}` : '',
    added ? 'something new in the place' : '',
    changed ? 'something put on or taken off' : '',
    checks.faceOff
      ? `${checks.faceOff === 1 ? 'a face' : `${checks.faceOff} faces`} too many or missing`
      : '',
    checks.handsOver ? 'an extra hand' : '',
    moved ? 'the place changed' : '',
  ].filter(Boolean);
  const unchecked: string[] = [];
  const uncheckedReasons: LlmFallbackReason[] = [];
  const unanswered = (what: string, check: KeyframeCheckAnswer | undefined) => {
    if (!check || check.answer !== null) return;
    const reason = check.reason ?? 'other';
    unchecked.push(`${what} not checked (${LLM_FALLBACK_REASON_TEXT[reason]})`);
    uncheckedReasons.push(reason);
  };
  unanswered(
    'what was held',
    checks.held.find(item => item.answer === null)
  );
  unanswered('new things in the place', checks.adds);
  unanswered('what is worn or held', checks.personChanged);
  // Record a failed face/hand count as unchecked without pushing to uncheckedReasons so the number
  // of redraws is unchanged (#993).
  if (checks.countUnchecked) {
    unchecked.push(checks.countUnchecked);
  } else if (checks.facesUnchecked) {
    unchecked.push('faces and hands not checked (the detector did not answer)');
  }
  return { extra, misses, unchecked, uncheckedReasons };
}

/** Clean: no misses, and every check answered (an unchecked draft is never clean). */
export function keyframeDraftClean(score: KeyframeDraftScore): boolean {
  return score.extra === 0 && score.unchecked.length === 0;
}

/**
 * Whether drawing the keyframe again could tell more: false once it is clean, or when it has no
 * misses and every check that didn't answer can't on any draft (the LLM off, no vision model) —
 * a redraw would cost a render and come back unchecked again.
 */
export function keyframeDraftWorthRedrawing(score: KeyframeDraftScore): boolean {
  if (score.extra > 0) return true;
  return score.uncheckedReasons.some(reason => reason !== 'off' && reason !== 'novision');
}

/** Whether draft `a` beats `b`: fewer misses (weighted), then fewer unchecked. */
export function betterKeyframeDraft(a: KeyframeDraftScore, b: KeyframeDraftScore | null): boolean {
  if (!b) return true;
  if (a.extra !== b.extra) return a.extra < b.extra;
  return a.unchecked.length < b.unchecked.length;
}

/**
 * A part's number in a longer clip's notes, from its 0-based index among the new parts: the first
 * new part is part 1, as the Make it 30 s sheet and its progress number them (#392). Every note —
 * keyframe, face, hearing — counts this way, so "part 3" is one piece of the clip.
 */
export function extendPartNumber(index: number): number {
  return index + 1;
}

/** A part with no line that needs a listen (#391). */
export type WordlessPartNote = {
  /** 1-based (extendPartNumber). */
  part: number;
  /** 'lowered': it spoke and was turned down; 'loud': it spoke and turning it down failed. */
  state: 'lowered' | 'loud' | 'unchecked';
  /** What was heard ('lowered', 'loud'); none when only its pitch gave the voice away. */
  heard?: string;
  /** Why it wasn't checked ('unchecked'). */
  why?: string;
};

/** A new part's keyframe notes (M12 T3): its failed drafts' misses and what wasn't checked. */
export function keyframeNoteLines(
  index: number,
  drawn: { misses: readonly string[]; unchecked: readonly string[] }
): { miss?: string; unchecked?: string } {
  const part = extendPartNumber(index);
  return {
    ...(drawn.misses.length ? { miss: `part ${part}: ${drawn.misses.join(', ')}` } : {}),
    ...(drawn.unchecked.length ? { unchecked: keyframeUncheckedLine(part, drawn.unchecked) } : {}),
  };
}

/** What the longer clip's job says of a part whose keyframe wasn't fully checked. */
export function keyframeUncheckedLine(part: number, unchecked: readonly string[]): string {
  return `part ${part}: ${unchecked.join(', ')}`;
}

/** A job's keyframeUnchecked as read (old jobs have none; anything unreadable is dropped). */
export function normalizeKeyframeUnchecked(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === 'string' && Boolean(line.trim()))
    : [];
}

/** The parts named in a job's keyframeUnchecked lines ("part 3: …"), in order. */
function uncheckedParts(lines: readonly string[]): number[] {
  return lines.flatMap(line => {
    const match = /^part (\d+)\b/i.exec(line.trim());
    return match ? [Number(match[1])] : [];
  });
}

function partsSaid(parts: readonly number[]): string {
  return parts.length === 1
    ? `part ${parts[0]}`
    : `parts ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * The toast for a longer clip whose keyframes weren't all checked: '' when every one was.
 * "Part 3's keyframe couldn't be checked — look at it."
 */
export function extendKeyframeUncheckedNote(unchecked: unknown): string {
  const lines = normalizeKeyframeUnchecked(unchecked);
  if (!lines.length) return '';
  const parts = uncheckedParts(lines);
  if (parts.length === 1) return `Part ${parts[0]}’s keyframe couldn’t be checked — look at it.`;
  if (parts.length > 1) {
    return `Parts ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}’s keyframes couldn’t be checked — look at them.`;
  }
  return 'A keyframe couldn’t be checked — look at it.';
}

/**
 * The longer clip's keyframe checks for its Gallery entry: the failed parts (keyframeMiss) and,
 * for parts a check couldn't look at, an unchecked 'keyframe' entry with why — never read as a
 * pass. Undefined when there is nothing to record.
 */
export function extendKeyframeChecks(
  job: Pick<ClipExtendJob, 'keyframeMisses' | 'keyframeUnchecked' | 'keyframeUncheckedReason'>,
  at = Date.now()
): Omit<GalleryPlayChecks, 'at'> | undefined {
  const miss = extendKeyframeMiss(job.keyframeMisses);
  const lines = normalizeKeyframeUnchecked(job.keyframeUnchecked);
  const reason: LlmFallbackReason =
    typeof job.keyframeUncheckedReason === 'string' &&
    job.keyframeUncheckedReason in LLM_FALLBACK_REASON_TEXT
      ? job.keyframeUncheckedReason
      : 'other';
  const parts = uncheckedParts(lines);
  const detectorRe = /\b(?:faces and hands|faces|hands) not checked \([^)]+\)/i;
  const detectorNotes = [
    ...new Set(
      lines.map(line => line.match(detectorRe)?.[0]).filter((x): x is string => Boolean(x))
    ),
  ];
  const hasLlmLine = lines.some(line => !detectorRe.test(line));
  const detailText = detectorNotes.length
    ? hasLlmLine || job.keyframeUncheckedReason
      ? `${LLM_FALLBACK_REASON_TEXT[reason]}; ${detectorNotes.join('; ')}`
      : detectorNotes.join('; ')
    : LLM_FALLBACK_REASON_TEXT[reason];
  const checks: Omit<GalleryPlayChecks, 'at'> = {
    ...(miss ? { keyframeMiss: miss } : {}),
    ...(lines.length
      ? {
          unchecked: [
            uncheckedEntry(
              'keyframe',
              reason,
              parts.length
                ? `${partsSaid(parts)} — ${detailText}`
                : detectorNotes.length
                  ? detailText
                  : undefined,
              at
            ),
          ],
        }
      : {}),
  };
  return Object.keys(checks).length ? checks : undefined;
}

/**
 * The clip's own prompt with a part's beat as its action (M11 T1): the `Action: …` (still-clip
 * template) or `Scene: …` (intimate template) sentence swapped, so every other line — the place,
 * the clothes holding, the people, ages and the quality words — stays word for word, and the first
 * clip's action is not done again. Null when the prompt has neither.
 */
export function withPartAction(prompt: string, beat: string): string | null {
  const action = beat.trim().replace(/[.\s]+$/, '');
  if (!action) return null;
  for (const label of ['Action', 'Scene']) {
    // The whole action, every sentence of it, up to the line that follows it in the templates
    // (still/clip-prompt.ts, play/intimate-clip-prompt.ts). Cut at its first full stop, "Loose
    // Lana and Older Man, the two of them together." went and "AN OLDER MAN approaches, holding
    // two full glasses" stayed in every part: a new man in a suit walked in with glasses at 9 s
    // and 24 s of a 30 s clip (2026-11-20).
    const whole = new RegExp(`${label}: [^]*?\\.(?=\\s+(?:${AFTER_ACTION})|\\s*$)`);
    if (whole.test(prompt)) return prompt.replace(whole, () => `${label}: ${action}.`);
    const pattern = new RegExp(`${label}: [^]*?\\.(?=\\s|$)`);
    if (pattern.test(prompt)) return prompt.replace(pattern, () => `${label}: ${action}.`);
  }
  return null;
}

/** What follows the action in a clip prompt: the motion, the end pose, the age sentence. */
const AFTER_ACTION = [
  'Motion:',
  'By the end of the clip,',
  'The place, light and clothes',
  'Faces?:',
  'Camera:',
  '(?:Both are|She is|He is|They are|Everyone in the picture is) (?:clearly )?(?:an )?adults?',
].join('|');

/** A long H3 part's most content (s): H3_LONG_PART_FRAMES less the start frame it drops. */
export const H3_LONG_PART_SECONDS = 15;
/** One block of a long part when the player left its length (H3's own shot, less the blend). */
export const H3_BLOCK_SECONDS = 5;

/**
 * Wordless H3 parts grouped into long parts (M11 T13): each beat is a block of its own length (or
 * H3_BLOCK_SECONDS), consecutive blocks share a render while they fit H3_LONG_PART_SECONDS — a
 * 30 s clip is two hops, not five.
 */
export function groupH3Blocks(
  beats: readonly string[],
  partSeconds: readonly number[] = []
): Array<{ blocks: Array<{ beat: string; seconds: number }>; seconds: number }> {
  const groups: Array<{ blocks: Array<{ beat: string; seconds: number }>; seconds: number }> = [];
  beats.forEach((beat, index) => {
    const asked = partSeconds[index];
    const seconds = asked && asked > 0 ? Math.min(asked, H3_BLOCK_SECONDS) : H3_BLOCK_SECONDS;
    const last = groups[groups.length - 1];
    if (last && last.seconds + seconds <= H3_LONG_PART_SECONDS + 1e-6) {
      last.blocks.push({ beat, seconds });
      last.seconds += seconds;
    } else {
      groups.push({ blocks: [{ beat, seconds }], seconds });
    }
  });
  return groups;
}

/**
 * ffmpeg filter for the stitch: each piece's video crossfades into the next over `overlap[k]`
 * frames at 24 fps, the sound likewise — or, where `overlap[k]` is 0, follows it with a hard cut,
 * the sound joined end to end with 8 ms fades either side so it doesn't click. `frames[k]` is
 * piece k's length.
 */
export function extendStitchFilter(frames: number[], overlap: number[]): string {
  const parts: string[] = [];
  let video = '[0:v]';
  let audio = '[0:a]';
  let length = frames[0]! / 24;
  for (let k = 1; k < frames.length; k += 1) {
    if ((overlap[k - 1] ?? 1) <= 0) {
      const v = `[v${k}]`;
      const a = `[a${k}]`;
      const edge = 0.008;
      parts.push(`${video}[${k}:v]concat=n=2:v=1:a=0${v}`);
      parts.push(
        `${audio}afade=t=out:st=${Math.max(0, length - edge).toFixed(4)}:d=${edge}[ao${k}];` +
          `[${k}:a]afade=t=in:st=0:d=${edge}[ai${k}];[ao${k}][ai${k}]concat=n=2:v=0:a=1${a}`
      );
      video = v;
      audio = a;
      length += frames[k]! / 24;
      continue;
    }
    const fade = Math.max(1, overlap[k - 1] ?? 1) / 24;
    const offset = Math.max(0, length - fade);
    const v = `[v${k}]`;
    const a = `[a${k}]`;
    parts.push(
      `${video}[${k}:v]xfade=transition=fade:duration=${fade.toFixed(4)}:offset=${offset.toFixed(4)}${v}`
    );
    parts.push(`${audio}[${k}:a]acrossfade=d=${fade.toFixed(4)}${a}`);
    video = v;
    audio = a;
    length = offset + frames[k]! / 24;
  }
  return frames.length > 1 ? parts.join(';') : '[0:v]null[v0];[0:a]anull[a0]';
}

export type ClipExtendJob = {
  id: string;
  status: 'running' | 'completed' | 'error';
  /** Segments rendered so far, of `total`. */
  done: number;
  total: number;
  url?: string;
  seconds?: number;
  /** How well each part's start frame matched the Cast's face (M11 T4; null: none in view). */
  faces?: Array<number | null>;
  /** Parts whose keyframe failed every draft (M12 T3): "part 3: something new in the place". */
  keyframeMisses?: string[];
  /**
   * Parts whose keyframe a check couldn't look at (2026-12-06): "part 3: new things in the place
   * not checked (the LLM timed out)" — never clean. Jobs recorded before it have none.
   */
  keyframeUnchecked?: string[];
  /** Why the first of those couldn't be checked. */
  keyframeUncheckedReason?: LlmFallbackReason;
  /**
   * The Cast's pictures the parts were made without, in words (extend-references.ts): "the
   * picture of her face couldn't be fetched (HTTP 404)". Jobs recorded before 2026-12-09 have none.
   */
  referenceDrops?: string[];
  /** None of the Cast's pictures was sent: the parts were made from the clip's own frames alone. */
  referenceDropsAll?: boolean;
  /** This ComfyUI has no H3 reference model, so no picture was tried (an expected setup case). */
  referenceModelMissing?: boolean;
  /**
   * The talking parts spoke on H3's plain model, not in the kept voice, because this ComfyUI lacks
   * its reference model (#418): the note in words (extendVoiceFallbackNote). Said in the notice, a
   * toast and the kept clip's Gallery notes. Live answer only: never journaled (storedExtendJob).
   */
  voiceFallback?: string;
  /**
   * Talking parts still heard saying something other than their line after every try (#240):
   * "part 2: “…what was heard…”". The page puts it on the clip's Gallery checks (clipSpeechMiss),
   * so the clip needs a look instead of passing. Only in the live answer: never journaled
   * (startClipExtendJob's record leaves it out), so no stored job changes shape.
   */
  linesHeardWrong?: string[];
  /**
   * Parts that couldn't be heard at all, and why (#240): "part 3: couldn’t be heard — Whisper gave
   * nothing back". Treated as linesHeardWrong: on the Gallery checks (clipSpeechMiss) and in the
   * notice, never passed. Live answer only: never journaled (storedExtendJob).
   */
  linesUnheard?: string[];
  /**
   * Parts with no line that spoke, or that couldn't be checked for speech (#391). On the Gallery
   * checks (clipSpeechMiss) and in the notice, never passed. Live answer only: never journaled
   * (storedExtendJob).
   */
  wordlessParts?: WordlessPartNote[];
  /**
   * 1-based part numbers that still had a hard cut after every retry (#532). Live answer only:
   * never journaled (storedExtendJob).
   */
  partsHardCut?: number[];
  /**
   * The clip's last frame couldn't be looked at (#417): what the parts were made for (one person,
   * or two when the lines name a partner) and why, in words. Said in the notice and a toast. Live
   * answer only: never journaled (storedExtendJob).
   */
  shotUnread?: string;
  /**
   * The parts fell back to LTX-2.5 because the first clip's graph is missing from ComfyUI's
   * history (#389): "The added parts were made with LTX-2.5, …". Said in the notice,
   * a toast and the kept clip's Gallery notes. Live answer only: never journaled (storedExtendJob).
   */
  engineFallback?: string;
  /**
   * Parts kept from a redo made without the Cast's face picture (#443), after they said other words
   * than their line: "Part 2 was made again without the face picture, so it says only its line."
   * Said in the notice, a toast and the kept clip's Gallery notes. Live answer only: never
   * journaled (storedExtendJob).
   */
  faceDropped?: string;
  /**
   * Why a part's start frame went on without its detail restored (#373): SeedVR2 not installed,
   * ComfyUI couldn't be checked for it, or the restore failed. Once per job, the first reason. Live
   * answer only: never journaled (storedExtendJob), so no stored job changes shape.
   */
  restoreSkipped?: ExtendRestoreSkip;
  /** How many part joins skipped the restore, of restoreJoins that went through it (#373). Live only. */
  restoreSkippedParts?: number;
  restoreJoins?: number;
  error?: string;
};

export type ClipExtendRequest = {
  clipUrl: string;
  clipPromptId?: string;
  scene: string;
  setting?: string;
  heat?: SpokenLineHeat;
  targetSec?: number;
  /** This many seconds longer instead of up to `targetSec`. */
  extendBySec?: number;
  /** Where the player wants it to go; steers the written beats. */
  direction?: string;
  /** The player's own beats, one per part, used as written. */
  beats?: string[];
  /** Each part's length in seconds (same order; 0 = the engine's own): shorter is trimmed. */
  partSeconds?: number[];
  /** The Cast's pictures and appearance for H3's reference model (M11; extend-server.ts). */
  references?: Array<{ url: string; shows: string }>;
  look?: string;
  /**
   * The Cast's kept voice clip (ComfyUI input, cast/voice-anchor-server.ts): H3's talking parts
   * speak in it, so the voice is the same from clip to clip (else the first clip's voice).
   */
  voiceClip?: string;
  /** Or, with no clip (a recorded voice), the Cast's voice sample (ComfyUI input audio). */
  voiceSample?: string;
  /** A spoken line per beat (same order, '' = none) — LTX clips only. */
  lines?: string[];
  /** How each line is said (same order; '' / 'natural' = plainly). */
  tones?: string[];
  /** Who says the lines. */
  lead?: 'woman' | 'man';
  /** Two people (M11 T21): who says each line (same order as lines; '' = the lead). */
  speakers?: Array<'lead' | 'partner' | ''>;
  /** The other person: 'woman' or 'man' (default: not the lead). */
  partner?: 'woman' | 'man';
  /** The partner's kept voice clip (a Cast member's; ComfyUI input) and what it says. */
  partnerVoiceClip?: string;
  partnerVoiceClipWords?: string;
};

/** The parts a clip needs and the beats written for them (Make longer's plan). */
export type ClipExtendPlan = {
  total: number;
  beats: string[];
  partSec: number;
  engine: 'ltx' | 'wan' | 'h3';
  /** How many people the clip's last frame shows (the vision model; absent when it can't say). */
  people?: number;
};

/** The parts this clip needs and the beats written for them, nothing rendered (client). */
export async function requestClipExtendPlan(
  input: ClipExtendRequest,
  llmBody?: Record<string, unknown>
): Promise<ClipExtendPlan> {
  const response = await fetch('/api/clip/extend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ ...input, ...llmBody, plan: true }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    plan?: ClipExtendPlan;
    error?: string;
  };
  if (!response.ok || !body.plan) throw new Error(body.error ?? 'Could not plan the extension.');
  return body.plan;
}

/**
 * Beats for a longer clip's parts before its first clip exists (M11 T2, the Animate sheet): from
 * the scene and the direction, `count` of them (client).
 */
export async function requestClipBeats(
  input: {
    scene: string;
    setting?: string;
    heat?: SpokenLineHeat;
    direction?: string;
    /** The whole clip, start to end: split in order over the beats (see buildExtendBeatsMessages). */
    whole?: string;
    count: number;
  },
  llmBody?: Record<string, unknown>
): Promise<string[]> {
  const response = await fetch('/api/clip/extend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ ...input, ...llmBody, writeBeats: input.count }),
  });
  const body = (await response.json().catch(() => ({}))) as { beats?: string[]; error?: string };
  if (!response.ok || !Array.isArray(body.beats)) {
    throw new Error(body.error ?? 'Could not write the beats.');
  }
  return body.beats;
}

/** Start "Make it 30 s" (client): the job, at once. */
export async function startClipExtend(
  input: ClipExtendRequest,
  llmBody?: Record<string, unknown>
): Promise<ClipExtendJob> {
  const start = await fetch('/api/clip/extend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ ...input, ...llmBody }),
  });
  const started = (await start.json().catch(() => ({}))) as { job?: ClipExtendJob; error?: string };
  if (!start.ok || !started.job) throw new Error(started.error ?? 'Could not extend the clip.');
  return started.job;
}

/** The server no longer knows the job (it restarted): the slot should stop waiting for it. */
export class ClipExtendJobLost extends Error {}

/** Wait for a job (client) — also one started before a reload. Resolves with the finished job. */
export async function waitForClipExtend(
  jobId: string,
  options?: { onProgress?: (job: ClipExtendJob) => void; pollMs?: number }
): Promise<ClipExtendJob> {
  for (;;) {
    const poll = await fetch(`/api/clip/extend?jobId=${encodeURIComponent(jobId)}`, {
      credentials: 'same-origin',
    });
    if (poll.status === 404) {
      throw new ClipExtendJobLost(
        'The server restarted while this clip was being made longer — try again.'
      );
    }
    const body = (await poll.json().catch(() => ({}))) as { job?: ClipExtendJob; error?: string };
    if (!poll.ok || !body.job) throw new Error(body.error ?? 'Lost track of the extension.');
    options?.onProgress?.(body.job);
    if (body.job.status === 'completed' && body.job.url) {
      markServerNoticeSaid(`extend:${jobId}`);
      void import('../app/desktop-notify').then(({ notifyDesktop }) =>
        notifyDesktop({ title: 'Your longer clip is ready', body: 'Make it 30 s finished.' })
      );
      return body.job;
    }
    if (body.job.status === 'error') {
      markServerNoticeSaid(`extend:${jobId}`);
      void import('../app/desktop-notify').then(({ notifyDesktop }) =>
        notifyDesktop({ title: 'Make it 30 s failed', body: body.job?.error })
      );
      throw new Error(body.job.error ?? 'The extension failed.');
    }
    await new Promise(resolve => setTimeout(resolve, options?.pollMs ?? 4000));
  }
}

/** Progress text for a running job. */
export function clipExtendProgressNote(job: Pick<ClipExtendJob, 'done' | 'total'>): string {
  return job.total
    ? `Rendering part ${Math.min(job.done + 1, job.total)} of ${job.total}…`
    : 'Writing what happens next…';
}

export type ChannelStats = { mean: number[]; std: number[] };
export type ColorMatch = { gain: number[]; offset: number[] };

/**
 * Per-channel gain / offset that bring `current`'s RGB mean and spread back to `reference`'s.
 * Live (2026-10-10, a 7-hop WAN chain): each segment starts from the last one's final frame, so a
 * slight warm cast compounded until the room was pink by 21 s; matching every start frame and
 * segment to the clip's first frame stops it adding up. Gains are clamped so a real change in the
 * shot (a lamp turned on) is only softened, never inverted.
 */
export function colorMatchGains(reference: ChannelStats, current: ChannelStats): ColorMatch {
  const gain: number[] = [];
  const offset: number[] = [];
  for (let c = 0; c < 3; c += 1) {
    const g = Math.min(
      1.25,
      Math.max(0.8, (reference.std[c] ?? 1) / Math.max(1, current.std[c] ?? 1))
    );
    gain.push(Number(g.toFixed(4)));
    offset.push(Number(((reference.mean[c] ?? 0) - g * (current.mean[c] ?? 0)).toFixed(2)));
  }
  return { gain, offset };
}

/** The match as an ffmpeg lutrgb filter (8-bit). */
export function colorMatchFilter(match: ColorMatch): string {
  const channel = (name: string, c: number) =>
    `${name}='clip(val*${match.gain[c]}+${match.offset[c]},0,255)'`;
  return `lutrgb=${channel('r', 0)}:${channel('g', 1)}:${channel('b', 2)}`;
}

/**
 * Detail in a greyscale frame: the variance of its Laplacian (edges and texture; a softer frame
 * scores lower).
 */
export function laplacianVariance(grey: ArrayLike<number>, width: number, height: number): number {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const v = grey[i - width]! + grey[i + width]! + grey[i - 1]! + grey[i + 1]! - 4 * grey[i]!;
      sum += v;
      sumSq += v * v;
      n += 1;
    }
  }
  return n ? sumSq / n - (sum / n) ** 2 : 0;
}

/**
 * Unsharp-mask strengths tried on a WAN hop's start frame, gentlest first. Live (2026-10-13, a
 * 3-part WAN chain at dusk): WAN renders each part softer than the frame it starts from, and the
 * softening compounded — detail 172 → 30 by 14 s. Sharpening each start frame back toward the
 * clip's first frame (never past it) held 84 at 14 s with no halos at 1:1; an UltraSharp 4×
 * round trip held less (60) and waxed the skin.
 */
export const WAN_START_SHARPEN_STEPS = [0.5, 1, 1.5, 2, 3] as const;

/** Index of the strongest step whose result stays at or under the clip's own detail; -1 = none. */
export function pickStartSharpenIndex(target: number, detailAfter: ReadonlyArray<number>): number {
  let chosen = -1;
  for (let i = 0; i < detailAfter.length && i < WAN_START_SHARPEN_STEPS.length; i += 1) {
    if (detailAfter[i]! > target) break;
    chosen = i;
  }
  return chosen;
}

/**
 * The pitch (Hz) of each voiced stretch of `samples`: 64 ms frames, half overlapping, louder than
 * `floorDb` under the loudest, their autocorrelation peak between 60 and 400 Hz when it is clear.
 * A voice's own pitch and which of two voices speaks (M11 T21).
 */
export function voicedPitches(samples: Int16Array, sampleRate: number, floorDb = 30): number[] {
  const size = Math.round(sampleRate * 0.064);
  const step = Math.round(size / 2);
  const minLag = Math.floor(sampleRate / 400);
  const maxLag = Math.ceil(sampleRate / 60);
  const frames: Array<{ from: number; db: number }> = [];
  for (let from = 0; from + size + maxLag <= samples.length; from += step) {
    let sum = 0;
    for (let i = from; i < from + size; i += 1) sum += (samples[i]! / 32768) ** 2;
    frames.push({ from, db: 10 * Math.log10(sum / size + 1e-12) });
  }
  if (!frames.length) return [];
  const loudest = Math.max(...frames.map(frame => frame.db));
  const pitches: number[] = [];
  for (const { from, db } of frames) {
    if (db < loudest - floorDb) continue;
    let mean = 0;
    for (let i = from; i < from + size; i += 1) mean += samples[i]!;
    mean /= size;
    const at = (i: number) => samples[i]! - mean;
    let zero = 0;
    for (let i = from; i < from + size; i += 1) zero += at(i) * at(i);
    if (zero <= 0) continue;
    const sums: number[] = [];
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let sum = 0;
      for (let i = from; i < from + size; i += 1) sum += at(i) * at(i + lag);
      sums.push(sum);
      best = Math.max(best, sum);
    }
    if (!(best > 0.3 * zero)) continue;
    // The shortest period that is nearly as strong: two or three periods match as well, and the
    // strongest of them read a voice an octave or more low.
    const index = sums.findIndex(
      (sum, k) =>
        sum >= 0.9 * best && sum >= (sums[k - 1] ?? -Infinity) && sum >= (sums[k + 1] ?? -Infinity)
    );
    if (index >= 0) pitches.push(sampleRate / (minLag + index));
  }
  return pitches;
}

/** The middle value (0 for none). */
export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Two voices this far apart in pitch (a ratio) can be told apart by it. */
export const VOICE_PITCH_APART = 1.25;
/**
 * A part with this share of its voiced frames in the other speaker's band said its line in their
 * voice; the band is within OTHER_VOICE_BAND of their pitch. Set on six live parts (the rooftop
 * conversation): the wrong one 0.27, the five right ones 0.02–0.09.
 */
export const WRONG_VOICE_SHARE = 0.18;
export const OTHER_VOICE_BAND = 1.15;

/**
 * Whether a two-person talking part spoke in the other person's voice (M11 T21): enough of its
 * voiced frames (`pitches`) nearer the other speaker's pitch than its speaker's. False when the two
 * voices are too close in pitch to tell, or too little was voiced. Live (the rooftop conversation,
 * his part): the render that opened with her voice clip's words in her voice, then his line —
 * against his re-render, his line alone.
 */
export function spokeInOtherVoice(
  pitches: readonly number[],
  speakerHz: number,
  otherHz: number
): boolean {
  if (!(speakerHz > 0 && otherHz > 0) || pitches.length < 6) return false;
  if (Math.max(speakerHz, otherHz) / Math.min(speakerHz, otherHz) < VOICE_PITCH_APART) return false;
  // Within the other voice's own band and nearer it — not merely past the midpoint: a voice
  // renders lower than its clip (hers ~200 Hz against her clip's 246), and half her frames
  // fell nearer his 143.
  const theirs = (hz: number) =>
    Math.abs(Math.log(hz / otherHz)) < Math.log(OTHER_VOICE_BAND) &&
    Math.abs(Math.log(hz / otherHz)) < Math.abs(Math.log(hz / speakerHz));
  return pitches.filter(theirs).length / pitches.length > WRONG_VOICE_SHARE;
}

/** A longer clip's part after pairing (pairDuoLines). */
export type PairedPart = {
  beat: string;
  line: string;
  /** The other person's answer, said in the same part. */
  reply?: string;
  speaker: 'lead' | 'partner';
  tone: string;
  partSeconds: number;
};

/**
 * Two people talking (M11 T21): a line followed at once by the other person's becomes one part —
 * the line and its reply, as the first clip of a conversation says them — so a back-and-forth
 * has half the joins (each join is where the look drifts). Other parts stay as they are.
 */
export function pairDuoLines(input: {
  beats: readonly string[];
  lines?: readonly (string | undefined)[];
  speakers?: readonly (string | undefined)[];
  tones?: readonly (string | undefined)[];
  partSeconds?: readonly (number | undefined)[];
}): PairedPart[] {
  const out: PairedPart[] = [];
  const who = (k: number) => (input.speakers?.[k] === 'partner' ? 'partner' : 'lead');
  for (let k = 0; k < input.beats.length; k += 1) {
    const line = input.lines?.[k]?.trim() ?? '';
    const next = input.lines?.[k + 1]?.trim() ?? '';
    const part: PairedPart = {
      beat: input.beats[k] ?? '',
      line,
      speaker: who(k),
      tone: input.tones?.[k] ?? '',
      partSeconds: input.partSeconds?.[k] ?? 0,
    };
    if (line && next && k + 1 < input.beats.length && who(k + 1) !== who(k)) {
      const beats = [input.beats[k], input.beats[k + 1]].map(beat => beat?.trim()).filter(Boolean);
      out.push({ ...part, beat: beats.join(' Then '), reply: next, partSeconds: 0 });
      k += 1;
    } else {
      out.push(part);
    }
  }
  return out;
}
