/**
 * Hearing a talking clip as it lands (2026-12-01): Scene runs hear theirs (clip/hear-server.ts);
 * one animated by itself in Short or Story wasn't, and MiniMax-H3 said a one-word line twice, or
 * made words up after it. Says so on the Gallery entry, and never makes the clip again.
 */

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

export type Pronunciation = { word: string; sayAs: string };

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The line this clip should say, from its own prompt; null when it can't be checked: not a clip
 * animated from a still with speech on, no line or more than one (a conversation), or a line in
 * another language (Whisper is asked for English). A word spelled the way it sounds goes back to
 * its real spelling, as Whisper writes it.
 */
export function clipLineToHear(
  entry: Pick<ComfyGalleryEntry, 'prompt' | 'derivedKind' | 'queueParams'>,
  pronunciations: ReadonlyArray<Pronunciation> = []
): string | null {
  if (entry.derivedKind !== 'i2v' || entry.queueParams?.videoSpeech !== 'on') return null;
  const prompt = entry.prompt ?? '';
  if (/\bAll speech is in [A-Z]/.test(prompt)) return null;
  const lines = [...prompt.matchAll(/"([^"]+)"/g)].map(match => match[1]!.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  let line = lines[0]!;
  // A line typed in another script ("どこ？"): Whisper's English can't be held to it. One typed in
  // Spanish can't be told from English here, and may be warned about wrongly.
  if (/[^\p{Script=Latin}\p{N}\p{P}\p{Zs}]/u.test(line)) return null;
  for (const { word, sayAs } of pronunciations) {
    if (!word.trim() || !sayAs.trim()) continue;
    line = line.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(sayAs)}(?![\\p{L}\\p{N}])`, 'giu'),
      () => word
    );
  }
  return line;
}

/**
 * What a hearing found, for the clip's checks: '' when it says its line (clearing an earlier
 * miss), undefined when it couldn't be heard.
 */
export function clipSpeechMiss(
  hearing: {
    heard?: boolean;
    wrong?: boolean;
    transcript?: string;
    lineEndSec?: number;
  } | null
): string | undefined {
  if (!hearing?.heard) return undefined;
  if (!hearing.wrong) return '';
  // By its sound: Whisper loops on a short line ("What, what, what…"), so not its words. More
  // speech after the line is the line again or made-up words; the sound can't tell which (live
  // 2026-12-01, the user's clips: 7 of 7 bad ones flagged, six with made-up words; 2 of 31 good).
  if (typeof hearing.lineEndSec === 'number')
    return 'may say its line again, or something more after it';
  const said = hearing.transcript?.replace(/\s+/g, ' ').trim() ?? '';
  if (!said) return 'may not say its line';
  return `may say “${said.length > 80 ? `${said.slice(0, 80).trimEnd()}…` : said}” instead of its line alone`;
}
