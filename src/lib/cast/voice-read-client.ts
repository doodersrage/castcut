'use client';

/**
 * A talking clip's line read first in the speaker's kept voice by the voice engine (Qwen3-TTS),
 * for MiniMax-H3 to say as heard (withH3VoiceAnchor's readLine). The flagship's clips each made
 * their own take on a voice from a generic sample; Cut's read lines are in the engine's voice —
 * the two did not sound like one person (2026-11-16).
 */

import { castVoiceIsBase, castVoiceOf } from './voice';
import { renderSpokenLine } from '../film/narration-client';
import { speakerSeed } from '../film/still-lines';
import {
  comfyInputFileOfViewUrl,
  voiceReadOutcome,
  VOICE_READ_NO_VOICE,
  VOICE_READ_SAMPLE_UNREADABLE,
  type VoiceReadMiss,
} from './voice-read-url';

/** Kept here for the page's callers; the server imports it from voice-read-url.ts. */
export { comfyInputFileOfViewUrl };

/**
 * The line in `castId`'s kept voice, as a ComfyUI input file; why not when they have no kept
 * voice or the voice engine couldn't read it (the clip then anchors on the sample, as before, and
 * says so — issue #281).
 */
export async function readLineForClip(input: {
  castId: string | null | undefined;
  line: string;
  speaker: 'woman' | 'man';
  delivery?: string;
}): Promise<string | VoiceReadMiss> {
  const id = input.castId?.trim();
  const voice = castVoiceOf(id);
  if (!id || !voice?.sample) return { notRead: VOICE_READ_NO_VOICE };
  const read = await renderSpokenLine({
    line: input.line,
    speaker: input.speaker,
    seed: speakerSeed(id),
    voiceSample: voice.sample,
    ...(castVoiceIsBase(voice) ? { voiceBase: true } : {}),
    ...(input.delivery?.trim() ? { delivery: input.delivery.trim() } : {}),
    engineOnly: true,
    // Framed as acting, as Cut's read lines are: read plain it was an audiobook voice, and H3
    // copied its cadence ("robotic at times", the flagship, 2026-11-16).
    acted: true,
  }).then(
    done => done,
    (error: unknown) => ({ error })
  );
  // The route's refusal of a voice this account may not have (VOICE_INPUT_REFUSED, 404): said as
  // the server's run says it.
  if ('error' in read && read.error instanceof Error && read.error.message === 'Not found.') {
    return { notRead: VOICE_READ_SAMPLE_UNREADABLE };
  }
  return voiceReadOutcome(read);
}
