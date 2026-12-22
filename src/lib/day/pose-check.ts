/**
 * Check poses (stored as `redoPoseMisses`; Auto-review off), shared by the page
 * (useDayPoseMissRedo) and server runs (run-pose-check-server.ts): which takes it looks at, the
 * pose read back against the take's guide with the beat's gesture and a realism rating in one
 * vision call, what goes on the take's checks, and whether it is redone (pose-redo.ts
 * poseRedoDecision) with which nudge. Each caller passes its own pose read and vision calls —
 * the page through the app's routes, the server through the functions behind them — and keeps
 * its own ledger, status lines and queue.
 */
import type { GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import { uncheckedEntry } from '../gallery/play-checks';
import type { LlmFallbackReason } from '../llm/fallback-tally';
import {
  buildPoseMissView,
  gestureMissWords,
  poseLimbFixNudge,
  promptGivesHandsAJob,
  type PoseMissView,
} from '../pose/coaching';
import { gestureFixNudge, type GestureLead } from '../pose/gesture';
import type {
  checkStillPoseVision,
  checkStillRealismAndPlace,
} from '../pose/gesture-vision-client';
import { groundSitRedoFor, judgeWordsOnlyRedo } from '../pose/ground-sit-redo';
import {
  DEFAULT_MIN_POSE_MATCH,
  POSE_MISMATCH_NUDGE,
  guidePostureContradictsWords,
  isCustomPoseKey,
  limbMissWords,
  poseAllowsEitherSeat,
  posturePairWords,
  scorePoseMatch,
  type DetectedPose,
  type PoseDetectResult,
  type PoseMatchResult,
} from '../pose/score';
import type { SharedToolSettings } from '../settings/cache';
import { isIntimateDuoStillPrompt } from '../still/clip-prompt';
import type { RealismVerdict } from '../still/realism';
import { isDayHardPose } from './best-of-two';
import {
  poseCheckMissed,
  poseRedoDecision,
  type PoseRedoDecision,
  type PoseRedoLedger,
  type PoseRedoReason,
} from './pose-redo';
import type { StillPoseExpectation } from './still-review';

/** Is Check poses on for these settings? Only with Auto-review off (it checks poses itself). */
export function poseCheckActive(settings: {
  redoPoseMisses?: boolean | null;
  autoReviewStills?: boolean | null;
}): boolean {
  return settings.redoPoseMisses === true && settings.autoReviewStills !== true;
}

/** Why Check poses leaves a landed take alone. */
export type PoseCheckSkip =
  /** Check poses is off, or Auto-review is on. */
  | 'off'
  /** A Preview take: the animatic's draft, never checked. */
  | 'preview'
  /** The empty place: no pose to check. */
  | 'place-only'
  /**
   * A two-person intimate still: those engines take the pose from the words, and the checks
   * can't judge them (DWPose merges the two bodies on ~40%).
   */
  | 'intimate-duo'
  /** A pick from Two takes, judged by the player. */
  | 'two-takes'
  /** A hard pose with Best of two on: paired instead, never both. */
  | 'best-of-two';

/** Whether Check poses looks at this landed take; null when it does. */
export function poseCheckSkip(input: {
  redoPoseMisses?: boolean | null;
  autoReviewStills?: boolean | null;
  preview?: boolean;
  placeOnly?: boolean;
  stillPrompt: string;
  twoTakesJudged?: boolean;
  bestOfTwoHardPoses?: boolean | null;
  expectation?: Pick<StillPoseExpectation, 'poseKey'> | null;
}): PoseCheckSkip | null {
  if (!poseCheckActive(input)) return 'off';
  if (input.preview) return 'preview';
  if (input.placeOnly) return 'place-only';
  if (isIntimateDuoStillPrompt(input.stillPrompt)) return 'intimate-duo';
  if (input.twoTakesJudged) return 'two-takes';
  if (
    input.expectation &&
    input.bestOfTwoHardPoses === true &&
    isDayHardPose(input.expectation.poseKey)
  ) {
    return 'best-of-two';
  }
  return null;
}

type VisionShared = Parameters<typeof checkStillPoseVision>[0]['shared'];

/** The pose read and the vision calls, each the page's route or the server's function. */
export type PoseCheckTools = {
  detectPose: (checkUrl: string) => Promise<PoseDetectResult>;
  poseVision: (
    input: Parameters<typeof checkStillPoseVision>[0]
  ) => ReturnType<typeof checkStillPoseVision>;
  realism: (
    input: Parameters<typeof checkStillRealismAndPlace>[0]
  ) => ReturnType<typeof checkStillRealismAndPlace>;
};

/** The redo a check asked for: what the next take is told. */
export type PoseCheckRedo = {
  reason: PoseRedoReason;
  /** Added to the next take's prompt ('' for a look or ground-sit redo). */
  nudge: string;
  /** A ground-sit miss: the next take goes out without the pose map, in these words. */
  wordsOnly?: { words: string; expectation: StillPoseExpectation };
};

export type PoseCheckOutcome =
  /** The pose can't be read here (DWPose not installed): off for the session. */
  | { kind: 'off'; reason: string }
  /** The pose map disagrees with the scene's own posture: not judged, never redone. */
  | { kind: 'unjudged'; checks: Partial<GalleryPlayChecks> }
  | {
      kind: 'checked';
      /** Recorded on the take, whether or not it is redone. */
      checks: Partial<GalleryPlayChecks>;
      decision: PoseRedoDecision;
      /** Null for a still with no guide (rated for its look alone). */
      score: number | null;
      realism: RealismVerdict | null;
      /** The beat's gesture the still dropped (null or '' when none). */
      gestureMissed: string | null;
      missView: PoseMissView | null;
      /** Set when the decision is a redo. */
      redo: PoseCheckRedo | null;
    };

const realismMissText = (realism: RealismVerdict) =>
  realism.computerMade ? `looked computer-made (${realism.rating}/10)` : '';

/** What a vision call couldn't answer, as unchecked entries (never read as a pass). */
function uncheckedOf(
  unchecked: { pose?: LlmFallbackReason; realism?: LlmFallbackReason } | undefined,
  at: number
): Partial<GalleryPlayChecks> {
  const entries = [
    ...(unchecked?.pose ? [uncheckedEntry('pose', unchecked.pose, undefined, at)] : []),
    ...(unchecked?.realism ? [uncheckedEntry('realism', unchecked.realism, undefined, at)] : []),
  ];
  return entries.length ? { unchecked: entries } : {};
}

/**
 * Check a landed take's pose (call after {@link poseCheckSkip} says it is looked at, and after
 * pose-redo.ts notePoseRedoTake). A still with no guide is rated for its look alone.
 */
export async function checkTakePose(input: {
  /** The still as shown (the vision calls read it). */
  imageUrl: string;
  /** Where the pose read reads it (ComfyUI's view URL). */
  checkUrl: string;
  expectation?: StillPoseExpectation | null;
  /** The slot's beat, when the guide didn't record one. */
  sceneHints?: string;
  stillPrompt: string;
  lead: GestureLead;
  shared?: VisionShared | Partial<SharedToolSettings>;
  slotId: string;
  take: string;
  ledger: PoseRedoLedger;
  redoPoseMisses: boolean;
  /** "Redo a pose miss", as in effect (pose-redo.ts poseMissRedoInEffect). */
  poseMissRedo: boolean;
  autoReviewStills: boolean;
  tools: PoseCheckTools;
  /** Status lines as it goes ("Checking Morning pose…"). */
  onStatus?: (text: string) => void;
  label?: string;
  now?: () => number;
}): Promise<PoseCheckOutcome> {
  const now = input.now ?? Date.now;
  const label = input.label ?? 'the still';
  const status = input.onStatus ?? (() => undefined);
  const shared = input.shared as VisionShared;
  const { expectation } = input;

  if (!expectation) {
    status(`Checking ${label}…`);
    const looked = await input.tools.realism({ imageUrl: input.imageUrl, shared });
    const realism = looked.realism;
    // Kept on the take: a run must not keep a computer-made take as passing — nor one it
    // couldn't rate as one that passed (unchecked, with why).
    const checks: Partial<GalleryPlayChecks> = realism
      ? { realismMiss: realismMissText(realism) }
      : looked.unchecked?.realism
        ? { unchecked: [uncheckedEntry('realism', looked.unchecked.realism, undefined, now())] }
        : {};
    const decision = poseRedoDecision({
      enabled: input.redoPoseMisses,
      autoReview: input.autoReviewStills,
      slotId: input.slotId,
      take: input.take,
      poseScore: null,
      realismMiss: realism?.computerMade === true,
      ledger: input.ledger,
    });
    return {
      kind: 'checked',
      checks,
      decision,
      score: null,
      realism,
      gestureMissed: '',
      missView: null,
      redo: decision.redo ? { reason: 'realism', nudge: '' } : null,
    };
  }

  status(`Checking ${label} pose…`);
  const detected = await input.tools.detectPose(input.checkUrl);
  if (!detected.available) return { kind: 'off', reason: detected.reason };
  const beat = expectation.beat ?? input.sceneHints;
  let match: PoseMatchResult = scorePoseMatch({
    guide: expectation.keypoints,
    guideAspect: expectation.aspect,
    detected: detected.pose,
    customPose: isCustomPoseKey(expectation.poseKey) && !expectation.wordsOnly,
    plannedPosture: expectation.plannedPosture,
    eitherSeat: poseAllowsEitherSeat(expectation.poseKey, beat),
  });
  // A words-only ground-sit redo: on her feet first, its limbs on a looser bar.
  if (expectation.wordsOnly) match = judgeWordsOnlyRedo(match);
  // Posture unread or the beat has an action: one vision call checks both, and rates how real
  // the still looks.
  let realism: RealismVerdict | null = null;
  let visionUnchecked: { pose?: LlmFallbackReason; realism?: LlmFallbackReason } | undefined;
  if (match.score >= DEFAULT_MIN_POSE_MATCH) {
    status(`Checking ${label} gesture…`);
    ({
      match,
      realism,
      unchecked: visionUnchecked,
    } = await input.tools.poseVision({
      imageUrl: input.imageUrl,
      beat,
      poseKey: expectation.poseKey,
      lead: input.lead,
      guide: expectation.keypoints,
      guideAspect: expectation.aspect,
      detected: detected.pose,
      match,
      realism: true,
      shared,
    }));
  }
  // A pose map that contradicts the scene's own posture cannot judge the still (the words drew
  // it): no pose redo against it.
  if (guidePostureContradictsWords(match, beat)) {
    return {
      kind: 'unjudged',
      checks: { poseUnjudged: 'the pose drawing disagrees with the scene' },
    };
  }
  const gestureMissed = gestureMissWords(match);
  const decision = poseRedoDecision({
    enabled: input.redoPoseMisses,
    redoPose: input.poseMissRedo,
    autoReview: input.autoReviewStills,
    slotId: input.slotId,
    take: input.take,
    poseScore: match.score,
    minPoseMatch: DEFAULT_MIN_POSE_MATCH,
    realismMiss: realism?.computerMade === true,
    ledger: input.ledger,
  });
  const checks: Partial<GalleryPlayChecks> = {
    pose: match.score,
    poseMiss: poseCheckMissed(match.score),
    poseUnjudged: '',
    ...(realism ? { realismMiss: realismMissText(realism) } : {}),
    // What its vision call couldn't answer (the LLM busy, off, no vision model): unchecked.
    ...uncheckedOf(visionUnchecked, now()),
  };
  const missView = poseMissViewOf(input.imageUrl, expectation, detected.pose, match, gestureMissed);
  return {
    kind: 'checked',
    checks,
    decision,
    score: match.score,
    realism,
    gestureMissed,
    missView,
    redo: decision.redo
      ? poseCheckRedoFor(decision.reason, {
          match,
          expectation,
          missView,
          gestureMissed,
          stillPrompt: input.stillPrompt,
          lead: input.lead,
        })
      : null,
  };
}

function poseMissViewOf(
  imageUrl: string,
  expectation: StillPoseExpectation,
  detected: DetectedPose,
  match: PoseMatchResult,
  gestureMissed: string | null
): PoseMissView | null {
  if (match.score >= DEFAULT_MIN_POSE_MATCH) return null;
  const { width, height } = detected.canvas;
  return buildPoseMissView({
    imageUrl,
    score: match.score,
    guide: expectation.keypoints,
    guideAspect: expectation.aspect,
    still: match.assignment.map(index => detected.people[index]),
    stillAspect: width > 0 && height > 0 ? width / height : expectation.aspect,
    posture: posturePairWords(match),
    limbs: limbMissWords(match),
    gesture: gestureMissed,
  });
}

/**
 * The redo for a decision: a look redo is a new seed alone; a ground-sit miss (she sat on the
 * ground for a crouch or off-balance guide — the map sat her down) goes out without the map, in
 * crouch words; any other pose miss gets the nudge Auto-review's pose reroll sends, plus the
 * limbs that were off and the gesture it dropped.
 */
function poseCheckRedoFor(
  reason: PoseRedoReason,
  input: {
    match: PoseMatchResult;
    expectation: StillPoseExpectation;
    missView: PoseMissView | null;
    gestureMissed: string | null;
    stillPrompt: string;
    lead: GestureLead;
  }
): PoseCheckRedo {
  if (reason === 'realism') return { reason, nudge: '' };
  const groundSit = groundSitRedoFor(input.match, {
    body: input.expectation.keypoints[0],
    aspect: input.expectation.aspect,
  });
  if (groundSit) {
    return {
      reason: 'ground-sit',
      nudge: '',
      wordsOnly: { words: groundSit.words, expectation: input.expectation },
    };
  }
  return {
    reason: 'pose',
    nudge: [
      POSE_MISMATCH_NUDGE,
      input.missView
        ? poseLimbFixNudge(input.missView.misses, 3, {
            handsInWords: promptGivesHandsAJob(input.stillPrompt),
          })
        : '',
      gestureFixNudge(input.gestureMissed, input.expectation.poseKey, input.lead),
    ]
      .filter(Boolean)
      .join(' '),
  };
}
