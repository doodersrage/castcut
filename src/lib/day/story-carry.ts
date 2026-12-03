/**
 * Story state carried forward (Scene brief item 2, 2026-12-03): a new shot of a script starts with
 * what the shot before it carries over — her red umbrella, a bandaged hand — for the same Cast,
 * story day and time of day, so a dropped item isn't first noticed in Cut. "The shot before" is
 * the nearest earlier shot in the script's order with a Scene, at the same time of day; taking an
 * item off a shot ends the carry from there (the next new shot reads that one). Cut's own rule
 * (continuity-rules.ts droppedCarriedState) is what flags a shot that lost one — the take's note
 * reads the same rule, so the two agree. Pure.
 */
import { slotDayPart } from './parts';
import type { DaySlot } from './planner';
import type { SavedScene } from './scenes';
import { shotsForScene, type PlannedShot } from './script-shots';
import { normalizeStoryState, type ShotStoryState, type StoryStateItem } from './story-state';
import { parseScript } from '../script/parse';
import { droppedCarriedState } from '../film/continuity-rules';

type Slotted = { castId?: string; slot: Pick<DaySlot, 'id' | 'timeOfDay' | 'state'> };

const carried = (items: readonly StoryStateItem[] | undefined) =>
  (items ?? [])
    .filter(item => item.carriesOver)
    .map(item => ({ text: item.text, carriesOver: true as const }));

/**
 * What a new shot at `slot`'s time of day starts with, from `earlier` (the script's shots before
 * it, in order): the nearest one at the same time of day, for the same Cast — its items marked
 * to carry over, and its story day. Undefined when nothing carries.
 */
export function carriedStoryState(
  earlier: readonly Slotted[],
  slot: Pick<DaySlot, 'id' | 'timeOfDay'>,
  castId: string
): ShotStoryState | undefined {
  const time = slotDayPart(slot);
  const before = [...earlier]
    .reverse()
    .find(entry => (!entry.castId || entry.castId === castId) && slotDayPart(entry.slot) === time);
  const state = normalizeStoryState(before?.slot.state);
  if (!state) return undefined;
  const carries = carried(state.carries);
  const changes = carried(state.changes);
  if (!carries.length && !changes.length) return undefined;
  return {
    ...(carries.length ? { carries } : {}),
    ...(changes.length ? { changes } : {}),
    ...(state.storyDay ? { storyDay: state.storyDay } : {}),
  };
}

/** A new shot's slot with what carries over into it; as it is when it has state of its own. */
export function withCarriedState<S extends Pick<DaySlot, 'id' | 'timeOfDay' | 'state'>>(
  slot: S,
  earlier: readonly Slotted[],
  castId: string
): S {
  if (normalizeStoryState(slot.state)) return slot;
  const state = carriedStoryState(earlier, slot, castId);
  return state ? { ...slot, state } : slot;
}

/**
 * New shots' slots (by shot id) with what carries into each, walking the script's order once: an
 * earlier shot is its Scene, or a new shot drafted before it in the same go (Prepare a run,
 * Render the short make several at once). Shots with no new draft are read, never changed.
 */
export function carryThroughScript<S extends Pick<DaySlot, 'id' | 'timeOfDay' | 'state'>>(
  script: { source: string; shots?: readonly PlannedShot[] },
  scenes: readonly SavedScene[],
  drafts: ReadonlyMap<string, S>,
  castId: string
): Map<string, S> {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const seen: Slotted[] = [];
  const out = new Map<string, S>();
  for (const scene of parseScript(script.source).scenes) {
    for (const shot of shotsForScene(script.shots, scene.id)) {
      const draft = drafts.get(shot.id);
      if (draft) {
        const slot = withCarriedState(draft, seen, castId);
        out.set(shot.id, slot);
        seen.push({ castId, slot });
        continue;
      }
      const made = shot.madeSceneId ? byId.get(shot.madeSceneId) : undefined;
      if (made) seen.push(made);
    }
  }
  // A draft of a shot the script no longer lists: as it is.
  for (const [id, slot] of drafts) if (!out.has(id)) out.set(id, slot);
  return out;
}

/**
 * What the shots before this one (in order) carry over that this shot doesn't — Cut's own
 * `state-dropped` rule (continuity-rules.ts droppedCarriedState), so the note on a take and Cut's
 * flag agree. Each "item (from <shot>)"; empty when nothing was dropped.
 */
export function carriedStateDropped(
  shot: Pick<SavedScene, 'castId' | 'name'> & { slot: Pick<DaySlot, 'id' | 'timeOfDay' | 'state'> },
  earlier: ReadonlyArray<
    Pick<SavedScene, 'castId' | 'name' | 'id'> & {
      slot: Pick<DaySlot, 'id' | 'timeOfDay' | 'state'>;
    }
  >
): string[] {
  const stateOf = (entry: typeof shot) => {
    const state = normalizeStoryState(entry.slot.state);
    return {
      castName: entry.castId,
      others: [],
      props: [],
      time: slotDayPart(entry.slot),
      ...(state?.carries?.length ? { carries: state.carries } : {}),
      ...(state?.changes?.length ? { changes: state.changes } : {}),
      ...(state?.storyDay ? { storyDay: state.storyDay } : {}),
    };
  };
  return droppedCarriedState(
    earlier.map(entry => ({ key: entry.id, title: entry.name, state: stateOf(entry) })),
    stateOf(shot)
  ).map(item => `${item.text} (from ${item.from})`);
}
