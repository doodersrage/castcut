/**
 * A mood picked by hand on the Short page — the mood bar, Playful, a template — until its script
 * has it. A pick is a decision, so it goes into the script whatever the script says; a mood that
 * only differs (an older board's, the app's own write) goes in by the link's word
 * (day-as-short.ts boardMoodGoesIn). Kept while the app is open, not stored. Pure but for that.
 */
import { dayMoodFlavor, type DayMoodFields } from './mood-flavor';

/** The mood as a script holds it: Intimate with Playful on is 'raunchy'. '' when none is set. */
export function shortMoodOf(day: DayMoodFields): string {
  return dayMoodFlavor(day)?.trim() ?? '';
}

const picked = new Map<string, string>();

/** The Short page's change of settings by hand (`before` with `patch`), for this Cast's Short. */
export function noteShortMoodPicked(
  castId: string | null | undefined,
  before: DayMoodFields,
  patch: DayMoodFields
): void {
  if (!castId || !('dayMood' in patch || 'intimatePlayful' in patch)) return;
  picked.set(castId, shortMoodOf({ ...before, ...patch }));
}

/** This board shows the mood picked by hand for its Cast, and its script hasn't taken it yet. */
export function shortMoodPicked(castId: string, day: DayMoodFields): boolean {
  return picked.has(castId) && picked.get(castId) === shortMoodOf(day);
}

/** The script has it. */
export function shortMoodTaken(castId: string, day: DayMoodFields): void {
  if (shortMoodPicked(castId, day)) picked.delete(castId);
}
