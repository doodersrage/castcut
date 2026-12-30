/** What someone made in a Short, apart from what every Short has: for a start and a Cast change. */
import type { DayToolCache } from '../play/settings';
import { daySlotDefaultLabel, normalizeDaySlots, normalizeDaySlotStills } from './planner';

/** What a moment has without anyone making it. */
const EMPTY_SLOT_KEYS = ['id', 'label', 'timeOfDay', 'wardrobeAuto', 'sceneHintsDay'];

/** What was made in a Short (read whole). Empty moments, defaults and `shortLinkedFor` are not. */
export function madeIn(day: Partial<DayToolCache>): unknown[] {
  const slots = normalizeDaySlots(day.slots, day.dayLength).filter(
    ({ wardrobeId, ...slot }) =>
      (wardrobeId && !slot.wardrobeAuto) ||
      ![slot.id, slot.timeOfDay ?? slot.id].map(daySlotDefaultLabel).includes(slot.label) ||
      Object.entries(slot).some(([key, value]) => value && !EMPTY_SLOT_KEYS.includes(key))
  );
  const stills = normalizeDaySlotStills(day.stills).filter(
    still => Object.values(still).filter(Boolean).length > 1
  );
  const rest = [day.shortLink?.scriptId, day.dayEvent, day.dayThread];
  return [...slots, ...stills, ...rest.filter(Boolean)];
}
