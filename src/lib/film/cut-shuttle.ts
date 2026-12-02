/**
 * J / K / L shuttle for the Cut room's monitor. L plays forward, and again 2×, then 4×; J the same
 * in reverse; K stops. Pure: the speeds and where the playhead is after a while.
 */

/** The shuttle's speeds, in order: each press of the same key goes one faster. */
export const CUT_SHUTTLE_SPEEDS = [1, 2, 4] as const;

export type CutShuttle = { dir: 1 | -1; speed: number };

/**
 * The shuttle after J (−1) or L (+1): the same way while running goes one faster (held at the
 * top); the other way, or from a stop, starts at 1×.
 */
export function nextCutShuttle(now: CutShuttle | null, dir: 1 | -1): CutShuttle {
  if (!now || now.dir !== dir) return { dir, speed: CUT_SHUTTLE_SPEEDS[0] };
  const at = CUT_SHUTTLE_SPEEDS.findIndex(speed => speed >= now.speed);
  const next = CUT_SHUTTLE_SPEEDS[Math.min(CUT_SHUTTLE_SPEEDS.length - 1, at + 1)];
  return { dir, speed: next ?? CUT_SHUTTLE_SPEEDS[CUT_SHUTTLE_SPEEDS.length - 1] };
}

/**
 * Where the playhead is `elapsedSec` after the clock started at `from`, at `rate` one way or the
 * other. A loop wraps (forward past its end to its start; in reverse past its start to its end);
 * otherwise the film's end (forward) or start (reverse) stops it.
 */
export function cutShuttleTimeAt(input: {
  from: number;
  elapsedSec: number;
  rate: number;
  dir: 1 | -1;
  totalSec: number;
  loop: { from: number; to: number } | null;
}): { t: number; wrapped: boolean; ended: boolean } {
  const { from, elapsedSec, rate, dir, totalSec, loop } = input;
  const t = from + elapsedSec * rate * dir;
  if (dir > 0) {
    if (loop && t >= loop.to) return { t: loop.from, wrapped: true, ended: false };
    if (t >= totalSec) return { t: totalSec, wrapped: false, ended: true };
    return { t, wrapped: false, ended: false };
  }
  // A frame short of the loop's end: at its end exactly, forward play would wrap straight away.
  if (loop && t <= loop.from) {
    return { t: Math.max(loop.from, loop.to - 0.001), wrapped: true, ended: false };
  }
  if (t <= 0) return { t: 0, wrapped: false, ended: true };
  return { t, wrapped: false, ended: false };
}
