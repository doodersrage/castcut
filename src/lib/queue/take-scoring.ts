/**
 * Which take to show: when a Story beat or Day slot has several stills, prefer the one whose
 * checks came out clearly better — not just the newest. The pose score counts only while
 * POSE_MISS_MAY_ACT (pose/score.ts) is on; every function here takes it as `missesMayAct`.
 *
 * Pure; no browser or ComfyUI.
 */

import { POSE_MISS_MAY_ACT } from '../pose/score';

export type TakeScores = {
  /** Pose match 0–1, when measured. */
  pose?: number | null;
  /** Face similarity 0–1, when measured (solo stills). */
  face?: number | null;
  /** Vision review overall 1–5 (Day Auto-review), when reviewed. */
  overall?: number | null;
  /** An extra person or a computer-made look: a miss whatever the pose scored. Unset = not checked. */
  wrong?: boolean | null;
};

export type TakeThresholds = { minPose: number; minFace: number };

/** A pose-score lead this large counts as clearly better even with the same misses. */
export const BETTER_TAKE_POSE_MARGIN = 0.15;

function poseOf(take: TakeScores): number | null {
  return take.wrong ? 0 : (take.pose ?? null);
}

function measured(take: TakeScores): boolean {
  return poseOf(take) != null || take.face != null;
}

/**
 * Each take's misses. With pose misses ignored, a check counts only when both takes have it: a
 * face never measured must not beat one that missed.
 */
function missPair(
  a: TakeScores,
  b: TakeScores,
  thresholds: TakeThresholds,
  missesMayAct: boolean
): [number, number] {
  const faceMiss = (take: TakeScores) =>
    take.face != null && take.face < thresholds.minFace ? 1 : 0;
  if (missesMayAct) {
    const count = (take: TakeScores) => {
      const pose = poseOf(take);
      return (pose != null && pose < thresholds.minPose ? 1 : 0) + faceMiss(take);
    };
    return [count(a), count(b)];
  }
  const bothFaces = a.face != null && b.face != null;
  const bothWrong = a.wrong != null && b.wrong != null;
  const count = (take: TakeScores) =>
    (bothWrong && take.wrong ? 1 : 0) + (bothFaces ? faceMiss(take) : 0);
  return [count(a), count(b)];
}

/** True when `a` is clearly better than `b` (never on a vision score that is worse). */
export function isClearlyBetterTake(
  a: TakeScores,
  b: TakeScores,
  thresholds: TakeThresholds,
  missesMayAct = POSE_MISS_MAY_ACT
): boolean {
  if (!measured(a) || !measured(b)) return false;
  if (a.overall != null && b.overall != null && a.overall < b.overall) return false;
  const [missA, missB] = missPair(a, b, thresholds, missesMayAct);
  if (missA !== missB) return missA < missB;
  return missesMayAct && (poseOf(a) ?? 0) - (poseOf(b) ?? 0) >= BETTER_TAKE_POSE_MARGIN;
}

/**
 * Index of a take clearly better than the current one (the best such take), or null to keep
 * the current take. Unmeasured takes never win or lose.
 */
export function betterTakeIndex(
  takes: TakeScores[],
  currentIndex: number,
  thresholds: TakeThresholds,
  missesMayAct = POSE_MISS_MAY_ACT
): number | null {
  const current = takes[currentIndex];
  if (!current) return null;
  // Between equals: the closer pose or, with pose misses ignored, the better review.
  const tieScore = (take: TakeScores) => (missesMayAct ? poseOf(take) : take.overall) ?? 0;
  let best: number | null = null;
  takes.forEach((take, index) => {
    if (index === currentIndex || !isClearlyBetterTake(take, current, thresholds, missesMayAct)) {
      return;
    }
    if (best === null || isClearlyBetterTake(take, takes[best]!, thresholds, missesMayAct)) {
      best = index;
      return;
    }
    const [missTake, missBest] = missPair(take, takes[best]!, thresholds, missesMayAct);
    if (missTake === missBest && tieScore(take) > tieScore(takes[best]!)) {
      best = index;
    }
  });
  return best;
}
