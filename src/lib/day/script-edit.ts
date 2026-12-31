/**
 * Edit a script in place (Script brief item 3, 2026-12-03): one scene's text — a line, an action,
 * its heading — changed on the page, or rewritten by the writer to an instruction, given the story
 * bible and the scenes either side. The edit goes in as Import a new version does
 * (script-reimport.ts): scenes matched by id, else by heading, their shots (and the Shots and takes
 * made from them) moving with them; a shot made into a Shot is never dropped. A shot whose line the
 * edit changed is flagged (shotLineInScene). Pure.
 */
import type { ParsedScript, ScriptScene } from '@/lib/script/parse';
import type { SavedScript } from './scene-scripts';
import { applyReimport, reconcileScript, type ReimportRow } from './script-reimport';
import type { PlannedShot } from './script-shots';

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/** How much of each neighbouring scene the rewrite is shown (characters; ~375 tokens each). */
export const REWRITE_NEIGHBOUR_MAX = 1500;
/** The instruction, at most. */
export const REWRITE_INSTRUCTION_MAX = 400;

/** The scene's own lines of the script, as written (its heading to its last element). */
export function sceneSource(source: string, scene: Pick<ScriptScene, 'from' | 'to'>): string {
  return source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .slice(scene.from - 1, scene.to)
    .join('\n');
}

/** The script with one scene's lines replaced by `text` (what is around it as it was). */
export function withSceneSource(
  source: string,
  scene: Pick<ScriptScene, 'from' | 'to'>,
  text: string
): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const body = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return [
    ...lines.slice(0, scene.from - 1),
    ...(body ? body.split('\n') : []),
    ...lines.slice(scene.to),
  ].join('\n');
}

/** A scene as its editor opened it: its lines, and whether no other scene has its heading. */
export type OpenedScene = { text: string; heading: string; alone: boolean };

export function openedScene(source: string, parsed: ParsedScript, scene: ScriptScene): OpenedScene {
  const named = (other: ScriptScene) => other.heading.trim().toLowerCase();
  return {
    text: sceneSource(source, scene).trimEnd(),
    heading: scene.heading,
    alone: parsed.scenes.every(
      other => other === scene || (other.id !== scene.id && named(other) !== named(scene))
    ),
  };
}

/** Why an edit isn't saved. `now`: the scene's words in the script, when it is surely that scene. */
export type SceneEditRefused = { reason: string; now?: OpenedScene };

/**
 * The scene with this id says what its editor was opened on, or why the edit isn't saved: its words
 * were changed meanwhile, or the id is another scene's now (of two with the same heading, the
 * second takes the first one's when that goes).
 */
export function sceneToSave(
  source: string,
  parsed: ParsedScript,
  sceneId: string,
  opened: OpenedScene
): ScriptScene | SceneEditRefused {
  // Two can share an id ("KITCHEN" twice and "KITCHEN 2"): the one that says what was opened.
  const named = parsed.scenes.filter(entry => entry.id === sceneId);
  const same = named.find(entry => openedScene(source, parsed, entry).text === opened.text);
  if (same) return same;
  const now = named[0] && openedScene(source, parsed, named[0]);
  if (now && now.alone && opened.alone && now.heading === opened.heading)
    return {
      reason: `Not saved: “${opened.heading}” was changed since you opened it here. What you typed is still in the box.`,
      now,
    };
  return {
    reason: `Not saved: you typed this for “${opened.heading}”, and the script was changed since, so it isn’t clear which scene that is now. What you typed is still in the box: copy it, press Cancel, and paste it into the right scene.`,
  };
}

/**
 * The script with its new text, as Import a new version applies it: shots move with their scenes;
 * a scene the edit removed keeps its shots, listed as no longer in the script (none dropped).
 */
export function editedScript(
  script: SavedScript,
  parsed: ParsedScript,
  source: string,
  options: {
    parse: (raw: string) => ParsedScript;
    madeSceneIds: ReadonlySet<string>;
    now?: number;
    /** Which scene is which now (script-pairing.ts); unset: by id, else by heading. */
    map?: ReadonlyMap<string, string>;
  }
): { script: SavedScript; rows: ReimportRow[] } {
  const rows = reconcileScript(
    parsed,
    options.parse(source),
    script.shots,
    options.madeSceneIds,
    options.map
  );
  return {
    script: applyReimport(script, source, rows, {
      madeSceneIds: options.madeSceneIds,
      ...(options.now !== undefined ? { now: options.now } : {}),
    }),
    rows,
  };
}

const flat = (value: string) =>
  value.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/**
 * Whether a shot's line is still in its scene (said by anyone — a long line split over two shots,
 * each half). A shot with no line: always. False: the script's line changed — the shot (and any
 * Shot made from it) says the old one.
 */
export function shotLineInScene(
  shot: Pick<PlannedShot, 'line'>,
  scene: Pick<ScriptScene, 'elements'>
): boolean {
  if (!shot.line?.trim()) return true;
  const line = flat(shot.line);
  return scene.elements.some(
    element => element.kind === 'dialogue' && flat(element.text).includes(line)
  );
}

/**
 * Rewrite one scene to an instruction (Rewrite this scene): told the story bible and the scenes
 * either side, so it stays true to the people and the facts, starts where the scene before
 * leaves off and leads into the scene after.
 */
export function sceneRewriteMessages(input: {
  scene: string;
  instruction: string;
  lead: string;
  cast: ReadonlyArray<{ name: string; about?: string }>;
  before?: string;
  after?: string;
  bible?: string;
  adultRules?: string;
  craft?: string;
}): ChatMessage[] {
  const cast = [
    input.lead,
    ...input.cast.map(member => (member.about ? `${member.name} (${member.about})` : member.name)),
  ]
    .filter(Boolean)
    .join(', ');
  return [
    {
      role: 'system',
      content:
        'You are the screenwriter. Rewrite ONE scene of your screenplay in Fountain format, doing what the ' +
        'instruction asks and nothing it does not: keep its heading unless told otherwise, and keep every line ' +
        'the instruction leaves alone. The people sound as the story bible says they do and the facts it states ' +
        'stay true. It still follows on from the scene before and leads into the scene after, and nobody in it ' +
        'knows or says what only a later scene reveals. Reply with the ' +
        'scene only — no notes, no markdown.' +
        (input.craft ? ` ${input.craft}` : '') +
        (input.adultRules ? ` ${input.adultRules}` : ''),
    },
    {
      role: 'user',
      content: [
        `The cast: ${cast}.`,
        input.bible?.trim() ? `The story bible:\n${input.bible.trim()}` : '',
        input.before?.trim()
          ? `The scene before (ends):\n${input.before.trim().slice(-REWRITE_NEIGHBOUR_MAX)}`
          : '',
        input.after?.trim()
          ? `The scene after (starts):\n${input.after.trim().slice(0, REWRITE_NEIGHBOUR_MAX)}`
          : '',
        `The scene as it is now:\n${input.scene.trim()}`,
        // Last, where a local model acts on it (put before the scene, a 12B model mostly tidied
        // the scene and left the instruction undone — samples, 2026-12-03).
        `Rewrite that scene so that: ${input.instruction.trim().slice(0, REWRITE_INSTRUCTION_MAX)}\n` +
          'This change is the point of the rewrite — make it happen on the page, in what they say and do.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];
}
