'use client';

import { cutLineReportText, type CutLineReport } from './cut-line-report';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';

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

/** Whether a line isn't read because someone stopped it in ComfyUI (ComfyJobInterruptedError). */
export function isNarrationStopped(error: unknown): boolean {
  return error instanceof Error && error.message.endsWith('was stopped in ComfyUI.');
}

const joinMoments = (all: string[]) =>
  all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all.join('');

/** A queued film's name in the render queue, and in the notice once it is made (#858). */
export function queueLabelWithUnread(label: string, unread: string[]): string {
  if (!unread.length) return label;
  const named = `${label} (no narration for ${joinMoments(unread)})`;
  // The queue keeps 80 characters (cut-render-queue-server.ts).
  if (named.length <= 80) return named;
  const compact = ` (no narration for ${unread.length === 1 ? 'a moment' : `${unread.length} moments`})`;
  return `${label.slice(0, Math.max(0, 80 - compact.length))}${compact}`;
}

/**
 * Says which moments have no narration because their line couldn't be read, once a film is made
 * (`inFilm`) or after Record narration. Empties `unread` so it is said once (#858).
 */
export function sayUnreadNarration(unread: string[], inFilm: boolean): void {
  const missed = unread.splice(0);
  if (!missed.length) return;
  const [their, it] = missed.length === 1 ? ['its line', 'it'] : ['their lines', 'them'];
  pushSystemTrayMessage({
    text: [
      inFilm
        ? `The film has no narration for ${joinMoments(missed)}: ${their} couldn't be read.`
        : `The narration for ${joinMoments(missed)} couldn't be read.`,
      `${inFilm ? `Cut the film again to read ${it}` : `Record ${it} again`}; lines already read are kept.`,
    ].join(' '),
    tone: 'warning',
    always: true,
    ttlMs: 0,
  });
}

/** Says which lines on stills have no voice, or someone else's, once the film is made (#627). */
export function sayCutLineReport(report: CutLineReport | undefined): void {
  const text = report && cutLineReportText(report);
  if (!text) return;
  const wrong = report.silent.length > 0 || report.otherVoice.length > 0;
  pushSystemTrayMessage({
    text,
    // Two people of one name is only good to know: it goes by itself.
    ...(wrong ? { tone: 'warning' as const, ttlMs: 0 } : { tone: 'info' as const }),
    always: true,
  });
}

/** Render one narration line (POST /api/film/narration); its ComfyUI audio view URL. */
export async function renderNarrationLine(input: NarrationLineInput): Promise<string> {
  return (await renderSpokenLine(input)).url;
}
