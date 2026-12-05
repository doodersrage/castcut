/**
 * A join where the next clip was made from a frame of the clip before (a continuous take, a Cut
 * bridge, a Continue): the frame, by its index in that clip and the clip's frame rate. The clip
 * before is cut by the index — it ends on exactly that frame, with nothing after it — and the
 * next clip's first frame (a copy of the same picture) is left out with its 1/24 s of sound, so
 * the picture shows once and time runs straight on (the user's call, 2026-12-05).
 *
 * Joins saved before the index was kept (a continuous take's `atSec` alone, a bridge or Continue
 * without one) stay as they were: the shot before is cut by its time, or not at all, and the next
 * clip plays from its first frame. Pure.
 */

import { FILM_FPS } from '../video/film-fps';

/** The frame a join is made on: its index (0 is the clip's first frame) and the clip's frame rate. */
export type JoinFrame = { frame: number; fps: number };

/** The frame index and rate as stored, or undefined when either is missing or unreadable. */
export function normalizeJoinFrame(frame: unknown, fps: unknown): JoinFrame | undefined {
  if (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0 || frame > 100_000) {
    return undefined;
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps < 1 || fps > 240) return undefined;
  return { frame, fps: Math.round(fps * 1000) / 1000 };
}

/**
 * Where the clip before is cut (seconds of that clip): at the end of the join frame, so it is the
 * last frame played. Rounded down to the microsecond: the next frame starts exactly here, and a
 * cut rounded up would keep it.
 */
export function joinFrameEndSec(join: JoinFrame): number {
  return Math.floor(((join.frame + 1) / join.fps) * 1e6) / 1e6;
}

/**
 * What the next clip leaves out from its start: its first frame, the copy of the join frame, and
 * the sound under it (a film frame, 1/24 s). Rounded down so its second frame stays.
 */
export const JOIN_NEXT_DROP_SEC = Math.floor((1 / FILM_FPS) * 1e6) / 1e6;
