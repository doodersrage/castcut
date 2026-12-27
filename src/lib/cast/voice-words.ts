/**
 * A Cast voice clip's words (CastVoice.clipWords): MiniMax-H3 is told never to say them, or the
 * clip's own words leak into a talking clip (the audition's "This is what I sound like", issue
 * #114). Words that are unknown — never read, or ComfyUI Whisper's broken answer (#376: one word over
 * and over, "people people people") — make no talking clip, on the page and on a run alike
 * (settings-parity audit B11, the words-unknown rule). The clip itself is always kept.
 */
import type { CastVoice } from '../character/os';
import { UI_LABELS } from '../app/ui-labels';

/** Why a voice clip can't be used: the clip couldn't be cut from the clip the voice came from. */
export const VOICE_CLIP_NOT_CUT = 'the voice clip couldn’t be cut';
/** Why a voice clip isn't kept: what it was cut from couldn't be recorded (adult/tool-output). */
export const VOICE_CLIP_NOT_RECORDED = 'the voice clip couldn’t be recorded as made from its clip';
/** Why a voice clip can't be used: what it says couldn't be read. */
export const VOICE_WORDS_UNREADABLE = 'the clip’s words couldn’t be read';

/** Whisper's #376 answer: one word, three times or more, and nothing else. */
const REPEATED_WORD = /^[^\p{L}\p{N}]*([\p{L}\p{N}’']+)(?:[^\p{L}\p{N}]+\1){2,}[^\p{L}\p{N}]*$/iu;

/** True when Whisper's answer is the #376 signature (never kept as a clip's words). */
export function isRepeatedWordAnswer(words: string | null | undefined): boolean {
  return typeof words === 'string' && REPEATED_WORD.test(words.trim());
}

/**
 * Words unknown: never read (undefined or null), or the #376 signature. Blank words are known:
 * the clip was heard and says nothing, so it never blocks a talking clip.
 */
export function voiceWordsUnknown(words: string | null | undefined): boolean {
  return words === undefined || words === null || isRepeatedWordAnswer(words);
}

/**
 * Why this voice's clip can't speak an H3 line, or null when it can. A voice from the player's own
 * recording (no clip, nothing to cut it from) speaks in its sample as before: null.
 */
export function voiceClipProblem(voice: CastVoice | null | undefined): string | null {
  if (!voice) return null;
  const clip = voice.clip?.trim();
  if (!clip && !voice.fromClipUrl?.trim()) return null;
  if (!clip) return VOICE_CLIP_NOT_CUT;
  return voiceWordsUnknown(voice.clipWords) ? VOICE_WORDS_UNREADABLE : null;
}

/** "Cast → Voice", from the labels the menus render. */
export function castVoicePath(): string {
  return [UI_LABELS.castPage, UI_LABELS.castVoiceSection].join(' → ');
}

/** On the page, where a clip that wasn't queued says why. */
export function voiceClipNotMadeText(who: string, reason: string): string {
  return `${who.trim() || 'The speaker'}’s talking clip wasn’t made: the voice clip couldn’t be prepared (${reason}). Open ${castVoicePath()}, then make the clip again.`;
}

/** A run's What it did, once per Cast whose clip the run cut for itself. */
export function voiceClipPreparedLine(who: string): string {
  return `Prepared ${who.trim() || 'the speaker'}’s voice clip for this run. Open ${castVoicePath()} once to keep it.`;
}

/** A run's What it did, per Cast: how many talking clips weren't made, and why. */
export function voiceClipsNotMadeLine(who: string, count: number, reason: string): string {
  return `${who.trim() || 'The speaker'}’s talking clips weren’t made (${count}): the voice clip couldn’t be prepared (${reason}). Open ${castVoicePath()}, then make the clips again.`;
}

/** Is this What it did line {@link voiceClipsNotMadeLine}'s for `who`? */
export function isVoiceClipsNotMadeLine(line: string, who: string): boolean {
  return line.startsWith(`${who.trim() || 'The speaker'}’s talking clips weren’t made (`);
}

/** Thrown by the animate step when a talking clip's voice clip isn't ready (no clip is queued). */
export class VoiceClipNotReadyError extends Error {
  readonly castId: string;
  readonly who: string;
  readonly reason: string;
  constructor(input: { castId: string; who: string; reason: string }) {
    super(voiceClipNotMadeText(input.who, input.reason));
    this.name = 'VoiceClipNotReadyError';
    this.castId = input.castId;
    this.who = input.who;
    this.reason = input.reason;
  }
}
