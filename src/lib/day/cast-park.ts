/**
 * Each Cast keeps its own Day. Day holds one plan and one set of stills, owned by the active
 * Cast, and switching Cast threw them away (they stayed only in the Gallery) — looking at another
 * character cost you the Day you were cutting. Switching away now parks the plan and stills
 * under their Cast; switching back puts them back.
 */
import { keptOutfitHasPhoto, slotsForOutfitPhoto } from '../fitting/outfit-handoff';
import type { DayToolCache } from '../play/settings';
import { madeIn } from './made-in';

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

/** The moments and event made on a board, to compare. '' when there are none. */
function planOf({ slots = [], dayLength, dayEvent }: Partial<DayToolCache>, takenOver = false) {
  // Clothes the app picked aren't anyone's, and cards taken over lose the photo's kit
  // (slotsForOutfitPhoto): one put on them since was picked by hand.
  const dressed = slots.map(slot =>
    slot.wardrobeAuto ? { ...slot, wardrobeId: undefined, wardrobeAuto: undefined } : slot
  );
  const made = madeIn({
    slots: takenOver ? slotsForOutfitPhoto(dressed, true) : dressed,
    dayLength,
    dayEvent,
  });
  return made.length ? JSON.stringify(made) : '';
}

/**
 * The Cast whose put-away board has the same plan as `day`, or null. Used after a Cast change to
 * a Cast without a Short of its own, when `stillsCharacterId` and `shortLink` are empty (#778).
 */
export function parkedPlanOwner(
  day: DayToolCache,
  parked: Record<string, ParkedDay> = day.parkedDays ?? {}
): string | null {
  const plan = planOf(day);
  if (!plan || day.stillsCharacterId?.trim()) return null;
  const hit = Object.entries(parked).find(([, entry]) => planOf(entry, true) === plan);
  return hit ? hit[0] : null;
}

/**
 * A board with something of its own but no stills and no Short's link yet. The cards stay on the
 * board when the next Cast has none put away, so ones another Cast has put away were taken over
 * from them: not this Cast's. Any difference counts: a copy too many can be removed.
 */
export function hasOwnPlan(day: DayToolCache, parked: Record<string, ParkedDay>): boolean {
  const plan = planOf(day);
  // Brought back for its Cast and marked so: theirs, also when another Cast's is the same.
  if (!plan || day.stillsCharacterId?.trim()) return Boolean(plan);
  return !parkedPlanOwner(day, parked);
}

/**
 * The Day after the active Cast changes from `previousCast` to `nextCast`: the current Day is
 * parked under its owner (when it has stills, a Short or a plan of its own) and the next Cast's
 * parked Day, if any, comes back.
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
  const kept = (day.stills?.length ?? 0) > 0 || linked;
  // Or only a plan, but that never takes the place of a Day already parked for its Cast.
  if (owner && (kept || (!parked[owner] && hasOwnPlan(day, parked)))) {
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
