import type { DayToolCache, SceneToolCache } from '../play/settings';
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
): { id: string; scriptId?: string } {
  if (scene) return { id: settings.activeSceneId ?? '' };
  // A plan with no stills goes with the Cast that is active.
  const owner = settings.stills?.length ? settings.stillsCharacterId?.trim() : '';
  return { id: owner || activeCastId?.trim() || '', scriptId: settings.shortLink?.scriptId };
}

type Side = { owner: ReturnType<typeof lateSlotOwner>; slot: DaySlot | undefined };

const WORDS = { line: 'line', replyLine: 'reply', narration: 'narration', posePhoto: 'pose' };

/** Why the answer isn't used, in a line to show; null = it goes on. */
export function lateSlotRefusal(then: Side, now: Side, patch: Partial<DaySlot>): string | null {
  // The place's name only goes into empty Setting words: they don't count as changed.
  const keys = (Object.keys(patch) as (keyof DaySlot)[]).filter(key => key !== 'location');
  const word = WORDS[keys[0] as keyof typeof WORDS] ?? 'place';
  const label = then.slot?.label;
  // No link at the press and one now: the same Short, just saved.
  const linked = then.owner.scriptId;
  if (then.owner.id !== now.owner.id || (linked && linked !== now.owner.scriptId))
    return `Another ${'scriptId' in then.owner ? 'Short' : 'Shot'} is open now, so the new ${word} for ${label} wasn’t used.`;
  const before = [then.slot?.location?.trim(), then.slot?.sceneHints?.trim()];
  const after = [now.slot?.location?.trim(), now.slot?.sceneHints?.trim()];
  // Another plan's moment under the same id: emptied, or both its place and its beat replaced.
  const emptied = before.some(Boolean) && !after.some(Boolean);
  if (!now.slot || emptied || before.every((words, index) => words && words !== after[index]))
    return `${label} was removed or replaced, so its new ${word} wasn’t used.`;
  const same = (key: keyof DaySlot) =>
    JSON.stringify(then.slot?.[key] || null) === JSON.stringify(now.slot?.[key] || null);
  return keys.every(same)
    ? null
    : `The ${word} for ${label} was changed meanwhile, so the new one wasn’t used.`;
}
