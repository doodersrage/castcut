/**
 * A board edit on a Short moment that is a whole scene (Step 5b-ii, 2026-11-09): the card owns
 * the scene's heading (place, time), its first action paragraph (the beat) and the lead's line;
 * an edit rewrites only those, in the scene's own lines — another speaker's lines, the rest of
 * its action, its parentheticals stay as written. Its shots are planned again from the new
 * scene, each carrying over the shot it was (its id, its Scene) by what it covers. Pure.
 */

import type { ScriptElement, ScriptScene } from '../script/parse';
import {
  draftShots,
  newShotIds,
  sceneSeenSpeakers,
  type PlannedShot,
  type ShotIdsInUse,
} from './script-shots';

/** What the card says now, and the line it said before (to find it in the scene). */
export type MomentSceneEdit = {
  heading: string;
  beat?: string;
  line?: string;
  /** The lead's line before this edit (the card's), if it had one. */
  lineBefore?: string;
  /** The lead's speaking parts (Who's who), upper-cased. */
  leadSpeakers: readonly string[];
  /** The cue a new line of the lead's is written under. */
  leadCue: string;
};

const flat = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

function leadLineOf(
  scene: ScriptScene,
  leads: readonly string[],
  text: string | undefined
): ScriptElement | undefined {
  const lead = (element: ScriptElement) =>
    element.kind === 'dialogue' && leads.includes((element.speaker ?? '').toUpperCase());
  const wanted = flat(text);
  return (
    (wanted
      ? scene.elements.find(element => lead(element) && flat(element.text) === wanted)
      : undefined) ?? scene.elements.find(lead)
  );
}

/**
 * The scene's text with the card's edit in it — its lines from heading to last element (the
 * Fountain the short keeps for it). Null when there is nothing the card owns to put back (no
 * heading line to write).
 */
export function patchedMomentScene(
  lines: readonly string[],
  scene: ScriptScene,
  edit: MomentSceneEdit
): string[] | null {
  if (!scene.heading || scene.from < 1 || scene.to > lines.length) return null;
  // Line numbers are 1-based; edits keyed by the first line they replace, applied bottom-up.
  const out = lines.slice(scene.from - 1, scene.to);
  const at = (n: number) => n - scene.from;
  const replace: Array<{ from: number; to: number; with: string[] }> = [];
  replace.push({ from: scene.from, to: scene.from, with: [edit.heading] });

  const action = scene.elements.find(element => element.kind === 'action');
  const beat = flat(edit.beat);
  if (action && beat && beat !== flat(action.text)) {
    replace.push({ from: action.from, to: action.to, with: [beat] });
  }

  const line = flat(edit.line);
  const said = leadLineOf(scene, edit.leadSpeakers, edit.lineBefore);
  if (said && line && line !== flat(said.text)) {
    replace.push({ from: said.from, to: said.to, with: [line] });
  } else if (said && !line && flat(edit.lineBefore)) {
    // The card's line taken away: its words go (a parenthetical just before them too), and
    // its cue when the cue said nothing else.
    const index = scene.elements.indexOf(said);
    let cueAt = index - 1;
    while (cueAt >= 0 && scene.elements[cueAt]!.kind === 'parenthetical') cueAt -= 1;
    const cue = scene.elements[cueAt]?.kind === 'character' ? scene.elements[cueAt] : undefined;
    let end = index + 1;
    while (
      end < scene.elements.length &&
      ['dialogue', 'parenthetical'].includes(scene.elements[end]!.kind)
    )
      end += 1;
    const saysMore = scene.elements
      .slice(cueAt + 1, end)
      .some(element => element !== said && element.kind === 'dialogue');
    const first = scene.elements[index - 1]?.kind === 'parenthetical' ? index - 1 : index;
    const from = cue && !saysMore ? cue.from : scene.elements[first]!.from;
    replace.push({ from, to: said.to, with: [] });
  } else if (!said && line) {
    // A line the scene's lead didn't have: said after the action.
    out.push('', edit.leadCue, line);
  }

  for (const change of replace.sort((a, b) => b.from - a.from)) {
    out.splice(at(change.from), change.to - change.from + 1, ...change.with);
  }
  // No double blank lines where a paragraph went.
  return out.filter(
    (text, index, all) => text.trim() || index === 0 || all[index - 1]!.trim() !== ''
  );
}

const shotKey = (shot: Pick<PlannedShot, 'purpose' | 'speaker' | 'line'>) =>
  shot.purpose === 'dialogue' ? `d|${shot.speaker ?? ''}|${flat(shot.line)}` : shot.purpose;

/**
 * A shot's key when the whole scene was written again (Write it): a shot that isn't a line also
 * by who is in it and its own action. By purpose alone, a rewritten scene's wide kept the old
 * wide's Scene — its old room, its old people, a bathtub in a phone call (live 2026-11-20).
 */
const rewrittenShotKey = (
  shot: Pick<PlannedShot, 'purpose' | 'speaker' | 'line' | 'who' | 'action'>
) =>
  shot.purpose === 'dialogue'
    ? shotKey(shot)
    : `${shot.purpose}|${[...shot.who].sort().join('+')}|${flat(shot.action)}`;

/** The scene's action, all of it: a shot with no action of its own is drawn from it. */
const actionOf = (scene: ScriptScene) =>
  scene.elements
    .filter(element => element.kind === 'action')
    .map(element => flat(element.text))
    .join('\n');

/**
 * The scene's shots planned again (draftShots) with each carrying the shot it was: a line's
 * shot by its speaker and words (the card's own line by what it was — `lineSwap`), else by its
 * purpose in order (the establishing shot, the first reaction…). Given `sceneBefore` (the scene
 * written again whole), a shot that isn't a line is carried only with the same people and action,
 * and one drawn from the scene's action (a reaction) only when that action is unchanged. A carried shot keeps its id
 * and its Scene; a new one is unmade; one no longer planned is dropped from the plan — its
 * Scene stays (listed as loose by shortMomentsOf), never deleted.
 */
export function replannedMomentShots(
  before: readonly PlannedShot[],
  scene: ScriptScene,
  /** shotIdsInUse of the script, for this scene. */
  inUse: ShotIdsInUse,
  lineSwap?: { speaker: string; from?: string; to?: string },
  /** The scene as it was, when it was written again whole (Write it). */
  sceneBefore?: ScriptScene,
  /** An edit's re-plan: a shot no shot it had matched is marked `byRules` (said on the card). */
  options: { markByRules?: boolean } = {}
): PlannedShot[] {
  const unused = [...before];
  const keyOf = sceneBefore ? rewrittenShotKey : shotKey;
  const actionChanged = Boolean(sceneBefore && actionOf(sceneBefore) !== actionOf(scene));
  const take = (key: string) => {
    if (actionChanged && !key.startsWith('d|') && key.endsWith('|')) return undefined;
    const index = unused.findIndex(shot => keyOf(shot) === key);
    return index < 0 ? undefined : unused.splice(index, 1)[0];
  };
  const swapped = (shot: PlannedShot) =>
    lineSwap &&
    shot.purpose === 'dialogue' &&
    shot.speaker === lineSwap.speaker &&
    flat(shot.line) === flat(lineSwap.to)
      ? `d|${lineSwap.speaker}|${flat(lineSwap.from)}`
      : undefined;
  const drafted = draftShots(scene);
  const carried = new Set<number>();
  const planned = drafted.map((shot, index) => {
    const was = take(keyOf(shot)) ?? (swapped(shot) ? take(swapped(shot)!) : undefined);
    if (!was) return shot;
    carried.add(index);
    return {
      ...shot,
      id: was.id,
      ...(was.madeSceneId ? { madeSceneId: was.madeSceneId } : {}),
      ...(was.priority ? { priority: was.priority } : {}),
      ...(was.cover ? { cover: true } : {}),
      // Still the rules' plan until the LLM plans it (a second edit doesn't hide the first).
      ...(was.byRules ? { byRules: true } : {}),
    };
  });
  // A new shot's id must not be a carried one's, nor one a dropped shot's Scene still names.
  const newId = newShotIds(
    scene.id,
    inUse,
    drafted.length,
    before.map(shot => shot.id)
  );
  const replanned = planned.map((shot, index) => {
    if (carried.has(index)) return shot;
    const id = newId(shot.id);
    const marked = options.markByRules && before.length ? { ...shot, byRules: true } : shot;
    return id === shot.id ? marked : { ...marked, id };
  });
  // Cover this moment's close and reaction (no line's, no action's): carried as they were, on
  // whoever of theirs is still seen here — a reaction on someone gone from the scene goes.
  const seen = new Set(sceneSeenSpeakers(scene));
  const covered = unused.filter(
    shot => shot.cover && (shot.purpose !== 'reaction' || shot.who.some(name => seen.has(name)))
  );
  return [...replanned, ...covered.map(shot => ({ ...shot, sceneId: scene.id }))];
}

/**
 * "Cover this moment" (Short, item 5 of the Short brief, 2026-12-03): a moment that is one shot
 * gets its coverage — its shots as its text plans them (the wide, the lead's line), the moment's
 * own Scene kept on the first (so the card keeps its takes), then a close on the lead and a
 * reaction on whoever else is seen in it, each marked `cover` so a later board edit keeps them.
 * Shots it has already (a close on her, that reaction) aren't added twice. Null when there is
 * nothing to add. Pure.
 */
export function coverMomentShots(
  scene: ScriptScene,
  shots: readonly PlannedShot[],
  leadSpeakers: readonly string[],
  /** shotIdsInUse of the script, for this scene. */
  inUse: ShotIdsInUse
): PlannedShot[] | null {
  const own = shots.filter(shot => shot.sceneId === scene.id);
  if (!own.length) return null;
  const leads = new Set(leadSpeakers.map(name => name.toUpperCase()));
  const seen = sceneSeenSpeakers(scene);
  const lead = seen.find(name => leads.has(name)) ?? [...leads][0] ?? '';
  const other = seen.find(name => !leads.has(name));
  // As a later board edit would plan it (replannedMomentShots): the plan stays as it is then.
  const planned = replannedMomentShots(own, scene, inUse);
  const anchor = own.find(shot => shot.madeSceneId);
  if (anchor && planned.length && !planned.some(shot => shot.madeSceneId === anchor.madeSceneId)) {
    planned[0] = { ...planned[0]!, id: anchor.id, madeSceneId: anchor.madeSceneId };
  }
  // Its wide is covered too: her in the place (the master its close is cut from), never the
  // empty place a beat with no name in it would otherwise read as.
  const wideAt = planned.findIndex(shot => shot.framing === 'full');
  if (wideAt >= 0) planned[wideAt] = { ...planned[wideAt]!, cover: true };
  const newId = newShotIds(
    scene.id,
    inUse,
    planned.length,
    [...shots, ...planned].map(shot => shot.id)
  );
  const nextId = () => newId(undefined, 'c');
  const has = (match: (shot: PlannedShot) => boolean) => planned.some(match);
  const added: PlannedShot[] = [];
  const action = planned.find(shot => shot.action)?.action;
  if (
    lead &&
    !has(shot => shot.framing === 'head' && shot.who.length === 1 && shot.who[0] === lead)
  )
    added.push({
      id: nextId(),
      sceneId: scene.id,
      purpose: 'action',
      framing: 'head',
      who: [lead],
      ...(action ? { action } : {}),
      seconds: 2,
      cover: true,
    });
  if (other && !has(shot => shot.purpose === 'reaction' && shot.who.includes(other)))
    added.push({
      id: nextId(),
      sceneId: scene.id,
      purpose: 'reaction',
      framing: 'head',
      who: [other],
      seconds: 2,
      cover: true,
    });
  if (!added.length && planned.length <= own.length) return null;
  return [...planned, ...added];
}

/**
 * Plan with the LLM (Short, 2026-12-06): the moment's shots the rules planned again after an edit
 * (`byRules`) replaced by the LLM's plan of the scene. The shots it kept as they were stay, each
 * where the LLM's plan has its like (same line, or same purpose); one the LLM's plan doesn't have
 * stays at the end, so a made Scene is never dropped. Pure.
 */
export function withLlmMomentPlan(
  current: readonly PlannedShot[],
  llm: readonly PlannedShot[],
  sceneId: string,
  /** shotIdsInUse of the script, for this scene. */
  inUse: ShotIdsInUse
): PlannedShot[] {
  const kept = current.filter(shot => !shot.byRules || shot.madeSceneId);
  const unused = [...kept];
  const newId = newShotIds(
    sceneId,
    inUse,
    current.length,
    current.map(shot => shot.id)
  );
  const planned = llm.map(shot => {
    const at = unused.findIndex(was => shotKey(was) === shotKey(shot));
    if (at >= 0) {
      const [was] = unused.splice(at, 1);
      const { byRules: _ruled, ...rest } = was!;
      return rest;
    }
    const { byRules: _ruled, ...fresh } = { ...shot, id: newId(shot.id), sceneId };
    return fresh;
  });
  return [...planned, ...unused];
}
