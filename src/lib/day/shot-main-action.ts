/**
 * Shot's one main action (owner's item 4, "one main action per screen", 2026-12-11): the one
 * button drawn solid, picked by the shot's state, as Short does. Every other button on Shot is
 * secondary, quiet or ghost.
 * - No shot open: New shot.
 * - No kept take: the render button (Queue a take / Another take).
 * - A kept take, no clip, on a shot that should move: Animate.
 * - A kept take whose clip is done (or a shot that stays still): Next shot; on the last shot,
 *   Cut.
 * - While a take, a clip or a media tool is running: none (Shot has no button that opens a
 *   render's progress; the jobs tray does that).
 * A destructive action is never the pick. Pure.
 */
export type ShotMainAction = 'new-shot' | 'take' | 'animate' | 'next-shot' | 'cut';

export type ShotMainActionInput = {
  /** A shot is open. */
  hasShot: boolean;
  /** A take rendering or at its check, a clip rendering, Continue shot or a media tool running. */
  busy: boolean;
  /** The shot has a kept take. */
  kept: boolean;
  /** The kept take has its clip. */
  clipDone: boolean;
  /** The shot is a clip shot, not a still (see {@link shotShouldMove}). */
  shouldMove: boolean;
  /** There is a shot after it ({@link nextShotOf} in shot-neighbours.ts). */
  hasNextShot: boolean;
};

export function shotMainAction(input: ShotMainActionInput): ShotMainAction | null {
  if (input.busy) return null;
  if (!input.hasShot) return 'new-shot';
  if (!input.kept) return 'take';
  if (input.shouldMove && !input.clipDone) return 'animate';
  return input.hasNextShot ? 'next-shot' : 'cut';
}

/**
 * A shot that should move: every shot but a place-only one (the empty place, a script's "Rain
 * streaks down the window"), which a run never animates either (scene-run.ts keptTakeNeedsClip).
 */
export function shotShouldMove(slot: { placeOnly?: boolean } | undefined): boolean {
  return slot?.placeOnly !== true;
}

/** A Shot still's clip is queued or running (DaySlotStill.clipStatus). */
export function shotClipRendering(still: { clipStatus?: string } | undefined): boolean {
  return still?.clipStatus === 'queued' || still?.clipStatus === 'running';
}
