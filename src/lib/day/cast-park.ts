/**
 * Each Cast keeps its own Day. Day holds one plan and one set of stills, owned by the active
 * Cast, and switching Cast threw them away (they stayed only in the Gallery) — looking at another
 * character cost you the Day you were cutting. Switching away now parks the plan and stills
 * under their Cast; switching back puts them back.
 *
 * Every Cast's is kept, however many there are (#690): only the six newest were, and opening
 * another Cast dropped the oldest without a word. A linked one stays too: opened without its
 * parked copy, Short doesn't link it again, and its next edit makes a second short.
 */
import type { DayToolCache } from '../play/settings';
import { normalizeDaySlots } from './planner';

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

const PARKED_FIELDS = [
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

/** The moments worth keeping: one with a place, a beat or a line. Null when there are none. */
function planOf(day: Pick<DayToolCache, 'slots' | 'dayLength'>): string | null {
  const slots = normalizeDaySlots(day.slots, day.dayLength).filter(
    slot => slot.location?.trim() || slot.sceneHints?.trim() || slot.line?.trim()
  );
  return slots.length ? JSON.stringify(slots) : null;
}

/**
 * A Day with a plan of its own but no stills and no short (a Cast file's, just opened). The plan
 * stays on the board when the next Cast has none parked, so one another Cast has parked was
 * carried over from them: not this Cast's.
 */
function hasOwnPlan(day: DayToolCache, parked: Record<string, ParkedDay>): boolean {
  const plan = planOf(day);
  // Brought back for its Cast and stamped so: theirs, also when another Cast's is the same.
  if (day.stillsCharacterId?.trim()) return plan !== null;
  return plan !== null && !Object.values(parked).some(entry => planOf(entry) === plan);
}

/**
 * The Day after the active Cast changes from `previousCast` to `nextCast`: the current Day is
 * parked under its owner (when it has stills, a short or a plan) and the next Cast's parked Day, if any, comes back.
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
  if (owner && ((day.stills?.length ?? 0) > 0 || linked || hasOwnPlan(day, parked))) {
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
  }
  return patch;
}
