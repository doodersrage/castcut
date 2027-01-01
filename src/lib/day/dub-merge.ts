import type { DaySlot } from './planner';

/**
 * Apply finished Dub translations onto the latest Short moments (#862):
 * - Moments not in `changed` stay untouched (including edits typed while Dub ran).
 * - On a dubbed moment, non-line fields keep their latest values, and lines keep their latest
 *   values if the user edited `line` or `replyLine` while Dub was running.
 */
export function mergeDubbedSlots(
  current: readonly DaySlot[],
  spoken: readonly DaySlot[],
  changed: readonly DaySlot[]
): DaySlot[] {
  const byId = new Map(changed.map(slot => [slot.id, slot]));
  const wasById = new Map(spoken.map(slot => [slot.id, slot]));
  return current.map(slot => {
    const dubbed = byId.get(slot.id);
    const was = wasById.get(slot.id);
    if (!dubbed || !was) return slot;
    if (slot.line !== was.line || slot.replyLine !== was.replyLine) return slot;
    return {
      ...slot,
      line: dubbed.line,
      replyLine: dubbed.replyLine,
      lineLanguage: dubbed.lineLanguage,
      lineOriginal: dubbed.lineOriginal,
      replyOriginal: dubbed.replyOriginal,
    };
  });
}
