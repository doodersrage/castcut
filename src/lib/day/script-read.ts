/**
 * A read of the whole script (Script brief item 2, 2026-12-03): once the screenplay is written,
 * an editor's notes on the story as a whole — does it turn, do scenes repeat a beat, does each
 * person sound like themselves, does anything contradict the story bible — each naming its scene,
 * advice only. Beside them, its running time against the target, per scene and in all, from the
 * lengths Castcut already plans (each shot's seconds; a scene with no shots planned yet, the shots
 * draftShots would plan). Script notes (script-notes.ts) stay what they are: one scene's words,
 * by rule. Pure.
 */
import type { ScriptScene } from '@/lib/script/parse';
import { EPISODE_SECONDS_PER_SCENE } from './episode-writer';
import { draftShots, shotsForScene, type PlannedShot } from './script-shots';

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type ScriptReadKind = 'turn' | 'repeat' | 'voice' | 'bible' | 'other';

export type ScriptReadNote = {
  /** The script scene it is about (parse.ts id); unset: the script as a whole. */
  sceneId?: string;
  kind: ScriptReadKind;
  text: string;
  /** Said to be fine (dismissed): kept, not shown. */
  dismissed?: true;
};

export const SCRIPT_READ_KINDS: Record<ScriptReadKind, string> = {
  turn: 'The story’s turn',
  repeat: 'A beat again',
  voice: 'A voice',
  bible: 'Against the bible',
  other: 'A note',
};

/** At most this many notes from one read (a script's worth, not a page of nitpicks). */
export const SCRIPT_READ_NOTES_MAX = 8;
/**
 * How much of the script the read sends (characters, about 3,000 tokens): a scene's heading, its
 * first action and its lines, each scene held to its share — the local writer (8k context) reads
 * a 40-scene script in one go, the bible beside it.
 */
export const SCRIPT_READ_DIGEST_MAX = 12000;

export type SceneRunningTime = {
  sceneId: string;
  heading: string;
  seconds: number;
  target: number;
};

/**
 * About how long each scene runs, and the whole: its planned shots' seconds, else the shots
 * draftShots would plan from its text. The target is the writer's: about 45 seconds a scene
 * (EPISODE_SECONDS_PER_SCENE) — the length a Cut of it comes to.
 */
export function scriptRunningTime(
  scenes: readonly ScriptScene[],
  shots: readonly PlannedShot[] | undefined
): { scenes: SceneRunningTime[]; seconds: number; target: number } {
  const rows = scenes.map(scene => {
    const planned = shotsForScene(shots, scene.id);
    const list = planned.length ? planned : draftShots(scene);
    return {
      sceneId: scene.id,
      heading: scene.heading || scene.place || 'A scene',
      seconds: list.reduce((sum, shot) => sum + (shot.seconds || 0), 0),
      target: EPISODE_SECONDS_PER_SCENE,
    };
  });
  return {
    scenes: rows,
    seconds: rows.reduce((sum, row) => sum + row.seconds, 0),
    target: rows.length * EPISODE_SECONDS_PER_SCENE,
  };
}

/** "1:05" for seconds. */
export function clockOf(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * The script as the read sends it: each scene numbered, its heading, its first action and its
 * lines (speaker: words), each scene held to an equal share of `max` — enough to hear the voices
 * and follow the story, short enough for a local model's context.
 */
export function scriptReadDigest(
  scenes: readonly ScriptScene[],
  max = SCRIPT_READ_DIGEST_MAX
): string {
  if (!scenes.length) return '';
  const share = Math.max(160, Math.floor(max / scenes.length) - 8);
  return scenes
    .map((scene, index) => {
      const action = scene.elements.find(element => element.kind === 'action')?.text ?? '';
      const lines = scene.elements
        .filter(element => element.kind === 'dialogue' && element.speaker)
        .map(element => `${element.speaker}: ${element.text.replace(/\s+/g, ' ').trim()}`);
      const body = [scene.heading || scene.place, action.replace(/\s+/g, ' ').trim(), ...lines]
        .filter(Boolean)
        .join('\n');
      return `${index + 1}. ${body.length > share ? `${body.slice(0, share).trimEnd()}…` : body}`;
    })
    .join('\n\n')
    .slice(0, max);
}

export function scriptReadMessages(input: {
  title: string;
  digest: string;
  /** The story bible as a prompt reads it (script-bible.ts), when it has one. */
  bible?: string;
}): ChatMessage[] {
  const bible = input.bible?.trim();
  return [
    {
      role: 'system',
      content:
        'You are a script editor giving notes on a whole short screenplay before it is filmed. Read it as a story ' +
        `and give the notes that matter most, the most important first, at most ${SCRIPT_READ_NOTES_MAX}; skip a ` +
        'kind you have nothing real to say about. Each on its own line as:\n' +
        'SCENE <number> | <KIND> | <the note, one or two plain sentences: what is wrong and what would fix it>\n' +
        'KIND is one of: TURN (the story does not turn — nothing changes, no decision, the ending is not earned), ' +
        'REPEAT (this scene plays a beat an earlier scene already played), VOICE (a person does not sound like ' +
        (bible
          ? 'themselves — the bible says how they talk'
          : 'themselves — as they talk in the other scenes') +
        '), BIBLE (only when this scene states a fact — a job, a place, a name, a sum, who knows what — that ' +
        (bible ? 'the bible or an earlier scene' : 'an earlier scene') +
        ' states differently: quote both). Use SCENE 0 for a note on the whole script. If it reads well, write ' +
        'only: NO NOTES.',
    },
    {
      role: 'user',
      content: [
        `"${input.title}"`,
        bible ? `The story bible:\n${bible}` : '',
        `The script, scene by scene:\n${input.digest}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];
}

const KINDS: Record<string, ScriptReadKind> = {
  turn: 'turn',
  repeat: 'repeat',
  voice: 'voice',
  bible: 'bible',
};

/**
 * The editor's notes, each tied to its scene (by number, against `scenes`); lines that aren't
 * notes skipped, at most SCRIPT_READ_NOTES_MAX. "NO NOTES": none.
 */
export function parseScriptRead(
  reply: string | null | undefined,
  scenes: ReadonlyArray<Pick<ScriptScene, 'id'>>
): ScriptReadNote[] {
  const text = (reply ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*|__/g, '');
  const notes: ScriptReadNote[] = [];
  // "SCENE 2 | VOICE | the note" on one line — or the note on the lines after "SCENE 2 | VOICE",
  // as the local writer often puts it.
  const lines = text.split('\n');
  const head = /^\s*(?:[-*•]\s*)?SCENE\s*(\d+)\s*[|:–—-]\s*([A-Z]+)\s*(?:[|:–—-]\s*(.*))?$/i;
  for (let at = 0; at < lines.length && notes.length < SCRIPT_READ_NOTES_MAX; at += 1) {
    const match = head.exec(lines[at]!);
    if (!match) continue;
    let note = (match[3] ?? '').trim();
    if (!note) {
      const body: string[] = [];
      while (at + 1 < lines.length && lines[at + 1]!.trim() && !head.exec(lines[at + 1]!)) {
        body.push(lines[at + 1]!.trim());
        at += 1;
      }
      note = body.join(' ');
    }
    // Tidied: a list dash, quotes round the whole of it, a kind said again at its end ("(VOICE)").
    let kindWord = match[2]!.toLowerCase();
    note = note
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[-*•]\s*/, '');
    const said = /\s*\((TURN|REPEAT|VOICE|BIBLE)\)\s*$/i.exec(note);
    if (said) {
      kindWord = said[1]!.toLowerCase();
      note = note.slice(0, said.index).trim();
    }
    note = note
      .replace(/^["“](.*)["”]$/, '$1')
      .trim()
      .slice(0, 400);
    if (!note || /^no notes\.?$/i.test(note)) continue;
    const number = Number(match[1]);
    const scene = number > 0 ? scenes[number - 1] : undefined;
    if (number > 0 && !scene) continue;
    notes.push({
      ...(scene ? { sceneId: scene.id } : {}),
      kind: KINDS[kindWord] ?? 'other',
      text: note,
    });
  }
  return notes;
}

/** Stored notes, well-formed. */
export function normalizeScriptReadNotes(value: unknown): ScriptReadNote[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const notes = value
    .map(raw => (raw ?? {}) as Record<string, unknown>)
    .flatMap((raw): ScriptReadNote[] => {
      const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 400) : '';
      if (!text) return [];
      const kind = (Object.keys(SCRIPT_READ_KINDS) as ScriptReadKind[]).includes(
        raw.kind as ScriptReadKind
      )
        ? (raw.kind as ScriptReadKind)
        : 'other';
      const sceneId =
        typeof raw.sceneId === 'string' && raw.sceneId.trim()
          ? raw.sceneId.trim().slice(0, 100)
          : undefined;
      return [
        {
          ...(sceneId ? { sceneId } : {}),
          kind,
          text,
          ...(raw.dismissed === true ? { dismissed: true as const } : {}),
        },
      ];
    })
    .slice(0, SCRIPT_READ_NOTES_MAX * 2);
  return notes;
}

/**
 * Whether a read-through reply was an answer: notes it gave, or its "NO NOTES". Anything else
 * that parses to no notes wasn't understood — said, not taken as "it reads through".
 */
export function scriptReadAnswered(
  reply: string | null | undefined,
  notes: readonly unknown[]
): boolean {
  return notes.length > 0 || /\bno notes\b/i.test(reply ?? '');
}
