/**
 * Outfit's one main action (owner's item 4, "one main action per screen", 2026-12-11): the one
 * button drawn solid. No plate yet: Upload plate. Then Try it on — Keep on a try-on and Skip kit
 * are never solid. Once an outfit is kept and Short is the way on (Continue to Short, as before
 * this change), that is the pick. While a try-on is queued or rendering, none is solid: Outfit
 * has no button that opens a render's progress. Pure.
 */
export type OutfitMainAction = 'upload-plate' | 'try-on' | 'continue-day';

export function outfitMainAction(input: {
  hasPlate: boolean;
  /** A try-on being queued, or one rendering (pendingTryOn). */
  busy: boolean;
  /** Continue to Short is shown (an outfit kept, no soft-advance countdown). */
  continueDay: boolean;
}): OutfitMainAction | null {
  if (input.busy) return null;
  if (!input.hasPlate) return 'upload-plate';
  return input.continueDay ? 'continue-day' : 'try-on';
}
