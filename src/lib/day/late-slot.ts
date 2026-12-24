import type { DayToolCache, SceneToolCache } from '../play/settings';
import { boardIsTheirs, momentReplaced, ownScript } from './board-owner';
import type { DaySlot, DaySlotId } from './planner';

/**
 * Changes one moment. `late`: an answer that took a while (a suggested line, a photo's pose), for
 * the moment as it was when this was handed out; returns why it wasn't used, if it wasn't.
 */
export type UpdateDaySlot = (
  slotId: DaySlotId,
  patch: Partial<DaySlot> | ((now: DaySlot) => Partial<DaySlot>),
  late?: boolean
) => string | null;

/** Whose Short this is, and which (or which Shot): moment ids are the same on all of them. */
export function lateSlotOwner(
  settings: DayToolCache & Pick<SceneToolCache, 'activeSceneId'>,
  activeCastId: string | undefined,
  scene: boolean
): { id: string; theirs?: boolean; scriptId?: string } {
  if (scene) return { id: settings.activeSceneId ?? '' };
  const id = activeCastId?.trim() || '';
  return {
    id,
    theirs: boardIsTheirs(settings, id, id),
    scriptId: ownScript(settings, id),
  };
}

type Side = { owner: ReturnType<typeof lateSlotOwner>; slot: DaySlot | undefined };

const WORDS = { line: 'line', replyLine: 'reply', narration: 'narration', posePhoto: 'pose' };

/**
 * Why the answer isn't used, in a line to show; null = it goes on. `unread`: the settings
 * weren't there just then, so `now` is the defaults, and what differs says nothing about the Short.
 */
export function lateSlotRefusal(
  then: Side,
  now: Side,
  patch: Partial<DaySlot>,
  unread = false
): string | null {
  // The place's name only goes into empty Setting words: they don't count as changed.
  const keys = (Object.keys(patch) as (keyof DaySlot)[]).filter(key => key !== 'location');
  const word = WORDS[keys[0] as keyof typeof WORDS] ?? 'place';
  const label = then.slot?.label;
  const what = 'scriptId' in then.owner ? 'Short' : 'Shot';
  const notUsed = (why: string) =>
    unread && [then.owner.id, ''].includes(now.owner.id)
      ? `This ${what} couldn’t be read just now, so the new ${word} for ${label} wasn’t used.`
      : why;
  // No link at the press and one now: the same Short, just saved.
  const linked = then.owner.scriptId;
  // The same Cast open, and the board as much theirs as it was (one marked wrong stays usable).
  const same = then.owner.id === now.owner.id && then.owner.theirs === now.owner.theirs;
  if (!same || (linked && linked !== now.owner.scriptId))
    return notUsed(`Another ${what} is open now, so the new ${word} for ${label} wasn’t used.`);
  const newlyLinked = !linked && Boolean(now.owner.scriptId);
  if (!now.slot || (then.slot && momentReplaced(then.slot, now.slot, newlyLinked)))
    return notUsed(`${label} was removed or has changed, so its new ${word} wasn’t used.`);
  const unchanged = (key: keyof DaySlot) =>
    JSON.stringify(then.slot?.[key] || null) === JSON.stringify(now.slot?.[key] || null);
  return keys.every(unchanged)
    ? null
    : notUsed(`The ${word} for ${label} was changed meanwhile, so the new one wasn’t used.`);
}
