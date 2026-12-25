/**
 * Each Cast keeps its own Day. Day holds one plan and one set of stills, owned by the active
 * Cast, and switching Cast threw them away (they stayed only in the Gallery) — looking at another
 * character cost you the Day you were cutting. Switching away now parks the plan and stills
 * under their Cast; switching back puts them back.
 */
import { keptOutfitHasPhoto, slotsForOutfitPhoto } from '../fitting/outfit-handoff';
import type { DayToolCache } from '../play/settings';

/** The part of Day that belongs to one Cast. */
export type ParkedDay = Pick<
  DayToolCache,
  | 'slots'
  | 'slotOrder'
  | 'dayLength'
  | 'stills'
  | 'dayMood'
  | 'dayWeather'
  | 'intimateMix'
  | 'intimatePlayful'
  | 'allowCompanions'
  | 'dayThread'
  | 'dayEvent'
  /**
   * Its short (2026-11-13): before, a parked Short came back unlinked, and its next edit made a
   * second short of the same moments. Older releases ignore it (it comes back unlinked there).
   */
  | 'shortLink'
> & { at: number };

export const PARKED_FIELDS = [
  'slots',
  'slotOrder',
  'dayLength',
  'stills',
  'dayMood',
  'dayWeather',
  'intimateMix',
  'intimatePlayful',
  'allowCompanions',
  'dayThread',
  'dayEvent',
  'shortLink',
] as const;

/**
 * The Day after the active Cast changes from `previousCast` to `nextCast`: the current Day is
 * parked under its owner (when it has stills) and the next Cast's parked Day, if any, comes back.
 * Every other Cast's stays parked, however many there are (#690).
 * With none to come back, the next Cast takes the cards over: dressed for the Day's clothing photo
 * as any card is, and no longer the last Cast's Short. Parked before that, that Short stays as it was.
 * Fields this does not own (plate, stills owner) are the caller's to clear.
 */
export function swapDayForCast(
  day: DayToolCache,
  previousCast: string,
  nextCast: string,
  now = Date.now()
): Partial<DayToolCache> {
  const parked: Record<string, ParkedDay> = { ...(day.parkedDays ?? {}) };
  const owner = day.stillsCharacterId?.trim() || previousCast.trim();
  // A Day with stills, or a Short (its link: its moments are its short's, stills or not).
  const linked = Boolean(owner && day.shortLink?.castId === owner);
  if (owner && ((day.stills?.length ?? 0) > 0 || linked)) {
    const entry = { at: now } as ParkedDay;
    for (const field of PARKED_FIELDS) {
      if (day[field] !== undefined) (entry as Record<string, unknown>)[field] = day[field];
    }
    // Another Cast's link isn't this Day's.
    if (!linked) delete entry.shortLink;
    parked[owner] = entry;
  }
  const next = nextCast.trim();
  const restored = next ? parked[next] : undefined;
  if (restored) delete parked[next];
  const patch: Partial<DayToolCache> = {
    parkedDays: Object.keys(parked).length > 0 ? parked : undefined,
  };
  if (restored) {
    for (const field of PARKED_FIELDS) {
      (patch as Record<string, unknown>)[field] = restored[field];
    }
    patch.stillsCharacterId = next;
  } else {
    patch.stills = [];
    patch.stillsCharacterId = undefined;
    const link = day.shortLink;
    // Whose cards they were isn't known, or they are the next Cast's own: left as they are.
    if (owner && owner !== next && link?.castId !== next) {
      if (day.slots) patch.slots = slotsForOutfitPhoto(day.slots, keptOutfitHasPhoto(day));
      if (link) patch.shortLink = undefined;
    }
  }
  return patch;
}
