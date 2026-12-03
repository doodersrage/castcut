/**
 * The table read (Script brief item 4, 2026-12-03): a script played as sound on Script, before
 * anything is planned or rendered — each scene's heading on a plain card, its action shown as
 * text for as long as it takes to read, each line said in its Cast member's kept voice; a part
 * with no kept voice in a stand-in voice, said so on the card and never kept as theirs. Play from
 * any scene; the time is the script's own (each item's length, a line's real one once read).
 * Pure: the page reads the lines (the voice engine) and plays them.
 */
import type { ParsedScript } from '@/lib/script/parse';
import { speakerSeed } from '@/lib/film/still-lines';
import { speakerKey, type ScriptCastMap } from './script-cast';

export type TableReadVoice = {
  /** The name the card shows: the Cast member's, else the cue's. */
  name: string;
  sex: 'woman' | 'man';
  seed: number;
  /** Their kept voice (Cast → Voice): the engine reads in it. Unset: a stand-in. */
  sample?: string;
  /** A base voice Cut gave them (cast/voice.ts castVoiceIsBase). */
  base?: boolean;
  /** No kept voice: read in a stand-in, said on the card. */
  standIn: boolean;
};

export type TableReadItem = {
  sceneIndex: number;
  heading: string;
  kind: 'heading' | 'action' | 'line';
  text: string;
  /** A line's speaker (speakerKey). */
  speaker?: string;
  /** About how long it takes (a line's estimate until it is read). */
  seconds: number;
};

/** A scene's heading on its own before the scene plays (seconds). */
export const TABLE_READ_HEADING_SECONDS = 1.5;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** About how long a line takes said (2.5 words a second and a breath), at least a second. */
export function lineReadSeconds(text: string): number {
  return Math.max(1, Math.round((words(text) / 2.5 + 0.3) * 10) / 10);
}

/** How long an action paragraph stays up to be read (4 words a second), 1.5–8 seconds. */
export function actionReadSeconds(text: string): number {
  return Math.min(8, Math.max(1.5, Math.round((words(text) / 4) * 10) / 10));
}

/** The script in the order it plays: each scene's heading, its action and its lines. */
export function tableReadItems(parsed: Pick<ParsedScript, 'scenes'>): TableReadItem[] {
  return parsed.scenes.flatMap((scene, sceneIndex): TableReadItem[] => {
    const heading = scene.heading || scene.place || `Scene ${sceneIndex + 1}`;
    const items: TableReadItem[] = [
      { sceneIndex, heading, kind: 'heading', text: heading, seconds: TABLE_READ_HEADING_SECONDS },
    ];
    for (const element of scene.elements) {
      const text = element.text.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (element.kind === 'action') {
        items.push({ sceneIndex, heading, kind: 'action', text, seconds: actionReadSeconds(text) });
      } else if (element.kind === 'dialogue' && element.speaker) {
        items.push({
          sceneIndex,
          heading,
          kind: 'line',
          text,
          speaker: speakerKey(element.speaker),
          seconds: lineReadSeconds(text),
        });
      }
    }
    return items;
  });
}

/** Where a scene starts in the play list (its heading); -1 when the script has no such scene. */
export function tableReadSceneStart(items: readonly TableReadItem[], sceneIndex: number): number {
  return items.findIndex(item => item.sceneIndex === sceneIndex);
}

/** Seconds before an item (the items before it, at their real lengths where known). */
export function tableReadElapsed(
  items: readonly TableReadItem[],
  index: number,
  real: ReadonlyMap<number, number> = new Map()
): number {
  let total = 0;
  for (let at = 0; at < Math.min(index, items.length); at += 1) {
    total += real.get(at) ?? items[at]!.seconds;
  }
  return Math.round(total * 10) / 10;
}

/** "MR. HANCOCK" → "Mr. Hancock": a cue as the card shows it. */
function cueAsName(cue: string): string {
  return cue
    .toLowerCase()
    .replace(
      /(^|[\s'’-])(\p{L})/gu,
      (_, before: string, letter: string) => before + letter.toUpperCase()
    );
}

type CastMember = {
  id: string;
  name: string;
  sex?: 'woman' | 'man' | string;
  /** Their kept voice, when they have one. */
  voice?: { sample?: string; base?: boolean } | null;
};

/**
 * Each speaking part's voice for the read: Who's who's Cast member (the lead included) in their
 * kept voice; a part with none — not cast, or cast with no kept voice — in a stand-in: its own
 * seed (so it keeps one voice through the read), the other sex from the lead's unless the Cast
 * says, marked as a stand-in. Nothing here is kept on the Cast.
 */
export function tableReadVoices(input: {
  speakers: readonly string[];
  castMap: ScriptCastMap | undefined;
  cast: readonly CastMember[];
  /** The lead's sex: an uncast part reads in the other one (two people, two voices). */
  leadSex?: 'woman' | 'man';
}): Map<string, TableReadVoice> {
  const voices = new Map<string, TableReadVoice>();
  const other: 'woman' | 'man' = input.leadSex === 'woman' ? 'man' : 'woman';
  for (const raw of input.speakers) {
    const key = speakerKey(raw);
    if (!key || voices.has(key)) continue;
    const castId = input.castMap?.[key];
    const member = castId ? input.cast.find(entry => entry.id === castId) : undefined;
    const sex: 'woman' | 'man' =
      member?.sex === 'man' || member?.sex === 'woman' ? member.sex : other;
    const sample = member?.voice?.sample?.trim();
    voices.set(key, {
      name: member?.name ?? cueAsName(key),
      sex,
      // A stand-in's seed is its own (not the Cast member's): it never sounds like their real voice.
      seed: speakerSeed(sample ? (member?.id ?? key) : `stand-in:${key}`),
      ...(sample ? { sample, ...(member?.voice?.base ? { base: true } : {}) } : {}),
      standIn: !sample,
    });
  }
  return voices;
}
