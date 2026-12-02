/**
 * Slip and roll trims for the Cut room's timeline. Pure.
 *
 * - **Slip**: a clip keeps its length and its place in the cut; the part of the clip that plays
 *   moves (its in and out points together), within the clip's own start and end.
 * - **Roll**: a cut point between two shots moves; the shot before ends later (or sooner) by as
 *   much as the shot after starts later (or sooner). The film's length is unchanged, so the music
 *   stays in sync.
 *
 * Clip trims are kept to the hundredth of a second (clip/trim.ts) and a still's hold to the tenth
 * (cut-plan.ts), so the arithmetic is done in whole hundredths and a roll moves in steps both
 * sides can hold exactly: the two lengths always change by the same amount.
 *
 * A continuous take's join (media/kind.ts chainIn / chainOut) stays frame-exact: a roll or slip
 * that would move it is refused, with the reason.
 */

import { MIN_CLIP_TRIM_SEC } from '../clip/trim';
import { MAX_STILL_HOLD_SEC, MIN_STILL_HOLD_SEC } from '../media/kind';
import type { CutShotEdit } from './cut-plan';

/** One shot on the timeline, as slip and roll read it. */
export type CutTrimShot = {
  key: string;
  kind: 'still' | 'clip';
  /** A clip's in point in its file (seconds). */
  fromSec: number;
  /** How long it runs in the cut (seconds). */
  durSec: number;
  /** File seconds per cut second (a sped-up / slowed clip); 1 as shot. */
  speed?: number;
  /** The clip's full length (seconds); null when not known. */
  clipSec?: number | null;
  /** It ends on the frame the next shot starts on (a continuous take). */
  chainOut?: boolean;
  /** It starts on the frame the shot before ended on (a continuous take). */
  chainIn?: boolean;
};

export type CutTrimResult =
  | {
      ok: true;
      /** What moved: cut seconds for a roll, file seconds for a slip (0: nothing). */
      deltaSec: number;
      /** The edits to make, together (one Undo step). */
      patches: Array<{ key: string; patch: CutShotEdit }>;
    }
  | { ok: false; reason: string };

const centis = (sec: number) => Math.round(sec * 100);
const seconds = (value: number) => Math.round(value) / 100;

/**
 * The smallest roll step (in hundredths of a cut second) that every side holds exactly: a still's
 * hold moves in tenths; a clip at speed s needs step × s to be whole hundredths.
 */
export function cutRollStepCentis(
  shots: ReadonlyArray<Pick<CutTrimShot, 'kind' | 'speed'>>
): number {
  for (let step = 1; step <= 10; step++) {
    const fits = shots.every(shot => {
      if (shot.kind === 'still') return step % 10 === 0;
      const scaled = step * (shot.speed ?? 1);
      return Math.abs(scaled - Math.round(scaled)) < 1e-6;
    });
    if (fits) return step;
  }
  return 10;
}

/** Why a cut point can't be rolled ('' when it can). */
export function cutRollBlocked(before: CutTrimShot, after: CutTrimShot): string {
  if (before.chainOut || after.chainIn) {
    return 'This cut is a continuous take’s join: the shot before ends on the frame the next one starts on, so it stays where it is.';
  }
  return '';
}

/**
 * Why a clip's edge can't be trimmed ('' when it can): a continuous take's out point (chainOut)
 * and the next clip's in point (chainIn) are the frame-exact join, so neither edge moves.
 */
export function cutTrimBlocked(
  shot: Pick<CutTrimShot, 'chainIn' | 'chainOut'>,
  edge: 'start' | 'end'
): string {
  if (edge === 'end' && shot.chainOut) {
    return 'This clip’s end is a continuous take’s join: the next shot starts on its last frame, so its end stays where it is.';
  }
  if (edge === 'start' && shot.chainIn) {
    return 'This clip’s start is a continuous take’s join: it starts on the frame the shot before ended on, so its start stays where it is.';
  }
  return '';
}

/** Why a shot can't be slipped ('' when it can). */
export function cutSlipBlocked(shot: CutTrimShot): string {
  if (shot.kind !== 'clip')
    return 'Only a clip can be slipped — a still has nothing before or after to show.';
  if (shot.chainIn || shot.chainOut) {
    return 'This clip is part of a continuous take: its join with the next shot stays frame-exact, so it can’t be slipped.';
  }
  if (!(typeof shot.clipSec === 'number' && shot.clipSec > 0)) {
    return 'This clip’s length isn’t known yet, so it can’t be slipped.';
  }
  return '';
}

/**
 * The cut seconds a cut point can roll: [min, max] (min ≤ 0 ≤ max). `holdsLocked`: Fit to the
 * music sets the stills' holds, so a still's side can't move.
 */
export function cutRollRange(
  before: CutTrimShot,
  after: CutTrimShot,
  holdsLocked = false
): { min: number; max: number } {
  let min = -Infinity;
  let max = Infinity;
  const minClip = centis(MIN_CLIP_TRIM_SEC);
  // The shot before: its out point moves by d (a clip: d × speed in its file).
  if (before.kind === 'still') {
    if (holdsLocked) return { min: 0, max: 0 };
    min = Math.max(min, centis(MIN_STILL_HOLD_SEC) - centis(before.durSec));
    max = Math.min(max, centis(MAX_STILL_HOLD_SEC) - centis(before.durSec));
  } else {
    const speed = before.speed ?? 1;
    const start = centis(before.fromSec);
    const end = start + centis(before.durSec * speed);
    min = Math.max(min, (start + minClip - end) / speed);
    // An unknown length: the clip can be shortened, not run on.
    const full =
      typeof before.clipSec === 'number' && before.clipSec > 0 ? centis(before.clipSec) : end;
    max = Math.min(max, (full - end) / speed);
  }
  // The shot after: its in point moves by d (its length by −d).
  if (after.kind === 'still') {
    if (holdsLocked) return { min: 0, max: 0 };
    min = Math.max(min, centis(after.durSec) - centis(MAX_STILL_HOLD_SEC));
    max = Math.min(max, centis(after.durSec) - centis(MIN_STILL_HOLD_SEC));
  } else {
    const speed = after.speed ?? 1;
    const start = centis(after.fromSec);
    const end = start + centis(after.durSec * speed);
    min = Math.max(min, -start / speed);
    max = Math.min(max, (end - minClip - start) / speed);
  }
  return { min: Math.min(0, min) / 100 || 0, max: Math.max(0, max) / 100 };
}

/**
 * Roll the cut point between `before` and `after` by `deltaSec` (cut seconds; + later): held
 * within what both shots allow, in steps both can hold exactly.
 */
export function rollCutPoint(
  before: CutTrimShot,
  after: CutTrimShot,
  deltaSec: number,
  options: { holdsLocked?: boolean } = {}
): CutTrimResult {
  const blocked = cutRollBlocked(before, after);
  if (blocked) return { ok: false, reason: blocked };
  if (options.holdsLocked && (before.kind === 'still' || after.kind === 'still')) {
    return {
      ok: false,
      reason: 'Fit to the music sets the stills’ holds, so a cut next to a still can’t be rolled.',
    };
  }
  const range = cutRollRange(before, after);
  const step = cutRollStepCentis([before, after]);
  const wanted = Math.max(range.min, Math.min(range.max, deltaSec));
  // In whole steps, toward zero, so the range is never passed.
  const steps = Math.trunc(Math.round(wanted * 100 * 1e6) / 1e6 / step);
  const d = steps * step;
  if (d === 0) return { ok: true, deltaSec: 0, patches: [] };
  return {
    ok: true,
    deltaSec: d / 100,
    patches: [
      { key: before.key, patch: outPatch(before, d) },
      { key: after.key, patch: inPatch(after, d) },
    ],
  };
}

function outPatch(shot: CutTrimShot, d: number): CutShotEdit {
  if (shot.kind === 'still') return { holdSec: seconds(centis(shot.durSec) + d) };
  const speed = shot.speed ?? 1;
  const end = centis(shot.fromSec) + centis(shot.durSec * speed) + Math.round(d * speed);
  return { trimEndSec: seconds(end) };
}

function inPatch(shot: CutTrimShot, d: number): CutShotEdit {
  if (shot.kind === 'still') return { holdSec: seconds(centis(shot.durSec) - d) };
  const start = centis(shot.fromSec) + Math.round(d * (shot.speed ?? 1));
  return { trimStartSec: start > 0 ? seconds(start) : undefined };
}

/** The file seconds a clip can slip: [min, max] (min ≤ 0 ≤ max; + plays later in the clip). */
export function cutSlipRange(shot: CutTrimShot): { min: number; max: number } {
  if (cutSlipBlocked(shot)) return { min: 0, max: 0 };
  const start = centis(shot.fromSec);
  const length = centis(shot.durSec * (shot.speed ?? 1));
  const full = centis(shot.clipSec!);
  // `|| 0`: no −0.
  return { min: Math.min(0, -start) / 100 || 0, max: Math.max(0, full - length - start) / 100 };
}

/**
 * Slip a clip by `deltaSec` file seconds (+: a later part of the clip plays): its in and out
 * points move together, within the clip's start and end. Its length and place don't change.
 */
export function slipCutClip(shot: CutTrimShot, deltaSec: number): CutTrimResult {
  const blocked = cutSlipBlocked(shot);
  if (blocked) return { ok: false, reason: blocked };
  const range = cutSlipRange(shot);
  const d = centis(Math.max(range.min, Math.min(range.max, deltaSec)));
  if (d === 0) return { ok: true, deltaSec: 0, patches: [] };
  const start = centis(shot.fromSec) + d;
  const end = start + centis(shot.durSec * (shot.speed ?? 1));
  return {
    ok: true,
    deltaSec: d / 100,
    patches: [
      {
        key: shot.key,
        // Both points written: an end left unset would fall back to the source's own trim.
        patch: { trimStartSec: start > 0 ? seconds(start) : undefined, trimEndSec: seconds(end) },
      },
    ],
  };
}
