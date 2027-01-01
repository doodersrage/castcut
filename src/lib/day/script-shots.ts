/**
 * A script scene's shot list (M3 S4): a proposed list you edit, kept on the script
 * (`SavedScript.shots`). The draft is deterministic — an establishing wide, then the dialogue
 * covered line by line (a medium for a speaker's first line, close-ups after), a reaction when an
 * exchange ends, or the action in a few shots when nobody speaks. "Make it a Scene" turns a shot
 * into a `SavedScene` with the place, the beat, the line, the camera and the Cast filled in, and
 * links the two both ways (`madeSceneId`; the Scene's `fromScript`). Pure.
 */
import { DAY_PARTS, type DayPart } from './parts';
import type { DaySlot } from './planner';
import type { CameraShot } from '../pose/camera-shot';
import type { ScriptScene } from '../script/parse';
import { resolvePlaces, resolveSpeakers, speakerKey, type ScriptCastMember } from './script-cast';
import { oneSlipApart } from './name-slip';

export type ShotPurpose = 'establishing' | 'dialogue' | 'reaction' | 'action' | 'insert';

export const SHOT_PURPOSES: readonly ShotPurpose[] = [
  'establishing',
  'dialogue',
  'reaction',
  'action',
  'insert',
];

export const SHOT_PURPOSE_LABELS: Record<ShotPurpose, string> = {
  establishing: 'Establishing',
  dialogue: 'Dialogue',
  reaction: 'Reaction',
  action: 'Action',
  insert: 'Insert',
};

/** Framing in the camera row's words (pose/camera-shot.ts). */
export const SHOT_FRAMING_LABELS: Record<CameraShot, string> = {
  full: 'Wide (full body)',
  knees: 'Medium wide (knees up)',
  waist: 'Medium (waist up)',
  head: 'Close-up (head)',
};

export type PlannedShot = {
  id: string;
  /** The script scene it covers (script/parse.ts ids). */
  sceneId: string;
  purpose: ShotPurpose;
  framing: CameraShot;
  /** Speaking parts in it (speaker keys). */
  who: string[];
  /** What happens (the beat). */
  action?: string;
  /** The dialogue it covers, and who says it. */
  line?: string;
  speaker?: string;
  /** The speaker is heard, not seen (V.O., O.S. — a phone call, a voice from the next room). */
  offscreen?: boolean;
  /** About how long, in seconds. */
  seconds: number;
  /** The Scene made from it (unset: not yet, or that Scene is gone). */
  madeSceneId?: string;
  /** How much it matters (ROADMAP §6.3): unset = not said. */
  priority?: ShotPriority;
  /**
   * Planned by "Cover this moment" on Short (2026-12-03): a close or a reaction added to the
   * moment's own shot. Kept when the moment's shots are planned again from a board edit (they
   * are no line's and no action paragraph's, so the plan from its text wouldn't carry them).
   */
  cover?: boolean;
  /**
   * Planned again by the rules after the moment was edited on Short (short-scene-edit.ts,
   * 2026-12-06): no shot it had matched it. Said on the card, with Plan with the LLM.
   */
  byRules?: boolean;
};

export type ShotPriority = 'must' | 'nice';

export const SHOTS_PER_SCENE = 24;
const SHOTS_PER_SCRIPT = 600;
const TEXT_MAX = 400;

/** "Mr." / "Dr." before a name: the full stop goes, so no sentence reader cuts the name off. */
const HONORIFIC_DOT_RE = /\b(Mr|Mrs|Ms|Mx|Dr|Prof|St|Sr|Jr)\.(?=\s)/gi;

/**
 * A script cue as a name: "MR. HARRIS" → "Mr Harris", "JEAN-LUC" → "Jean-Luc". A name already in
 * mixed case keeps its casing ("McDonald"), losing only an honorific's full stop.
 */
export function cueAsName(speaker: string): string {
  const cue = speaker.trim();
  if (cue !== cue.toUpperCase()) return cue.replace(HONORIFIC_DOT_RE, '$1');
  return cue
    .toLowerCase()
    .replace(
      /(^|[\s'’-])(\p{L})/gu,
      (_match, gap: string, letter: string) => gap + letter.toUpperCase()
    )
    .replace(HONORIFIC_DOT_RE, '$1');
}

/**
 * How the script introduces someone ("MR. HARRIS, an elderly man with twinkling eyes, looks up"
 * → " (an elderly man)"), from any action in the scene, for every shot of them: their stand-in
 * face is made on the first shot they're in, which often doesn't describe them. '' when none.
 */
export function introLabel(speaker: string, scene: Pick<ScriptScene, 'elements'>): string {
  const name = speaker
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\./g, '\\.?')
    .replace(/\s+/g, '\\s+');
  if (!name) return '';
  const re = new RegExp(`(?:^|[^\\p{L}])${name},\\s+(an?\\s+[^,.;:!?()]{2,80})`, 'iu');
  for (const element of scene.elements) {
    if (element.kind !== 'action') continue;
    const words = re
      .exec(element.text)?.[1]
      ?.replace(/\s+(?:with|who|in|wearing|holding|behind|at|from|by)\b.*$/i, '')
      .trim();
    if (words && words.split(/\s+/).length <= 6) return ` (${words.toLowerCase()})`;
  }
  return '';
}

const clean = (value: unknown, max = TEXT_MAX) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** About how long a line takes to say: 2.5 words a second, a beat either side. */
export function lineSeconds(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.min(12, Math.max(2, Math.round(words / 2.5 + 1)));
}

/** The deterministic draft for one script scene. */
/**
 * Someone doing something a still can show: a stance or an act. An action line without one is
 * atmosphere (“The café glows warm under string lights.”) — the pose guide guesses, and the
 * overnight episode's shots on such text missed their pose twice as often (2026-11-08: solo 5% vs
 * 0%, two-shots 10% vs 6%). Words as often nouns (sigh, hands, steps, waves) left out; “looks” only when it acts (looks at, around, up…).
 */
export const DOING_RE =
  /\b(?:sits?|sitting|sat|stands?|standing|stood|walks?|walking|leans?|leaning|kneels?|kneeling|crouch(?:es|ing)?|lies|lying|holds?|holding|pours?|wipes?|stirs?|reaches?|turns?|grabs?|picks?|stares?|nods?|smiles?|laughs?|lifts?|pushes?|pulls?|opens?|closes?|carries|carrying|runs?|enters?|leaves|hugs?|kisses?|points?|writes?|reads?|drinks?|eats?|cooks?|cleans?|counts?|paints?|dances?|shakes?|throws?|catches?|cries?|folds?|hangs?|knocks?|moves?|puts?|takes?|gives?|wraps?|glances?|watches?|waits?|paces?|sips?|grins?|shrugs?|frowns?|winks?|blushes|tucks?|touches|taps?|lowers?|raises?|tilts?|slumps?|flips?|scans?|looks? (?:at|around|up|down|out|away|back|over))\b/i;

/** A voice heard, not seen: V.O., O.S., O.C. (any dots), a phone's or a filtered voice. */
const OFFSCREEN_RE =
  /^(?:v\.?\s*o|o\.?\s*s|o\.?\s*c|(?:(?:on|over|through) )?(?:the )?phone|filtered|voice)\.?$/i;

/**
 * Is this cue a voice heard, not seen? By its extension ("MATEO (V.O.)", "MOM (ON PHONE)", "V.O.;
 * PHONE"), or a cue that is only the tag ("V.O. (PHONE)": a live Short's writer named nobody, and
 * the shots read "V.o. says" and drew a stranger beside her, 2026-11-11).
 */
export function isOffscreenCue(element: { speaker?: string; extension?: string }): boolean {
  const parts = (element.extension ?? '').split(/[;,/]/).map(part => part.trim());
  return (
    parts.some(part => OFFSCREEN_RE.test(part)) || OFFSCREEN_RE.test(element.speaker?.trim() ?? '')
  );
}

/** A cue that names nobody, only how the voice is heard ("V.O.", "VOICE"). */
function isTagOnlyCue(speaker: string): boolean {
  return OFFSCREEN_RE.test(speaker.trim());
}

/**
 * Speakers only ever heard in a scene, never seen (each of their lines V.O., O.S. or a phone):
 * they are not in its wide or anyone's reaction. Keys as speakerKey gives them.
 */
export function offscreenOnlySpeakers(scene: ScriptScene): Set<string> {
  const seen = new Set<string>();
  const heard = new Set<string>();
  for (const element of scene.elements) {
    if (element.kind !== 'dialogue' || !element.speaker) continue;
    (isOffscreenCue(element) ? heard : seen).add(speakerKey(element.speaker));
  }
  return new Set([...heard].filter(speaker => !seen.has(speaker)));
}

/**
 * Who is in the scene to be seen: its speakers but a voice only heard, and a cue that names nobody
 * ("V.O." over a "(ringing)": a phone, drawn as a person in the wide and given a reaction shot,
 * live 2026-11-20).
 */
function presentSpeakers(scene: ScriptScene, heardOnly: ReadonlySet<string>): string[] {
  return scene.speakers.map(speakerKey).filter(name => !heardOnly.has(name) && !isTagOnlyCue(name));
}

/** Who is seen in the scene (its speakers but voices only heard), keys as speakerKey gives them. */
export function sceneSeenSpeakers(scene: ScriptScene): string[] {
  return presentSpeakers(scene, offscreenOnlySpeakers(scene));
}

/** Who hears a line heard, not seen: the one who spoke last, or next, or anyone else here. */
function hearerOf(
  dialogue: readonly ScriptScene['elements'][number][],
  index: number,
  everyone: readonly string[]
): string | undefined {
  const speaker = speakerKey(dialogue[index]!.speaker!);
  const others = [...dialogue.slice(0, index).reverse(), ...dialogue.slice(index + 1)]
    .map(entry => speakerKey(entry.speaker!))
    .filter(name => name !== speaker && !isTagOnlyCue(name));
  // Someone seen here first; with nobody else seen, whoever else speaks (both on the phone).
  return (
    others.find(name => everyone.includes(name)) ??
    everyone.find(name => name !== speaker) ??
    others[0]
  );
}

/**
 * Shots planned another way (the LLM's draft) with the scene's lines heard, not seen (V.O., O.S.)
 * marked and put on who hears them, as draftShots does. Pure.
 */
export function withOffscreenLines(shots: PlannedShot[], scene: ScriptScene): PlannedShot[] {
  const dialogue = scene.elements.filter(element => element.kind === 'dialogue' && element.speaker);
  const heardOnly = offscreenOnlySpeakers(scene);
  const everyone = presentSpeakers(scene, heardOnly);
  return shots.map(shot => {
    if (!shot.line || !shot.speaker || shot.offscreen) return shot;
    const index = dialogue.findIndex(
      element =>
        speakerKey(element.speaker!) === shot.speaker &&
        isOffscreenCue(element) &&
        clean(element.text) === shot.line
    );
    if (index < 0) return shot;
    const hearer = hearerOf(dialogue, index, everyone);
    return { ...shot, offscreen: true, who: hearer ? [hearer] : [] };
  });
}

export function draftShots(scene: ScriptScene): PlannedShot[] {
  const shots: Omit<PlannedShot, 'id'>[] = [];
  const action = scene.elements.filter(element => element.kind === 'action');
  const dialogue = scene.elements.filter(element => element.kind === 'dialogue' && element.speaker);
  // Who is here: a voice only heard (a phone call) is in no wide and reacts to nothing.
  const heardOnly = offscreenOnlySpeakers(scene);
  const everyone = presentSpeakers(scene, heardOnly);
  shots.push({
    sceneId: scene.id,
    purpose: 'establishing',
    framing: 'full',
    who: everyone,
    ...(action[0] ? { action: clean(action[0].text) } : {}),
    seconds: 3,
  });
  if (dialogue.length) {
    const spoken = new Set<string>();
    dialogue.forEach((element, index) => {
      const speaker = speakerKey(element.speaker!);
      // Heard, not seen (V.O., O.S.): the shot is on whoever hears it — the one who spoke last,
      // or next, or anyone else here — not on the speaker (a phone call drew him in the room).
      const offscreen = isOffscreenCue(element);
      const hearer = offscreen ? hearerOf(dialogue, index, everyone) : undefined;
      shots.push({
        sceneId: scene.id,
        purpose: 'dialogue',
        framing: spoken.has(speaker) ? 'head' : 'waist',
        who: offscreen ? (hearer ? [hearer] : []) : [speaker],
        line: clean(element.text),
        speaker,
        ...(offscreen ? { offscreen: true } : {}),
        seconds: lineSeconds(element.text),
      });
      spoken.add(speaker);
      // An exchange ends (the next line is the same speaker's, or the last): the listener reacts.
      const next = dialogue[index + 1];
      const nextSpeaker = next ? speakerKey(next.speaker!) : null;
      const listener = everyone.find(name => name !== speaker);
      const previous = dialogue[index - 1];
      const inExchange = previous && speakerKey(previous.speaker!) !== speaker;
      if (listener && inExchange && nextSpeaker !== listener) {
        shots.push({
          sceneId: scene.id,
          purpose: 'reaction',
          framing: 'head',
          who: [listener],
          seconds: 2,
        });
      }
    });
  } else {
    for (const element of action.slice(1, 4)) {
      shots.push({
        sceneId: scene.id,
        purpose: 'action',
        framing: 'waist',
        who: everyone,
        action: clean(element.text),
        seconds: 4,
      });
    }
  }
  return shots
    .slice(0, SHOTS_PER_SCENE)
    .map((shot, index) => ({ ...shot, id: `${scene.id}~${index + 1}` }));
}

const FRAMINGS: readonly CameraShot[] = ['full', 'knees', 'waist', 'head'];

export function normalizePlannedShots(value: unknown): PlannedShot[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: PlannedShot[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const shot = raw as Partial<PlannedShot>;
    const id = clean(shot.id, 120);
    const sceneId = clean(shot.sceneId, 100);
    if (!id || !sceneId || seen.has(id)) continue;
    seen.add(id);
    const action = clean(shot.action);
    const line = clean(shot.line);
    const speaker = clean(shot.speaker, 80);
    const madeSceneId = clean(shot.madeSceneId, 80);
    const seconds = Number(shot.seconds);
    out.push({
      id,
      sceneId,
      purpose: SHOT_PURPOSES.includes(shot.purpose as ShotPurpose)
        ? (shot.purpose as ShotPurpose)
        : 'action',
      framing: FRAMINGS.includes(shot.framing as CameraShot)
        ? (shot.framing as CameraShot)
        : 'waist',
      who: (Array.isArray(shot.who) ? shot.who : [])
        .map(name => speakerKey(clean(name, 80)))
        .filter(Boolean)
        .slice(0, 8),
      ...(action ? { action } : {}),
      ...(line ? { line } : {}),
      ...(speaker ? { speaker: speakerKey(speaker) } : {}),
      seconds: Number.isFinite(seconds) ? Math.min(120, Math.max(1, Math.round(seconds))) : 3,
      ...(madeSceneId ? { madeSceneId } : {}),
      ...(shot.priority === 'must' || shot.priority === 'nice' ? { priority: shot.priority } : {}),
      ...(shot.offscreen === true ? { offscreen: true } : {}),
      ...(shot.cover === true ? { cover: true } : {}),
      ...(shot.byRules === true ? { byRules: true } : {}),
    });
    if (out.length >= SHOTS_PER_SCRIPT) break;
  }
  return out.length ? out : undefined;
}

export function shotsForScene(
  shots: readonly PlannedShot[] | undefined,
  sceneId: string
): PlannedShot[] {
  return (shots ?? []).filter(shot => shot.sceneId === sceneId);
}

/** The shot ids a script has or had, for a scene's new shots (shotIdsInUse). */
export type ShotIdsInUse = {
  /** Its planned shots', and those its Shots still name. */
  taken: ReadonlySet<string>;
  /** Of these, the ones a new shot of the scene may ask for again. */
  again: ReadonlySet<string>;
  /** Normalized keys (`~` as `.`) reserved by saved cuts and their versions (#981). */
  reservedKeys?: ReadonlySet<string>;
};

/**
 * The shot ids a new shot of this scene can't take. A scene whose planned shots were all removed
 * gets back those only its own Shots name: a Shot that names no planned shot is left out of the
 * script's cut (scriptScenesInOrder), so drafting the scene again would keep them out of the film.
 */
export function shotIdsInUse(
  script: { id: string; shots?: readonly Pick<PlannedShot, 'id' | 'sceneId'>[] },
  scenes: ReadonlyArray<{ fromScript?: { scriptId: string; sceneId: string; shotId?: string } }>,
  sceneId: string
): ShotIdsInUse {
  const planned = script.shots ?? [];
  const named = scenes.flatMap(scene =>
    scene.fromScript?.scriptId === script.id && scene.fromScript.shotId
      ? { id: scene.fromScript.shotId, own: scene.fromScript.sceneId === sceneId }
      : []
  );
  const others = new Set([
    ...planned.map(shot => shot.id),
    ...named.flatMap(shot => (shot.own ? [] : shot.id)),
  ]);
  const drafted = planned.some(shot => shot.sceneId === sceneId);
  return {
    taken: new Set([...others, ...named.map(shot => shot.id)]),
    again: new Set(drafted ? [] : named.flatMap(shot => (others.has(shot.id) ? [] : shot.id))),
  };
}

/**
 * Ids for a scene's new shots: the one asked for when it is free, else the next `<scene>~<n>`
 * after `from` that nothing has or had. A scene id is its heading, a shot keeps its id when its
 * scene gets another heading, so an id a draft counts up can be another scene's shot (#934). None
 * is given twice, nor one of `given`.
 */
export function newShotIds(
  sceneId: string,
  inUse: ShotIdsInUse,
  from = 0,
  given: Iterable<string> = []
): (asked?: string, mark?: string) => string {
  const out = new Set(given);
  const isReserved = (id: string) =>
    Boolean(inUse.reservedKeys?.size && inUse.reservedKeys.has(id.replace(/~/g, '.')));
  const free = (id: string) =>
    !out.has(id) && !isReserved(id) && (!inUse.taken.has(id) || inUse.again.has(id));
  let n = from;
  return (asked, mark = '') => {
    let id = asked && free(asked) ? asked : '';
    while (!id) {
      const next = `${sceneId}~${mark}${++n}`;
      if (!out.has(next) && !inUse.taken.has(next) && !isReserved(next)) id = next;
    }
    out.add(id);
    return id;
  };
}

/**
 * A script scene's shots replaced (the draft, or after an edit); the others kept in order. A shot
 * the scene has keeps its id, and one a Shot was made from; a new one takes none that is `inUse`.
 */
export function withSceneShots(
  shots: readonly PlannedShot[] | undefined,
  sceneId: string,
  list: readonly PlannedShot[],
  /** shotIdsInUse of the script, for this scene. */
  inUse: ShotIdsInUse
): PlannedShot[] {
  const all = shots ?? [];
  const own = new Set(shotsForScene(all, sceneId).map(shot => shot.id));
  const theirs = new Set(all.filter(shot => shot.sceneId !== sceneId).map(shot => shot.id));
  const kept = new Set<string>();
  const stays = list.slice(0, SHOTS_PER_SCENE).map(shot => {
    const free = !inUse.taken.has(shot.id) || inUse.again.has(shot.id);
    const stay =
      (own.has(shot.id) || Boolean(shot.madeSceneId) || free) &&
      !theirs.has(shot.id) &&
      !kept.has(shot.id);
    if (stay) kept.add(shot.id);
    return stay;
  });
  const newId = newShotIds(sceneId, inUse, 0, [...own, ...theirs, ...kept]);
  const next = list
    .slice(0, SHOTS_PER_SCENE)
    .map((shot, index) => (stays[index] ? shot : { ...shot, id: newId() }));
  const at = all.findIndex(shot => shot.sceneId === sceneId);
  const others = all.filter(shot => shot.sceneId !== sceneId);
  const insert =
    at < 0 ? others.length : all.slice(0, at).filter(s => s.sceneId !== sceneId).length;
  return [...others.slice(0, insert), ...next, ...others.slice(insert)];
}

/** A new, empty shot at the end of a scene's list (an id no other shot of it or saved cut has). */
export function addedShot(
  shots: readonly PlannedShot[] | undefined,
  scene: ScriptScene,
  reservedKeys?: ReadonlySet<string>
): PlannedShot {
  return {
    id: freeShotId(shots ?? [], scene.id, reservedKeys),
    sceneId: scene.id,
    purpose: 'action',
    framing: 'waist',
    who: scene.speakers.map(speakerKey),
    seconds: 3,
  };
}

/** An id for a new shot of a script scene that no shot of the script or saved cut has. */
function freeShotId(
  shots: readonly PlannedShot[],
  sceneId: string,
  reservedKeys?: ReadonlySet<string>
): string {
  const inUse = {
    ...shotIdsInUse({ id: '', shots }, [], sceneId),
    ...(reservedKeys?.size ? { reservedKeys } : {}),
  };
  return newShotIds(sceneId, inUse, shotsForScene(shots, sceneId).length)();
}

/** A scene's list with a shot moved one place up (-1) or down (1); unchanged at the ends (M9 T2). */
export function movedShot(
  sceneShots: readonly PlannedShot[],
  id: string,
  delta: -1 | 1
): PlannedShot[] {
  const at = sceneShots.findIndex(shot => shot.id === id);
  const to = at + delta;
  if (at < 0 || to < 0 || to >= sceneShots.length) return [...sceneShots];
  const next = [...sceneShots];
  [next[at], next[to]] = [next[to]!, next[at]!];
  return next;
}

/** "A. B. C." → ["A.", "B. C."]: at the sentence break nearest the middle; null with one sentence. */
function halves(text: string | undefined): [string, string] | null {
  const sentences = text?.match(/[^.!?…]+[.!?…]+["”’)]*\s*|[^.!?…]+$/g)?.map(part => part.trim());
  if (!sentences || sentences.length < 2) return null;
  const cut = Math.ceil(sentences.length / 2);
  return [sentences.slice(0, cut).join(' '), sentences.slice(cut).join(' ')];
}

/**
 * A scene's list with one shot split in two (M9 T2): the first keeps its id — and the Scene made
 * from it — the second gets a new one. Its line or beat is shared at a sentence break when it has
 * two sentences (else the second starts empty), and its seconds between the two.
 */
export function splitShot(
  allShots: readonly PlannedShot[],
  sceneShots: readonly PlannedShot[],
  id: string,
  reservedKeys?: ReadonlySet<string>
): PlannedShot[] {
  const at = sceneShots.findIndex(shot => shot.id === id);
  const shot = sceneShots[at];
  if (!shot || sceneShots.length >= SHOTS_PER_SCENE) return [...sceneShots];
  const lineHalves = shot.line ? halves(shot.line) : null;
  const actionHalves = shot.line ? null : halves(shot.action);
  const firstSeconds = Math.max(1, Math.ceil(shot.seconds / 2));
  const { madeSceneId: _made, priority, ...rest } = shot;
  const first: PlannedShot = {
    ...shot,
    ...(lineHalves ? { line: lineHalves[0] } : {}),
    ...(actionHalves ? { action: actionHalves[0] } : {}),
    seconds: firstSeconds,
  };
  const second: PlannedShot = {
    ...rest,
    id: freeShotId(allShots, shot.sceneId, reservedKeys),
    ...(priority ? { priority } : {}),
    seconds: Math.max(1, shot.seconds - firstSeconds),
  };
  if (lineHalves) second.line = lineHalves[1];
  else if (shot.line) delete second.line;
  if (actionHalves) second.action = actionHalves[1];
  else delete second.action;
  if (!lineHalves && shot.line) delete second.speaker;
  return [...sceneShots.slice(0, at), first, second, ...sceneShots.slice(at + 1)];
}

/**
 * A scene's list with a shot merged into the one before it (M9 T2): the first keeps its id; beats
 * join, seconds add up. Refused (null, with why) when both were made into Scenes — one would lose
 * its link — or both carry lines spoken by different people.
 */
export function mergedShot(
  sceneShots: readonly PlannedShot[],
  id: string
): { shots: PlannedShot[] } | { refused: string } {
  const at = sceneShots.findIndex(shot => shot.id === id);
  const first = sceneShots[at - 1];
  const second = sceneShots[at];
  if (!first || !second) return { refused: 'There is no shot before it to merge into.' };
  if (first.madeSceneId && second.madeSceneId) {
    return { refused: 'Both shots are made already — remove one of them first.' };
  }
  if (first.line && second.line && first.speaker !== second.speaker) {
    return { refused: 'Different people speak in them — keep them as two shots.' };
  }
  const join = (a?: string, b?: string) =>
    [a?.trim(), b?.trim()].filter(Boolean).join(' ') || undefined;
  const merged: PlannedShot = {
    ...first,
    who: [...new Set([...first.who, ...second.who])],
    seconds: Math.min(120, first.seconds + second.seconds),
    ...(join(first.action, second.action) ? { action: join(first.action, second.action) } : {}),
    ...(join(first.line, second.line)
      ? { line: join(first.line, second.line), speaker: first.speaker ?? second.speaker }
      : {}),
    ...(first.madeSceneId || second.madeSceneId
      ? { madeSceneId: first.madeSceneId ?? second.madeSceneId }
      : {}),
    ...(first.priority === 'must' || second.priority === 'must'
      ? { priority: 'must' as const }
      : first.priority || second.priority
        ? { priority: first.priority ?? second.priority }
        : {}),
  };
  return { shots: [...sceneShots.slice(0, at - 1), merged, ...sceneShots.slice(at + 1)] };
}

/** A short label for a shot in its scene: "1A", "1B" … (scene number, else its place in order). */
export function shotLabel(sceneNumber: string, index: number): string {
  let n = index;
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `${sceneNumber}${letters}`;
}

/** Where a script scene is, as a Scene's setting: the Cast's home or office read by Day. */
export function sceneLocationOf(
  scene: Pick<ScriptScene, 'place' | 'setting'>,
  placeMap: Parameters<typeof resolvePlaces>[1],
  locations: Parameters<typeof resolvePlaces>[2] = []
): string {
  const place = scene.place.trim();
  if (!place) return '';
  const resolved = resolvePlaces([place], placeMap, locations)[0];
  const words = place.toLowerCase();
  if (!resolved) return words;
  if (resolved.choice === 'home') {
    return resolved.room && resolved.room !== words
      ? `${words} (${resolved.room}) at home`
      : `${words} at home`;
  }
  if (resolved.choice === 'work') return `${words} at the office`;
  return scene.setting === 'EXT' ? `${words}, outdoors` : words;
}

/** Where a shot's line is in its scene's elements (-1: no line, or not found). */
function shotLineAt(shot: Pick<PlannedShot, 'line' | 'speaker'>, scene: ScriptScene): number {
  if (!shot.line || !shot.speaker) return -1;
  return scene.elements.findIndex(
    element =>
      element.kind === 'dialogue' &&
      Boolean(element.speaker) &&
      speakerKey(element.speaker!) === shot.speaker &&
      clean(element.text) === shot.line
  );
}

/**
 * Does the written scene show anyone but the lead? Someone else speaks on screen (a voice only
 * heard doesn't count), or its action puts two together. A board card's own shot follows it: the
 * live Short's "Morning" card drew a man at her table while its scene had her alone (2026-11-11).
 */
export function sceneShowsOthers(scene: ScriptScene, leadCues: readonly string[]): boolean {
  const leads = new Set(leadCues.map(speakerKey));
  const heardOnly = offscreenOnlySpeakers(scene);
  const speaks = scene.speakers
    .map(speakerKey)
    .some(speaker => !leads.has(speaker) && !heardOnly.has(speaker) && !isTagOnlyCue(speaker));
  if (speaks) return true;
  return scene.elements.some(
    element =>
      element.kind === 'action' &&
      /\b(?:together|each other|one another|the two of them|both of them|side by side)\b/i.test(
        element.text
      )
  );
}

/** A cue that is a role, not a name: PARTNER, WAITER, MOM. */
const ROLE_CUE_RE =
  /^(?:partner|boyfriend|girlfriend|husband|wife|friend|date|lover|mom|mum|mother|dad|father|brother|sister|son|daughter|waiter|waitress|barista|bartender|neighbou?r|boss|colleague|stranger)$/i;

/** Anyone in the words: a name, a pronoun for a person, someone saying or doing. */
const SOMEONE_RE =
  /\b(?:she|he|they|her|him|his|them|hers|someone|somebody|people|person|man|woman|men|women|crowd|couple|friends?|partner|says|reacts)\b/i;

/**
 * A shot that shows nobody — an establishing, action or insert shot whose action names no one
 * ("Rain streaks down the window."). It is the place alone (2026-11-11: such a shot rendered
 * the lead anyway, posed from the window's words). Names are the scene's speakers and the Cast's.
 */
export function shotShowsNobody(
  shot: Pick<PlannedShot, 'purpose' | 'action' | 'line'>,
  names: readonly string[]
): boolean {
  if (shot.line || shot.purpose === 'dialogue' || shot.purpose === 'reaction') return false;
  const text = shot.action?.trim();
  if (!text || SOMEONE_RE.test(text)) return false;
  const words = names
    .flatMap(name => name.trim().split(/\s+/))
    .filter(word => word.length > 1)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return !words.length || !new RegExp(`\\b(?:${words.join('|')})\\b`, 'i').test(text);
}

export type ShotSceneDraft = {
  name: string;
  slot: DaySlot;
  /** A second Cast member in the shot (a confirmed speaking part). */
  partnerCharacterId?: string;
  /**
   * The partner is in the picture: a wide of the scene, their line or their reaction (a two-shot
   * — a Scene renders its lead, so it can't show them alone). Their Scene renders two people.
   */
  partnerInFrame?: boolean;
  /**
   * Anyone besides the lead seen in the shot — the partner, or a part with no Cast member (a
   * stand-in): their Scene renders two people, and a shot of her alone renders her alone. Set on
   * every draft; the page's Duo setting decided it before, so a script naming no Cast partner put
   * strangers beside her on a phone call (2026-11-11).
   */
  othersInFrame?: boolean;
};

/**
 * The text without its sentences led by someone else ("Rob leans against the doorway…"), for a
 * shot of the lead alone. All of it when nothing would be left. Looking "at Rob", she looks at
 * someone out of frame.
 */
export function withoutOthersSentences(text: string, others: readonly string[]): string {
  const names = others.map(name => name.trim().split(/\s+/)[0]).filter(Boolean);
  if (!names.length) return text;
  const escaped = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const led = new RegExp(
    `^(?:(?:then|now|meanwhile|behind her|behind him),?\\s+)?(?:${escaped.join('|')})\\b(?!\\s+and\\b)`,
    'i'
  );
  const kept = text.split(/(?<=[.!?…])\s+/).filter(sentence => !led.test(sentence.trim()));
  // Looking at them, they are out of frame: "then back up at Partner" on her own shot drew her
  // twice across the table (live 2026-11-11).
  const toward = new RegExp(
    `\\b(at|to|toward|towards)\\s+(?:${escaped.join('|')})\\b(?![’']s\\b)`,
    'gi'
  );
  return (kept.length ? kept.join(' ') : text).replace(toward, '$1 someone out of frame');
}

/** Words that put a thing in the background of the shot (not where it happens). */
const IN_THE_BACKGROUND_RE =
  /\b(behind (?:her|him|them)|in the distance|far off|across the (?:street|road|bay|water|sand)|beyond|on the horizon|through the window|a sign\b|['’]s (?:faded |old |neon )?sign)\b/i;

/**
 * The text without the sentences that put another of the script's places in the background
 * ("Behind her, the café's faded sign flickers in the distance" in a BEACH scene): the still drew
 * that place instead — ten beach shots came out a street of storefronts (2026-11-07). A place is
 * known by its last word (CAFÉ, BEACH, TOWN); this scene's own place is never left out.
 */
export function withoutOtherPlaces(
  text: string | undefined,
  here: string,
  places: readonly string[]
): string | undefined {
  if (!text) return text;
  const head = (place: string) =>
    place
      .toLowerCase()
      .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
      .trim()
      .split(/\s+/)
      .pop() ?? '';
  const mine = here.toLowerCase();
  const others = [...new Set(places.map(head))].filter(
    word => word.length > 2 && !mine.includes(word)
  );
  if (!others.length) return text;
  const named = new RegExp(
    `(^|[^\\p{L}])(${others.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`,
    'iu'
  );
  const kept = text
    .split(/(?<=[.!?…])\s+/)
    .filter(sentence => !(named.test(sentence) && IN_THE_BACKGROUND_RE.test(sentence)));
  return kept.length ? kept.join(' ') : text;
}

/**
 * What a planned shot becomes as a Scene: its setting from the script scene's place (home or
 * office as you set them), the beat from the shot (a line or reaction without one: the scene's
 * action), the lead's line said on camera (anyone else's written into the beat), the framing on
 * the camera row, the time of day from the heading, and a second confirmed Cast member as the
 * partner. Only confirmed names are used.
 */
/**
 * The lead touching someone named by pronoun only: a hug, a kiss, their hand, a head on their
 * shoulder. "His/him/them" (the partner of a woman lead, or anyone): "her" would read her own.
 */
const PARTNER_CONTACT_RE =
  /\b(?:hugs?|hugging|kiss(?:es)?|kissing|embraces?|embracing|cuddles?)\s+(?:him|them)\b|\b(?:his|their)\s+(?:hand|hands|shoulder|shoulders|chest|arm|arms|lap|neck|cheek)\b|\b(?:into|in)\s+(?:his|their)\s+arms\b/i;

export function shotSceneDraft(input: {
  shot: PlannedShot;
  scene: ScriptScene;
  sceneIndex: number;
  shotIndex: number;
  /** The Cast lead the script is for. */
  castId: string;
  cast: readonly ScriptCastMember[];
  castMap: Parameters<typeof resolveSpeakers>[2];
  placeMap: Parameters<typeof resolvePlaces>[1];
  /** Location records a place can resolve to (M8 T2): the shot is then set there. */
  locations?: Parameters<typeof resolvePlaces>[2];
  /** The script's places (every scene's), so another place seen in the background is left out. */
  places?: readonly string[];
}): ShotSceneDraft {
  const { shot, scene, castId, cast } = input;
  const parts = resolveSpeakers(scene.speakers, cast, input.castMap).filter(
    part => part.status === 'confirmed' && part.castId
  );
  const leadName = cast.find(member => member.id === castId)?.name;
  // Her cue is also any one word of her name nobody mapped (DARA for "Sunny Dara"): unmapped,
  // her lines read as someone else beside her — "Sunny Dara and Dara" — and the still swapped
  // her partner for a stranger (live 2026-11-20).
  const leadWords = new Set(
    [leadName, ...(leadName?.split(/\s+/) ?? [])]
      .filter((name): name is string => Boolean(name && name.length >= 3))
      .map(speakerKey)
  );
  const castOf = (speaker: string | undefined) => {
    if (!speaker) return undefined;
    const key = speakerKey(speaker);
    const mapped = parts.find(part => part.speaker === key)?.castId;
    if (mapped) return mapped;
    if (input.castMap && input.castMap[key] === null) return undefined;
    // Her name, a word of it, or one letter off a word of it (DARRA for "Sunny Dara": four
    // Scenes paired her with "Darra", a stranger — bug hunt 2026-11-20).
    const slip =
      key.length >= 4 && [...leadWords].some(word => word.length >= 4 && oneSlipApart(key, word));
    return leadWords.has(key) || slip ? castId : undefined;
  };
  const nameOf = (speaker: string) => {
    // A cue that names nobody ("V.O. (PHONE)"): a voice.
    if (isTagOnlyCue(speaker)) return 'Voice';
    const id = castOf(speaker);
    const member = id ? cast.find(entry => entry.id === id) : undefined;
    return member?.name ?? cueAsName(speaker);
  };
  // Her line heard, not seen, is her voice over the picture (narration), not said on screen.
  const leadVoiceOver = Boolean(shot.offscreen && shot.line && castOf(shot.speaker) === castId);
  const leadSpeaks = Boolean(shot.line && castOf(shot.speaker) === castId) && !leadVoiceOver;
  const partner =
    parts.find(part => part.castId !== castId && shot.who.includes(part.speaker)) ??
    parts.find(part => part.castId !== castId);
  // A line or a reaction happens during the scene's action (M6 D7: with no beat, the still
  // engine made one up — her phone, while the wide of the same scene had her pouring coffee).
  // The first action where someone does something: a scene's opening is often atmosphere ("The
  // café glows warm under string lights"), and a still posed from it guessed — the overnight
  // episode's shots on such text missed their pose twice as often (2026-11-08).
  const actions = scene.elements.filter(element => element.kind === 'action');
  // A line's own moment (2026-11-11): the action written last before it — every shot of a live
  // run's kitchen read the scene's opening ("stirs her coffee") while the script had her roll her
  // eyes, sip, set the mug down between the lines.
  const at = shotLineAt(shot, scene);
  const before = at >= 0 ? scene.elements.slice(0, at).reverse() : [];
  const momentAction = before.find(
    element => element.kind === 'action' && DOING_RE.test(element.text)
  );
  const sceneActionRaw =
    !shot.action && (shot.purpose === 'dialogue' || shot.purpose === 'reaction')
      ? (momentAction ?? actions.find(element => DOING_RE.test(element.text)) ?? actions[0])?.text
      : undefined;
  // The lead's own lines and reactions stay on her; any shot that shows the partner has both —
  // and so does one where she touches them ("hugs him", "her head on his shoulder"): drawn as
  // her alone, the flagship's two such shots put a stranger, or her twice, in his place
  // (2026-11-15).
  const touchesPartner = Boolean(
    partner?.castId && PARTNER_CONTACT_RE.test(shot.action ?? sceneActionRaw ?? '')
  );
  // Seen besides her: any speaker in the shot but her, unless only ever heard here.
  const heardOnly = offscreenOnlySpeakers(scene);
  const isLead = (speaker: string) => castOf(speaker) === castId;
  // Her line to him, with him there in the scene: a two-shot, as his lines to her are. Shot on
  // her alone, she answered the lens while he answered her ("it is weird Jason responds to her
  // while she responds to the camera", the flagship, 2026-11-16). A call (he isn't in the
  // scene) or a voice only heard keeps her alone.
  const answersPartner = Boolean(
    partner?.castId &&
    shot.purpose === 'dialogue' &&
    !shot.offscreen &&
    shot.who.length > 0 &&
    shot.who.every(isLead) &&
    !heardOnly.has(speakerKey(partner.speaker))
  );
  const partnerInFrame = Boolean(
    partner?.castId && (shot.who.includes(partner.speaker) || touchesPartner || answersPartner)
  );
  const others = shot.who.filter(
    speaker => !isLead(speaker) && !heardOnly.has(speakerKey(speaker)) && !isTagOnlyCue(speaker)
  );
  const othersInFrame = partnerInFrame || others.length > 0;
  // Who the two-shot names: the Cast partner, else the part as the script calls it ("Oriel's
  // partner" for PARTNER — a role, not a name).
  const otherLabel = (speaker: string) =>
    !castOf(speaker) && ROLE_CUE_RE.test(speaker.trim()) && leadName
      ? `${leadName}’s ${speaker.trim().toLowerCase()}`
      : nameOf(speaker);
  const partnerName = partner?.castId
    ? cast.find(member => member.id === partner.castId)?.name
    : undefined;
  // How it is said ("(teasing)"), for the face of whoever says it on screen.
  const manner =
    at > 0 && scene.elements[at - 1]!.kind === 'parenthetical' && !shot.offscreen
      ? clean(scene.elements[at - 1]!.text.replace(/^\(|\)$/g, ''), 60)
      : '';
  // Her alone: what someone else does isn't in the picture ("Rob leans against the doorway, arms
  // crossed" drew her arms crossed, and 40 episode shots failed that check, 2026-11-07).
  const sceneActionText = withoutOtherPlaces(sceneActionRaw, scene.place, input.places ?? []);
  const sceneAction =
    sceneActionText && !othersInFrame
      ? withoutOthersSentences(
          sceneActionText,
          // As the Cast names them and as the script does ("Matéo Ruiz", "MATEO").
          scene.speakers
            .filter(speaker => castOf(speaker) !== castId)
            .flatMap(speaker => [nameOf(speaker), speaker])
            .filter(name => name !== leadName)
        )
      : sceneActionText;
  const beat = [
    // "The two of them" is what the people count reads as a pair (pose map and prompt alike).
    partnerInFrame && leadName && partnerName
      ? `${leadName} and ${partnerName}, the two of them together.`
      : othersInFrame && leadName && others[0]
        ? `${leadName} and ${otherLabel(others[0])}${introLabel(others[0], scene)}, the two of them together.`
        : '',
    shot.action ?? (sceneAction ? clean(sceneAction) : ''),
    // The scene's master (scene-master.ts): every closer shot is cut from it, so the two of them
    // side by side at one height — her seated on the floor with him standing over her cut into
    // close-ups of her beside his belt (the flagship's 1A and 10A, 2026-11-18, both written
    // "sit on the floor").
    shot.purpose === 'establishing' && partnerInFrame
      ? 'Side by side, their faces at the same height, turned to each other.'
      : '',
    shot.line && !leadSpeaks && !leadVoiceOver && shot.speaker
      ? `${nameOf(shot.speaker)} says: “${shot.line}”${shot.offscreen ? ` ${nameOf(shot.speaker)} is heard, not seen.` : ''}`
      : '',
    // Her own line's manner names no one: "She pulls out a book… Oriel, sighs." read as two
    // people beside "She" (2026-11-12, s11 2C); someone else's keeps whose face shows it.
    manner && shot.speaker
      ? leadSpeaks
        ? `Manner: ${manner}.`
        : `${nameOf(shot.speaker)}, ${manner}.`
      : '',
    shot.purpose === 'reaction' && shot.who[0] ? `${nameOf(shot.who[0])} reacts.` : '',
  ]
    .filter(Boolean)
    .join(' ')
    // "MR. HARRIS, an elderly man": every sentence reader after this stops at "Mr." (2026-11-11
    // s9: the prompt read "the two people — Oriel and Mr." and he got no face of his own).
    .replace(HONORIFIC_DOT_RE, '$1')
    .slice(0, TEXT_MAX);
  const id: DayPart =
    scene.dayPart && DAY_PARTS.includes(scene.dayPart) ? scene.dayPart : 'afternoon';
  const location = sceneLocationOf(scene, input.placeMap, input.locations);
  const locationId = scene.place.trim()
    ? resolvePlaces([scene.place], input.placeMap, input.locations)[0]?.locationId
    : undefined;
  const label = shotLabel(scene.number ?? String(input.sceneIndex + 1), input.shotIndex);
  return {
    name: `${label} ${scene.place || scene.heading || 'Shot'} · ${SHOT_PURPOSE_LABELS[shot.purpose]}`.slice(
      0,
      60
    ),
    slot: {
      id,
      label: label,
      ...(location ? { location } : {}),
      ...(locationId ? { locationId } : {}),
      ...(beat ? { sceneHints: beat, sceneHintsTyped: beat } : {}),
      // Two in a head shot don't fit: her line to him is framed waist up.
      poseCamera: { shot: answersPartner && shot.framing === 'head' ? 'waist' : shot.framing },
      // Two people in a scene's shot talk to each other, not to the lens (the flagship,
      // 2026-11-16) — all but the establishing shot, which shows the place.
      // Her alone in a scene with him: turned to him just off frame, not to the lens ("she
      // responds alone facing the camera rather than to him", 2026-11-16).
      ...((partnerInFrame || othersInFrame || partner?.castId) &&
      shot.purpose !== 'insert' &&
      // The opening wide too, when it shows the two of them: it's the scene's master, the shot
      // its closer ones are cut from (scene-master.ts), and they talk to each other in it.
      (shot.purpose !== 'establishing' || partnerInFrame)
        ? { poseLook: 'partner' as const }
        : {}),
      // One side each through the scene: she on the left, the other on the right — cut between,
      // the flagship's stairwell swapped them (7D) and read as a jump (2026-11-17).
      ...(partnerInFrame ? { poseLead: 'left' as const } : {}),
      // A covered moment's shots show her (Cover this moment): its wide is the master its close is
      // cut from, never the empty place — a beat with no name in it ("standing at the counter")
      // read as nobody, and the live run drew both wides as empty rooms (2026-12-03).
      ...(!shot.cover &&
      shotShowsNobody(shot, [
        ...scene.speakers.flatMap(speaker => [speaker, nameOf(speaker)]),
        ...(leadName ? [leadName] : []),
      ])
        ? { placeOnly: true }
        : {}),
      ...(leadSpeaks && shot.line ? { line: shot.line } : {}),
      // The partner says it in the shot (a two-shot, heard and seen): his line, in his voice.
      ...(!leadSpeaks &&
      !leadVoiceOver &&
      shot.line &&
      !shot.offscreen &&
      partnerInFrame &&
      partner?.speaker &&
      shot.speaker &&
      speakerKey(shot.speaker) === partner.speaker
        ? { partnerLine: shot.line }
        : {}),
      ...(leadVoiceOver && shot.line ? { narration: shot.line } : {}),
    },
    ...(partner?.castId ? { partnerCharacterId: partner.castId } : {}),
    ...(partnerInFrame ? { partnerInFrame: true } : {}),
    othersInFrame,
  };
}

/**
 * A script Scene's "Duo · companions": on when its shot shows the partner, off when it shows the
 * lead alone (the page's own setting would otherwise put the partner in every shot, or none).
 * With no Cast partner, whoever else the shot shows decides it (othersInFrame).
 */
export function scriptShotCompanions(
  partnerCharacterId: string | undefined,
  partnerInFrame: boolean | undefined,
  /** The draft's othersInFrame: decides it when no Cast partner is named. */
  othersInFrame?: boolean
): { allowCompanions?: boolean } {
  if (partnerCharacterId) return { allowCompanions: partnerInFrame === true };
  return othersInFrame === undefined ? {} : { allowCompanions: othersInFrame };
}
