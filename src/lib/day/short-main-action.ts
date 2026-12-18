/**
 * Short's one main action (owner's item 4, "one main action per screen", 2026-12-11): the one
 * button drawn solid on Short, desk and phone, picked by the short's state. Every other button on
 * Short is secondary, quiet or ghost.
 * Stills first (owner's choice B, 2026-12-13, replacing the 11 Dec wording):
 * - No still yet: Quick stills.
 * - Some moments still without a still: Quick stills for the rest, whatever the clips. Animate
 *   all stays shown, outlined (secondary).
 * - Every moment has its still, not every still its clip: Animate all.
 * - Ready to cut (every moment has its still and every still its clip, or the stills are all in
 *   and Animate can't run): Open Cut →.
 * - Right after the first cut, the first-cut card's own button (Save film to Cast, or Watch on
 *   Cast): Open Cut and Animate all are hidden then.
 * - A short's run that is here but waiting (prepared or paused): its Start / Resume.
 * - While a still or a clip renders, Short queues, a run renders, the film is cut, or a voice or
 *   a media tool runs: none. Short's ways to a run's progress ("The run on Script →") are text
 *   links, not buttons.
 * A destructive action is never the pick. Pure.
 */
export type ShortMainAction =
  'quick-stills' | 'animate-all' | 'open-cut' | 'first-cut' | 'run-start';

export type ShortMainActionInput = {
  /** Something is going: see {@link shortRenderBusy} for the stills' part. */
  busy: boolean;
  /** The first-cut card is shown. */
  firstCut?: boolean;
  /** A short's run is here, not rendering, waiting for Start or Resume. */
  runWaiting?: boolean;
  /** Stills done. */
  stills: number;
  /** Moments on the board. */
  slotTotal: number;
  /** Stills with their clip done. */
  clips: number;
  /** Animate all is offered and can run (not missing ComfyUI's clip files). */
  canAnimate: boolean;
};

export function shortMainAction(input: ShortMainActionInput): ShortMainAction | null {
  if (input.busy) return null;
  if (input.firstCut) return 'first-cut';
  if (input.runWaiting) return 'run-start';
  if (input.stills <= 0 || input.stills < input.slotTotal) return 'quick-stills';
  if (input.clips >= input.stills || !input.canAnimate) return 'open-cut';
  return 'animate-all';
}

const live = (status: string | undefined) => status === 'queued' || status === 'running';

/** A Short still or its clip is queued or rendering (DaySlotStill status / clipStatus). */
export function shortRenderBusy(
  stills: readonly { status?: string; clipStatus?: string }[] | undefined
): boolean {
  return (stills ?? []).some(still => live(still.status) || live(still.clipStatus));
}

/**
 * A short's run on Short (DayShort's `runHere`): waiting while it is prepared or paused (its Start
 * / Resume is the one to press), else going — rendering, handed to ComfyUI, or its cut pending.
 */
export function shortRunPart(input: { runHere: boolean; state?: string | null }): {
  busy: boolean;
  waiting: boolean;
} {
  if (!input.runHere) return { busy: false, waiting: false };
  const waiting = input.state === 'prepared' || input.state === 'paused';
  return { busy: !waiting, waiting };
}
