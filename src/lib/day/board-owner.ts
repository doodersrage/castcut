/** Whether the Short on the board, and a moment of it, are still the ones they were. Pure. */
import type { DayToolCache } from '../play/settings';
import type { DaySlot } from './planner';

const text = (value: string | undefined | null) => value?.trim() ?? '';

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
