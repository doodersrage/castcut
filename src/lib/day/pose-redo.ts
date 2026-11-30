/**
 * Day "Check poses" (pure; stored as `redoPoseMisses`): each landed still's pose is checked
 * (DWPose vs its pose guide). A miss is advisory — recorded and shown, not redone — unless the
 * player opted into "Redo a pose miss" (`poseMissRedo`, FINISHING_PLAN Phase 4: 44% right on the
 * reviewed T5 set, under the 70% bar for a check that rerolls). Then the slot is queued once
 * more with the pose spelled out — the same nudge Auto-review
 * sends on a pose reroll (POSE_MISMATCH_NUDGE, which also turns on the pose cue line). Once per
 * take: the redo's own take is never redone, so it can't loop; a take queued later by hand gets
 * its own one redo.
 *
 * A take that looks drawn or computer-made (the realism rating, still-realism.ts) is redone the
 * the same way, once (a new seed) — "Redone — looked computer-made" on the card.
 */

import { DEFAULT_MIN_POSE_MATCH, POSE_MISS_MAY_ACT } from '@/lib/pose/score';
import { GROUND_SIT_REDO_MARK, GROUND_SIT_REDOING_MARK } from '@/lib/pose/ground-sit-words';
import { REALISM_REDO_MARK, REALISM_REDOING_MARK } from '@/lib/still/realism';

/**
 * What a redo was for. `ground-sit`: a pose miss where she sat on the ground for a crouch or an
 * off-balance guide — redone words-only, without the pose map (ground-sit-redo.ts).
 */
export type PoseRedoReason = 'pose' | 'realism' | 'ground-sit';

export type PoseRedoEntry = {
  /** The take whose pose missed and was queued again. */
  missedTake: string;
  /** The take that redo produced — unset while it renders. */
  redoTake?: string;
  /** What the redo was for (unset = the pose). */
  reason?: PoseRedoReason;
};

/** Per slot: the last pose redo. */
export type PoseRedoLedger = Record<string, PoseRedoEntry>;

export type PoseRedoSkip =
  /** The switch is off. */
  | 'off'
  /** Auto-review is on: it checks the pose itself and rerolls misses. */
  | 'auto-review'
  /** No take to tell apart (no prompt id or image). */
  | 'no-take'
  /** This take was already redone. */
  | 'same-take'
  /** This take is the redo — never redone again. */
  | 'redo-take'
  /** The pose wasn't checked (no guide, or no DWPose). */
  | 'no-check'
  /** The pose matched its guide. */
  | 'matched'
  /** The pose missed, and a pose miss is advisory (not redone without the opt-in). */
  | 'advisory';

export type PoseRedoDecision =
  { redo: true; reason: PoseRedoReason } | { redo: false; skip: PoseRedoSkip };

/** The id of a still's take: its prompt id, else its image. */
export function poseRedoTakeId(
  still: { promptId?: string; imageUrl?: string } | null | undefined
): string {
  return still?.promptId?.trim() || still?.imageUrl?.trim() || '';
}

/**
 * Record a slot's newly landed take as its pending redo's result (the first take after the
 * miss). Returns the same ledger when nothing changes.
 */
export function notePoseRedoTake(
  ledger: PoseRedoLedger,
  slotId: string,
  take: string
): PoseRedoLedger {
  const entry = ledger[slotId];
  if (!entry || entry.redoTake || !take || take === entry.missedTake) {
    return ledger;
  }
  return { ...ledger, [slotId]: { ...entry, redoTake: take } };
}

/**
 * Is "Redo a pose miss" in effect? The player's saved choice, but only while pose misses may act
 * at all ({@link POSE_MISS_MAY_ACT}). The choice itself is left as saved.
 */
export function poseMissRedoInEffect(
  saved: boolean | undefined,
  missesMayAct = POSE_MISS_MAY_ACT
): boolean {
  return missesMayAct && saved === true;
}

/**
 * Whether a pose check missed: its score under the bar. What a take records, whether or not it
 * is redone — M6 D12: the check stored "will redo" instead, so a miss once the redo was used up
 * (the redo itself), or with redos off, read as a pass in the findings and the engine stats.
 */
export function poseCheckMissed(
  score: number | null | undefined,
  minPoseMatch: number = DEFAULT_MIN_POSE_MATCH
): boolean {
  return typeof score === 'number' && Number.isFinite(score) && score < minPoseMatch;
}

/** Should this still be queued again for its pose? (Call after {@link notePoseRedoTake}.) */
export function poseRedoDecision(input: {
  enabled: boolean;
  /** A pose miss is redone (the player's opt-in); without it only the look is. */
  redoPose?: boolean;
  autoReview: boolean;
  slotId: string;
  take: string;
  /** The pose check's match (0–1); null when no check ran. */
  poseScore: number | null | undefined;
  minPoseMatch?: number;
  /** The take looked drawn or computer-made (the realism rating). */
  realismMiss?: boolean;
  ledger: PoseRedoLedger;
}): PoseRedoDecision {
  if (!input.enabled) return { redo: false, skip: 'off' };
  if (input.autoReview) return { redo: false, skip: 'auto-review' };
  const take = input.take.trim();
  if (!take) return { redo: false, skip: 'no-take' };
  const entry = input.ledger[input.slotId];
  if (entry?.missedTake === take) return { redo: false, skip: 'same-take' };
  // A redo still rendering: whatever lands next is its result.
  if (entry && (!entry.redoTake || entry.redoTake === take)) {
    return { redo: false, skip: 'redo-take' };
  }
  const score = input.poseScore;
  const checked = typeof score === 'number' && Number.isFinite(score);
  const poseMissed = poseCheckMissed(score, input.minPoseMatch);
  // A pose miss outranks the look: its redo spells the pose out (and is a new take anyway).
  if (poseMissed && input.redoPose === true) return { redo: true, reason: 'pose' };
  if (input.realismMiss === true) return { redo: true, reason: 'realism' };
  if (poseMissed) return { redo: false, skip: 'advisory' };
  return { redo: false, skip: checked ? 'matched' : 'no-check' };
}

/** The slot card's mark: the redo rendering, or the take it produced. */
export function poseRedoMark(ledger: PoseRedoLedger, slotId: string, take: string): string | null {
  const entry = ledger[slotId];
  if (!entry || !take) return null;
  const realism = entry.reason === 'realism';
  const groundSit = entry.reason === 'ground-sit';
  if (!entry.redoTake) {
    return realism
      ? REALISM_REDOING_MARK
      : groundSit
        ? GROUND_SIT_REDOING_MARK
        : 'Redoing for the pose…';
  }
  if (entry.redoTake !== take) return null;
  return realism ? REALISM_REDO_MARK : groundSit ? GROUND_SIT_REDO_MARK : 'Redone for the pose';
}
