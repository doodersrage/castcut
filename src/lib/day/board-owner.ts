/** Whose the Short on the board is. Pure, and the one place this is decided for late results. */
import type { DayToolCache } from '../play/settings';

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
