/**
 * The checks measured on the reviewed sets (FINISHING_PLAN Phase 4): each set's takes as their
 * checks recorded them (docs/consistency/*-set.json) and the reviewer's labels (*-labels.json),
 * read back through the same findings code the app uses (checkQuality, ruleMisses). Run with the
 * unit tests, so a change to a check's rule shows in its numbers. Pure.
 *
 * The bar, from FINISHING_PLAN Phase 4: under 10% of rejected takes have no finding, and any
 * check that triggers a reroll is at least 70% precise — or it only advises.
 */
import type { ComfyGalleryEntry, GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import { DEFAULT_MIN_POSE_MATCH } from '../pose/score';
import {
  checkQuality,
  ruleMisses,
  type CheckQualityRow,
  type RuleMissRow,
  type WrongReason,
} from './check-quality';
import type { FindingDecision } from './finding-decisions';
import { findingsForGalleryEntry, type ContinuityRule } from './findings';
import type { ReviewCheck, ReviewCheckState, ReviewReason } from './review-set';

/** A take as a reviewed set keeps it. */
export type ReviewedTake = {
  promptId: string;
  checked?: boolean;
  pose?: number | null;
  poseMiss?: boolean;
  face?: number | null;
  faceMiss?: boolean;
  autoReview?: { outfitMiss?: string; placeMiss?: string; gestureMiss?: string };
  /** The other checks' misses (review sets built by review-set.ts, #111). */
  misses?: {
    roomMiss?: string;
    marksMissing?: string;
    realismMiss?: string;
    anatomyMiss?: boolean;
  };
  /**
   * Every check's state (review-set.ts). A rejected take no check flagged where one of them
   * `could-not-check` is counted apart, never as a findless reject. Absent on T5, V3 and the pose set.
   */
  checks?: Partial<Record<ReviewCheck, ReviewCheckState>>;
};

/** A set's labels: each finding right or wrong, the takes rejected and why. */
export type ReviewedLabels = {
  findings: { id: string; label: 'confirmed' | 'false-positive' }[];
  looksWrong?: string[];
  /** Sets labelled on the review sheet (#111) add `colour` and `hands` (review-set.ts). */
  wrongBecause?: Record<string, ReviewReason[]>;
};

/** A sheet reason as the app's: colour is part of the outfit check's question; hands has no check. */
function appReason(reason: ReviewReason): WrongReason | null {
  if (reason === 'colour') return 'outfit';
  if (reason === 'hands') return null;
  return reason;
}

/**
 * What each still rule does on a miss today: `rerolls` when it redoes, rerolls or counts as a run
 * miss to render again; `advises` when it only flags. Pose match (and the gesture question folded
 * into it) advises since 2026-11-14: 44% right on T5.
 */
export const RULE_ACTION: Partial<Record<ContinuityRule, 'rerolls' | 'advises'>> = {
  'face-miss': 'rerolls',
  'pose-miss': 'advises',
  'outfit-miss': 'rerolls',
  'place-miss': 'rerolls',
  // 12 of 16 on s19's finals, one reviewer (still/room.ts): advisory.
  'room-miss': 'advises',
  'anatomy-miss': 'advises',
  'marks-missing': 'rerolls',
  'realism-miss': 'rerolls',
};

export const PRECISION_BAR = 0.7;
/** Fewer decided findings than this say too little to hold a check to the bar. */
export const PRECISION_MIN_DECIDED = 10;
export const NO_FINDING_BAR = 0.1;

/** A reviewed take as the Gallery entry its checks would have left. */
export function reviewedTakeEntry(
  take: ReviewedTake
): Pick<ComfyGalleryEntry, 'promptId' | 'playChecks'> {
  if (take.checked === false) return { promptId: take.promptId };
  const review = take.autoReview ?? {};
  const pose = typeof take.pose === 'number' ? take.pose : undefined;
  const checks: GalleryPlayChecks = {
    at: 0,
    ...(pose !== undefined
      ? { pose, poseMiss: pose < DEFAULT_MIN_POSE_MATCH }
      : take.poseMiss
        ? { poseMiss: true }
        : {}),
    ...(typeof take.face === 'number' ? { face: take.face } : {}),
    ...(take.faceMiss ? { faceMiss: true } : {}),
    ...(review.outfitMiss?.trim() ? { outfitMiss: review.outfitMiss.trim() } : {}),
    ...(review.placeMiss?.trim() ? { placeMiss: review.placeMiss.trim() } : {}),
    ...(review.gestureMiss?.trim() ? { gestureMiss: review.gestureMiss.trim() } : {}),
    ...(take.misses?.roomMiss?.trim() ? { roomMiss: take.misses.roomMiss.trim() } : {}),
    ...(take.misses?.marksMissing?.trim() ? { marksMissing: take.misses.marksMissing.trim() } : {}),
    ...(take.misses?.realismMiss?.trim() ? { realismMiss: take.misses.realismMiss.trim() } : {}),
    ...(take.misses?.anatomyMiss ? { anatomyMiss: true } : {}),
  };
  return { promptId: take.promptId, playChecks: checks };
}

export type ReviewedRuleRow = Pick<CheckQualityRow, 'rule' | 'found'> & {
  right: number;
  wrong: number;
  /** right / (right + wrong); null with nothing decided. */
  precision: number | null;
};

export type ReviewedSetMeasure = {
  rows: ReviewedRuleRow[];
  /** Takes in the set. */
  takes: number;
  misses: RuleMissRow[];
  /** Takes the reviewer rejected; of them the ones never checked, and checked ones no check flagged. */
  rejected: number;
  rejectedUnchecked: number;
  rejectedNoFinding: number;
  /**
   * Rejected takes no check flagged where a check could not look (review sets with check states):
   * not counted in `rejectedNoFinding` — a check that couldn't run is never read as a pass.
   */
  rejectedCouldNotCheck: number;
  /** Takes rejected for the colour (sheet reason `colour`), and of them those no outfit check flagged. */
  colour: { rejected: number; missedByOutfit: number };
};

/** One reviewed set, measured. Cut-only findings (outfit jumps) come from the labels. */
export function measureReviewedSet(
  takes: readonly ReviewedTake[],
  labels: ReviewedLabels
): ReviewedSetMeasure {
  const entries = takes.map(reviewedTakeEntry);
  const decisions: FindingDecision[] = labels.findings.map(finding => ({
    id: finding.id,
    decision: finding.label === 'confirmed' ? 'accepted' : 'dismissed',
    at: 0,
  }));
  const quality = checkQuality(entries, decisions);
  const rows = quality.rows.map(row => {
    const decided = row.accepted + row.dismissed;
    return {
      rule: row.rule,
      found: row.found,
      right: row.accepted,
      wrong: row.dismissed,
      precision: decided ? row.accepted / decided : null,
    };
  });
  const rejectedIds = new Set([
    ...(labels.looksWrong ?? []),
    ...Object.keys(labels.wrongBecause ?? {}),
  ]);
  const byId = new Map(entries.map(entry => [entry.promptId, entry]));
  let rejected = 0;
  let rejectedUnchecked = 0;
  let rejectedNoFinding = 0;
  let rejectedCouldNotCheck = 0;
  const colour = { rejected: 0, missedByOutfit: 0 };
  const takeById = new Map(takes.map(take => [take.promptId, take]));
  for (const id of rejectedIds) {
    const entry = byId.get(id);
    if (!entry) continue;
    rejected += 1;
    const found = entry.playChecks ? findingsForGalleryEntry(entry) : [];
    if (!entry.playChecks) rejectedUnchecked += 1;
    else if (found.length === 0) {
      const states = Object.values(takeById.get(id)?.checks ?? {});
      if (states.includes('could-not-check')) rejectedCouldNotCheck += 1;
      else rejectedNoFinding += 1;
    }
    if (labels.wrongBecause?.[id]?.includes('colour')) {
      colour.rejected += 1;
      if (!found.some(finding => finding.rule === 'outfit-miss')) colour.missedByOutfit += 1;
    }
  }
  const wrongBecause = Object.fromEntries(
    Object.entries(labels.wrongBecause ?? {}).map(([id, reasons]) => [
      id,
      [
        ...new Set(
          reasons.map(appReason).filter((reason): reason is WrongReason => reason !== null)
        ),
      ],
    ])
  );
  return {
    rows,
    takes: takes.length,
    misses: ruleMisses(entries, wrongBecause),
    rejected,
    rejectedUnchecked,
    rejectedNoFinding,
    rejectedCouldNotCheck,
    colour,
  };
}

/** Rules that reroll, summed over the sets: under the bar with enough decided findings. */
export function rerollRulesUnderBar(
  sets: readonly ReviewedSetMeasure[]
): { rule: ContinuityRule; right: number; decided: number }[] {
  const totals = new Map<ContinuityRule, { right: number; decided: number }>();
  for (const set of sets) {
    for (const row of set.rows) {
      if (RULE_ACTION[row.rule] !== 'rerolls') continue;
      const total = totals.get(row.rule) ?? { right: 0, decided: 0 };
      total.right += row.right;
      total.decided += row.right + row.wrong;
      totals.set(row.rule, total);
    }
  }
  return [...totals]
    .filter(
      ([, total]) =>
        total.decided >= PRECISION_MIN_DECIDED && total.right / total.decided < PRECISION_BAR
    )
    .map(([rule, total]) => ({ rule, ...total }));
}
