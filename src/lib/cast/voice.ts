/**
 * A Cast member's voice for talking clips. LTX-2.5 invents a voice per clip (live 2026-10-09:
 * speaker similarity ~0.78 between clips, a different-sounding woman each time); a ~5 s sample of
 * one clip, fed back through LTXVReferenceAudio + the ID-LoRA, pulls later clips toward it.
 */

import { assertRenderCanBeKept } from '../storage/unread-work';
import {
  getCharacter,
  upsertCharacter,
  type CastVoice,
  type CharacterRecord,
} from '../character/os';

/** Who a Cast id is: the page's store by default; a server run passes its own copy of the Cast. */
export type CastLookup = (id: string) => CharacterRecord | undefined;
import { normalizeCastAccent } from './speech';
import { voiceWordsUnknown } from './voice-words';

/** ID-LoRA was trained on ~5 s references; longer or shorter ones transfer worse. */
export const CAST_VOICE_SAMPLE_SEC = 5;

export function castVoiceOf(
  castId: string | null | undefined,
  lookup: CastLookup = getCharacter
): CastVoice | null {
  const id = castId?.trim();
  const voice = id ? lookup(id)?.voice : undefined;
  return voice?.sample?.trim() ? voice : null;
}

/** Cut's base voices were cut from a read line (narration-server.ts's prefix), never a clip. */
const BASE_VOICE_SOURCE = /Castcut-narration/;

/**
 * Whether a kept voice is a base voice Cut gave them (`base`, or before the flag: cut from a read
 * line — auditions are talking clips) rather than one auditioned or recorded. Without the voice
 * engine its lines read on the seed alone: through the sample, LTX-2.5 took twice as long a line
 * (90 s against 45, live 2026-11-07) for lines as alike (WavLM 0.89–0.92 either way).
 */
export function castVoiceIsBase(voice: CastVoice | null | undefined): boolean {
  if (!voice) return false;
  return voice.base === true || BASE_VOICE_SOURCE.test(voice.fromClipUrl ?? '');
}

/**
 * Queue params for a talking clip with the Cast's kept voice: its sample (LTX-2.5 speaks in it as
 * reference tokens, M11 T17 — or through the ID-LoRA when Steer is on, which can warp a face) and
 * its voice clip (MiniMax-H3 speaks in it, M11 T16).
 */
export function castVoiceSampleFor(
  castId: string | null | undefined,
  lookup: CastLookup = getCharacter
): {
  videoVoiceSample?: string;
  videoVoiceClip?: string;
  videoVoiceClipWords?: string;
  videoVoiceSteer?: 'on';
} {
  const voice = castVoiceOf(castId, lookup);
  if (!voice) return {};
  const clip = voice.clip?.trim();
  return {
    videoVoiceSample: voice.sample,
    ...(voice.steer ? { videoVoiceSteer: 'on' as const } : {}),
    ...(clip ? { videoVoiceClip: clip } : {}),
    ...(clip && voice.clipWords?.trim() ? { videoVoiceClipWords: voice.clipWords.trim() } : {}),
  };
}

/**
 * A longer two-person clip's partner (M11 T21, /api/clip/extend): a woman or a man, and their kept
 * voice clip, so the lines given to them are said in it. Nothing for an invented partner (no Cast
 * record) — the server then takes them as not the lead, with a voice from their first line.
 */
export function castPartnerExtendFields(partnerId: string | null | undefined): {
  partner?: 'woman' | 'man';
  partnerVoiceClip?: string;
  partnerVoiceClipWords?: string;
} {
  const partner = partnerId?.trim() ? getCharacter(partnerId.trim()) : undefined;
  if (!partner) return {};
  const voice = partner.voice;
  const clip = voice?.clip?.trim();
  const sex = partner.traits?.sex;
  return {
    ...(sex === 'man' || sex === 'woman' ? { partner: sex } : {}),
    ...(clip ? { partnerVoiceClip: clip } : {}),
    ...(clip && voice?.clipWords?.trim() ? { partnerVoiceClipWords: voice.clipWords.trim() } : {}),
  };
}

/**
 * A two-person conversation's voices on MiniMax-H3 (M11 T21): the line in the lead's kept voice
 * clip, the reply in the partner's (a Cast member's) — each told never to say its clip's own
 * words. Only voice clips: a recorded voice (a sample alone) can't be told apart from the other
 * person's, so that speaker gets a voice from H3. `speakers`: how the prompt names them.
 */
export function castConversationVoiceFields(
  leadId: string | null | undefined,
  partnerId: string | null | undefined,
  speakers: readonly [string, string],
  lookup: CastLookup = getCharacter
): {
  videoConversation: string;
  videoVoiceClip?: string;
  videoVoiceClipWords?: string;
  videoPartnerVoiceClip?: string;
  videoPartnerVoiceClipWords?: string;
} {
  const lead = castVoiceOf(leadId, lookup);
  const partner =
    partnerId?.trim() && partnerId !== leadId ? castVoiceOf(partnerId, lookup) : undefined;
  const leadClip = lead?.clip?.trim();
  const partnerClip = partner?.clip?.trim();
  return {
    videoConversation: speakers.join('|'),
    ...(leadClip ? { videoVoiceClip: leadClip } : {}),
    ...(leadClip && lead?.clipWords?.trim() ? { videoVoiceClipWords: lead.clipWords.trim() } : {}),
    ...(partnerClip ? { videoPartnerVoiceClip: partnerClip } : {}),
    ...(partnerClip && partner?.clipWords?.trim()
      ? { videoPartnerVoiceClipWords: partner.clipWords.trim() }
      : {}),
  };
}

/**
 * A longer clip's voice fields (/api/clip/extend): talking H3 parts speak in the Cast's kept
 * voice clip, told never to say its own words; a recorded voice (no clip), its sample alone.
 */
export function castVoiceExtendFields(castId: string | null | undefined): {
  voiceClip?: string;
  voiceClipWords?: string;
  voiceSample?: string;
} {
  const voice = castVoiceOf(castId);
  if (!voice) return {};
  const clip = voice.clip?.trim();
  if (!clip) return { voiceSample: voice.sample };
  return {
    voiceClip: clip,
    ...(voice.clipWords?.trim() ? { voiceClipWords: voice.clipWords.trim() } : {}),
  };
}

/**
 * A voice kept before voice clips were cut (or whose clip is gone): cut it now from the clip the
 * voice came from and keep it. A clip kept before its words were: what it says, kept with it (H3
 * is told never to say them). The clip, or null (a recorded voice has no clip to cut).
 */
export async function ensureCastVoiceClip(
  castId: string | null | undefined,
  comfyUrl?: string
): Promise<string | null> {
  const voice = castVoiceOf(castId);
  if (!voice) return null;
  const kept = voice.clip?.trim();
  if (kept) {
    // Words unknown (none, or Whisper's #376 answer): asked again; only real words are kept.
    if (voiceWordsUnknown(voice.clipWords)) {
      const words = await castVoiceRequest<{ clipWords?: string }>({
        clip: kept,
        wordsOnly: true,
        ...(comfyUrl ? { comfyUrl } : {}),
      });
      if (typeof words?.clipWords === 'string' && !voiceWordsUnknown(words.clipWords)) {
        saveCastVoice(castId!.trim(), { ...voice, clipWords: words.clipWords });
      }
    }
    return kept;
  }
  if (!voice.fromClipUrl?.trim()) return null;
  const data = await castVoiceRequest<{ clip?: string; clipWords?: string }>({
    clipUrl: voice.fromClipUrl,
    clipOnly: true,
    ...(comfyUrl ? { comfyUrl } : {}),
  });
  if (!data?.clip) return null;
  saveCastVoice(castId!.trim(), {
    ...voice,
    clip: data.clip,
    ...(typeof data.clipWords === 'string' && !voiceWordsUnknown(data.clipWords)
      ? { clipWords: data.clipWords }
      : {}),
  });
  return data.clip;
}

/** A JSON POST to /api/cast-voice; null when it fails. */
async function castVoiceRequest<T>(body: Record<string, unknown>): Promise<T | null> {
  const response = await fetch('/api/cast-voice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!response?.ok) return null;
  return ((await response.json().catch(() => null)) as T | null) ?? null;
}

export function saveCastVoice(castId: string, voice: CastVoice | null): boolean {
  const character = getCharacter(castId.trim());
  if (!character) return false;
  if (voice) {
    upsertCharacter({ ...character, voice });
  } else {
    // Cleared, not left out: an update without the field keeps the old value (character-os
    // mergeCharacterUpdate spreads the stored record first), so removing the last one did nothing.
    upsertCharacter({ ...character, voice: undefined });
  }
  return true;
}

/**
 * "Use this voice": cut a sample from a talking clip (server, /api/cast-voice) into ComfyUI's
 * input folder and keep it on the Cast. Returns an error message, or null when it worked.
 */
export async function takeCastVoiceFromClip(input: {
  castId: string;
  clipUrl: string;
  comfyUrl?: string;
  /** Cut's base voice for a speaker with none (castVoiceIsBase). */
  base?: boolean;
}): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch('/api/cast-voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clipUrl: input.clipUrl,
        ...(input.comfyUrl ? { comfyUrl: input.comfyUrl } : {}),
      }),
    });
  } catch {
    return 'Could not reach the server.';
  }
  const data = (await response.json().catch(() => ({}))) as {
    sample?: string;
    clip?: string;
    clipWords?: string;
    error?: string;
  };
  if (!response.ok || !data.sample) return data.error || 'Could not take a voice from that clip.';
  const saved = saveCastVoice(input.castId, {
    sample: data.sample,
    ...(data.clip ? { clip: data.clip } : {}),
    ...(data.clip && typeof data.clipWords === 'string' ? { clipWords: data.clipWords } : {}),
    fromClipUrl: input.clipUrl,
    ...(input.base ? { base: true } : {}),
    at: Date.now(),
  });
  return saved ? null : 'That Cast member is gone — pick them again.';
}

/**
 * "Use my own recording": the player's audio (or video) file → the first ~5 s of speech as the
 * Cast's voice sample (server, /api/cast-voice). Returns an error message, or null when it worked.
 */
export async function takeCastVoiceFromFile(input: {
  castId: string;
  file: File;
  comfyUrl?: string;
}): Promise<string | null> {
  const form = new FormData();
  form.append('file', input.file);
  if (input.comfyUrl) form.append('comfyUrl', input.comfyUrl);
  let response: Response;
  try {
    response = await fetch('/api/cast-voice', { method: 'POST', body: form });
  } catch {
    return 'Could not reach the server.';
  }
  const data = (await response.json().catch(() => ({}))) as { sample?: string; error?: string };
  if (!response.ok || !data.sample) return data.error || 'Could not use that recording.';
  const saved = saveCastVoice(input.castId, {
    sample: data.sample,
    fromFile: input.file.name.slice(0, 120),
    at: Date.now(),
  });
  return saved ? null : 'That Cast member is gone — pick them again.';
}

/**
 * Voice auditions: four kinds of voice to hear the Cast in before keeping one. Live (Nora,
 * 2026-10-09): 200 / 260 / 188 Hz for the first three; "husky, relaxed" came out the same voice
 * as "warm, low" (similarity 0.91), so the fourth asks for something further away.
 */
export const CAST_VOICE_AUDITIONS = {
  woman: [
    'a warm, low voice',
    'a bright, clear voice',
    'a soft, breathy voice',
    'a quick, playful voice',
  ],
  man: [
    'a deep, calm voice',
    'a light, friendly voice',
    'a gravelly, rough voice',
    'a smooth, warm voice',
  ],
} as const;

export const CAST_VOICE_AUDITION_COUNT = 4;

/** The audition clip's prompt: they introduce themselves, in that kind of voice. */
export function castVoiceAuditionPrompt(input: {
  name: string;
  lead: 'woman' | 'man';
  index: number;
  /** One of CAST_ACCENTS (cast/speech.ts). */
  accent?: string;
}): string {
  const voices = CAST_VOICE_AUDITIONS[input.lead];
  const accent = normalizeCastAccent(input.accent);
  const spoken = accent
    ? `${voices[input.index % voices.length]!}, with ${/^[AEIOU]/.test(accent) ? 'an' : 'a'} ${accent} accent`
    : voices[input.index % voices.length]!;
  const subject = input.lead === 'man' ? 'The man' : 'The woman';
  const name = input.name.replace(/["“”]/g, '').trim() || (input.lead === 'man' ? 'Sam' : 'Nora');
  return `${subject} looks into the camera, smiles and says clearly in ${spoken}, "Hi, I'm ${name}. This is what I sound like." Quiet room, head and shoulders, natural light.`;
}

/** Ask the server to render one audition (≈45 s on LTX-2.5). Rejects with its message. */
export async function requestCastVoiceAudition(input: {
  plateUrl: string;
  name: string;
  lead: 'woman' | 'man';
  index: number;
  accent?: string;
}): Promise<string> {
  assertRenderCanBeKept();
  const response = await fetch('/api/cast-voice/audition', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(input),
  });
  const data = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !data.url) throw new Error(data.error ?? 'The audition did not render.');
  return data.url;
}

/** Make the kept voice a little deeper or higher (server, ffmpeg) and keep the result. */
export async function shiftCastVoice(
  castId: string,
  direction: 'deeper' | 'higher'
): Promise<string | null> {
  const voice = castVoiceOf(castId);
  if (!voice) return 'Keep a voice first.';
  const response = await fetch('/api/cast-voice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      sample: voice.sample,
      shift: direction,
      ...(voice.clip ? { clip: voice.clip } : {}),
    }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    sample?: string;
    clip?: string;
    error?: string;
  };
  if (!response.ok || !data.sample) return data.error || 'Could not change the voice.';
  // The clip follows the sample's pitch; one that could not be shifted is dropped, not kept off-key.
  // Its words stay with a shifted clip (the same words, pitched) and go with a dropped one.
  const { clip: _old, clipWords, ...rest } = voice;
  saveCastVoice(castId, {
    ...rest,
    sample: data.sample,
    ...(data.clip ? { clip: data.clip, ...(clipWords !== undefined ? { clipWords } : {}) } : {}),
    at: Date.now(),
  });
  return null;
}

/** Switch steering talking clips toward the kept voice on or off. */
export function setCastVoiceSteer(castId: string, steer: boolean): boolean {
  const voice = castVoiceOf(castId);
  if (!voice) return false;
  return saveCastVoice(castId, { ...voice, steer });
}
