/** Whether the Short on the board, and a moment of it, are still the ones they were. Pure. */
import type { DayToolCache } from '../play/settings';
import type { DaySlot } from './planner';

const text = (value: string | undefined | null) => value?.trim() ?? '';

/**
 * The board is this Cast's: they are open, and it is linked to them or no one else's mark is on it.
 * With another Cast's mark it isn't, even one left by a late job of theirs (#690): the next Cast
 * change puts the board away under that mark. With their own Short put away as well, one linked to
 * another Cast goes to that one.
 */
export function boardIsTheirs(
  day: Partial<DayToolCache>,
  activeCast: string | undefined,
  castId: string
): boolean {
  if (text(activeCast) !== castId) return false;
  const link = text(day.shortLink?.castId);
  if (castId && link === castId) return true;
  const mark = text(day.stillsCharacterId);
  return (!mark || mark === castId) && !(link && day.parkedDays?.[castId]);
}

/** The board's saved short, when it is this Cast's: one without a Short keeps the last Cast's. */
export function ownScript(day: Partial<DayToolCache>, castId: string): string | undefined {
  return (
    (castId && text(day.shortLink?.castId) === castId && text(day.shortLink?.scriptId)) || undefined
  );
}

type Words = Pick<DaySlot, 'location' | 'sceneHints'>;

/**
 * Another plan's moment under the same id: its place and beat are both others now, or gone; one
 * of the two edited is still this moment.
 */
export function momentReplaced(was: Words, now: Words): boolean {
  const before = [text(was.location), text(was.sceneHints)];
  const after = [text(now.location), text(now.sceneHints)];
  if (!before.some(Boolean)) return false;
  return !after.some(Boolean) || before.every((words, index) => words && words !== after[index]);
}
