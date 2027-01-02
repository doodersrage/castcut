import type { DayToolCache } from '../play/settings';
import { shortLinkMood } from './day-as-short';
import { dayMoodFlavor } from './mood-flavor';
import { DAY_MOOD_OPTIONS } from './planner';
import type { DayShortLink } from './scene-links';
import type { SavedScript } from './scene-scripts';
import { DAY_THEME_OPTIONS } from './themes';

/**
 * Whether the script's mood stays: a board's goes in only when it was changed since the script last
 * took it. It went in with every save, so an older board put its mood over a newer one. Changed in
 * both: the script's stays too, and `clash` is what to say of it.
 */
export function moodToKeep(
  day: Pick<DayToolCache, 'dayMood' | 'intimatePlayful'>,
  link: DayShortLink,
  script: Pick<SavedScript, 'mood' | 'updatedAt'>
): { clash: string | null } | null {
  if (!script.mood) return null;
  const shown = (mood: string | null | undefined) => mood || 'everyday';
  // Intimate with Playful on is stored as two fields; Short writes it as one.
  const own = [day.dayMood, dayMoodFlavor(day)].map(shown);
  const before = shortLinkMood(link);
  if (before === undefined || own.includes(shown(before))) return { clash: null };
  if (script.updatedAt <= (link.syncedAt ?? 0) || script.mood === shown(before)) return null;
  if (own.includes(script.mood)) return null;
  const label = (mood: string) =>
    [...DAY_MOOD_OPTIONS, ...DAY_THEME_OPTIONS].find(({ id }) => id === mood)?.label ??
    (mood === 'raunchy' ? 'Intimate with Playful' : mood);
  return {
    clash: `The script keeps ${label(script.mood)}, the Short shows ${label(own[1]!)}.`,
  };
}
