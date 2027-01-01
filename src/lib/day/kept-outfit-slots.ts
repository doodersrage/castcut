import type { LookPack } from '../look/pack';
import { applyLookPackToDaySlots } from '../look/pack';
import type { DayToolCache } from '../play/settings';
import {
  dayMoodFlavor,
  ensureDaySlotsMatchMood,
  withHiddenDaySlots,
  type DaySlot,
} from './planner';

/**
 * The Short's moments after an outfit is kept on Outfit: the shown ones (`handed`, wearing it) fit
 * the mood; the ones it hides stay as they are stored (`board`), their outfit too.
 */
export function keptOutfitSlots(board: DayToolCache, handed: DaySlot[], pack: LookPack): DaySlot[] {
  const { slots } = ensureDaySlotsMatchMood(
    applyLookPackToDaySlots(handed, pack, { wardrobe: false }),
    {
      dayMood: dayMoodFlavor(board),
      intimateMix: board.intimateMix,
      allowCompanions: board.allowCompanions === true,
      dayLength: board.dayLength,
    }
  );
  return withHiddenDaySlots(slots, board.slots);
}
