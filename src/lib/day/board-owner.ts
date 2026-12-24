/**
 * Whose the Short on the board is, and whether a moment is still the one it was. Pure, and the
 * one place this is decided for late results.
 */
import type { DayToolCache } from '../play/settings';
import type { DaySlot } from './planner';

const text = (value: string | undefined | null) => value?.trim() ?? '';

/**
 * The board is this Cast's: they are open, and it is linked to them or no one else's mark is on it.
 * Another Cast's mark with that Cast's own Short put away was left by a late job of theirs (#690).
 * With their own Short put away as well, one linked to another Cast goes to that one.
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
  const ownAway = Boolean(day.parkedDays?.[castId]);
  if (!mark || mark === castId) return !(link && ownAway);
  return Boolean(castId && !link && !ownAway && day.parkedDays?.[mark]);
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
 * of the two edited is still this moment. `newlyLinked`: the Short had no saved short and has one
 * now, maybe another one, so for a moment with one word filled that one differing is enough.
 */
export function momentReplaced(was: Words, now: Words, newlyLinked = false): boolean {
  const before = [text(was.location), text(was.sceneHints)];
  const after = [text(now.location), text(now.sceneHints)];
  const filled = before.filter(Boolean).length;
  const others = before.filter((words, index) => words && words !== after[index]).length;
  if (!filled) return false;
  return !after.some(Boolean) || (others === filled && (filled === 2 || newlyLinked));
}
