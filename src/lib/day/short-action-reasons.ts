/**
 * Why Short's batch buttons can't apply right now (clickable rule line 9, docs/ui-clickables.md):
 * the button stays, greyed, and says what is missing and when it will work, instead of a sentence
 * under it or being hidden. Desk (DayBoardSection) and phone (MobileDayToolSections) share these.
 * Display only: the queue and animate paths keep their own checks.
 */

/** The page's existing sentence for Queue and Animate while ComfyUI is offline. */
export const RENDER_OFFLINE_QUEUE = 'ComfyUI is offline — Queue and Animate wait until it’s back.';
export const RENDER_OFFLINE_QUICK_STILLS =
  'ComfyUI is offline. Quick stills waits until it’s back.';
export const RENDER_OFFLINE_ANIMATE_ALL = 'ComfyUI is offline. Animate all waits until it’s back.';

/** Quick stills: offline, the page's own block (no plate, no Cast…), or the short's run here. */
export function quickStillsReason(input: {
  renderOffline: boolean;
  queueBlockReason?: string | null;
  runHere: boolean;
}): string | null {
  if (input.renderOffline) return RENDER_OFFLINE_QUICK_STILLS;
  const block = input.queueBlockReason?.trim();
  if (block) return block;
  if (input.runHere)
    return 'The short is rendering here. Quick stills waits until its run is done.';
  return null;
}

/** Animate all: needs a finished still without a clip, no cut in progress, and ComfyUI. */
export function animateAllReason(input: {
  stills: number;
  clips: number;
  firstCut: boolean;
  assembling: boolean;
  renderOffline: boolean;
}): string | null {
  if (input.stills <= 0) return 'No stills yet. Animate all works once a still is done.';
  if (input.clips >= input.stills) return 'Every still has its clip.';
  if (input.assembling || input.firstCut) {
    return 'The film is being cut. Animate all waits until it’s done.';
  }
  if (input.renderOffline) return RENDER_OFFLINE_ANIMATE_ALL;
  return null;
}

/** End pose: Re-pose waits for the words (the hook's own sentence). */
export const SAY_THE_POSE = 'Say the pose to end on, e.g. “arms raised”.';
