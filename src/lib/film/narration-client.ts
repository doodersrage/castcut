'use client';

import { assertRenderCanBeKept } from '../storage/unread-work';

type NarrationLineInput = {
  line: string;
  speaker: 'woman' | 'man';
  voiceSample?: string;
  /**
   * The sample is a base voice Cut gave them (cast/voice.ts castVoiceIsBase): read in it by the
   * voice engine; without the engine, on the seed alone (LTX through a sample is twice as slow).
   */
  voiceBase?: boolean;
  /** How the line is said (line-delivery.ts): the voice engine reads it with the kept voice. */
  delivery?: string;
  /** The speaker's own seed (still-lines.ts speakerSeed), so their lines keep one voice. */
  seed?: number;
  /** A line said in a scene: acted, with the scene's sound (narration-server.ts). */
  inScene?: boolean;
  /** Only the voice engine reads it — no slower LTX read when it isn't running. */
  engineOnly?: boolean;
  /** Read as acting, without the scene's sound (a talking clip's voice anchor). */
  acted?: boolean;
};

/** Read one line (POST /api/film/narration): its ComfyUI audio view URL, and its length when known. */
export async function renderSpokenLine(
  input: NarrationLineInput
): Promise<{ url: string; seconds?: number; cutShort?: boolean }> {
  assertRenderCanBeKept();
  const response = await fetch('/api/film/narration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(input),
  });
  const json = (await response.json().catch(() => ({}))) as {
    url?: string;
    seconds?: number;
    cutShort?: boolean;
    error?: string;
  };
  if (!response.ok || !json.url) throw new Error(json.error ?? 'Narration failed.');
  return {
    url: json.url,
    ...(typeof json.seconds === 'number' && json.seconds > 0 ? { seconds: json.seconds } : {}),
    ...(json.cutShort === true ? { cutShort: true } : {}),
  };
}

/** Render one narration line (POST /api/film/narration); its ComfyUI audio view URL. */
export async function renderNarrationLine(input: NarrationLineInput): Promise<string> {
  return (await renderSpokenLine(input)).url;
}
