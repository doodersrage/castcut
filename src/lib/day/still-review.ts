/**
 * Auto-review of a finished still (the "Auto-review" switch): its pose read back against its
 * guide, the beat's gesture and posture asked of the vision model, the face against the plate,
 * how real it looks and whether it is in its place, then the vision review — and the verdict:
 * keep, redo (with what to tell the next take) or flag.
 *
 * Shared by the page (useDaySlotQualityGate, which adds the ledger, the metrics and the requeue)
 * and the server's runs (run-review-server.ts): the checks are passed in, so each calls its own
 * — the page through the app's routes, the server through the functions behind them.
 */

import type { GalleryPlayChecks, TakeUncheckedCheck } from '../gallery/comfyui-gallery-entry';
import { uncheckedEntry } from '../gallery/play-checks';
import { LLM_FALLBACK_REASON_TEXT, type LlmFallbackReason } from '../llm/fallback-tally';
import type { NormalizedBody } from '../pose/library';
import {
  checkStillPoseVision,
  checkStillRealismAndPlace,
  type askStillGesture,
} from '../pose/gesture-vision-client';
import {
  DEFAULT_MIN_POSE_MATCH,
  POSE_MISMATCH_NUDGE,
  describePoseMatch,
  guidePostureContradictsWords,
  isCustomPoseKey,
  limbMissWords,
  poseAllowsEitherSeat,
  posturePairWords,
  scorePoseMatch,
  type PoseDetectResult,
  type PoseMatchResult,
} from '../pose/score';
import { groundSitRedoFor, judgeWordsOnlyRedo } from '../pose/ground-sit-redo';
import {
  buildPoseMissView,
  gestureMissWords,
  poseLimbFixNudge,
  promptGivesHandsAJob,
  type PoseMissView,
} from '../pose/coaching';
import { gestureFixNudge, type GestureLead } from '../pose/gesture';
import { isIntimateDuoStillPrompt } from '../still/clip-prompt';
import type { FaceMatchResult } from '../face/match';
import type { PlaceVerdict } from '../still/place';
import type { RealismVerdict } from '../still/realism';
import {
  DEFAULT_SLOT_QUALITY_POLICY,
  FACE_MISMATCH_NUDGE,
  decideSlotQuality,
  slotRerollNudge,
  slotReviewChecks,
  type SlotQualityDecision,
  type SlotQualityReport,
  type SlotReviewContext,
} from '../play/slot-quality';
import type { SharedToolSettings } from '../settings/cache';
import type { PoseGuideStylePreference } from '../pose/guide-prompt';
import type { PostureClass } from '../pose/posture';

/** What the still's pose guide asked for (the take's queue records it: day-take-run.ts). */
export type StillPoseExpectation = {
  keypoints: NormalizedBody[];
  aspect: number;
  style: PoseGuideStylePreference;
  poseKey: string;
  cued?: boolean;
  beat?: string;
  wordsOnly?: string;
  plannedPosture?: PostureClass;
};

type Shared = Partial<SharedToolSettings>;

/** The checks, each the page's route or the server's function behind it. */
export type StillReviewChecks = {
  detectPose: (imageUrl: string) => Promise<PoseDetectResult>;
  /** The vision yes/no questions, realism and place (one call): `/api/pose-gesture`'s. */
  askGesture: typeof askStillGesture;
  faceMatch: (input: { referenceUrl: string; imageUrl: string }) => Promise<FaceMatchResult | null>;
  /** The plate and the still side by side (null: the review looks at the still alone). */
  facePair: (input: { referenceUrl: string; stillUrl: string }) => Promise<string | null>;
  slotReview: (input: {
    imageUrl: string;
    outfitImageUrl?: string;
    context: SlotReviewContext;
    shared: Shared;
  }) => Promise<SlotQualityReport>;
};

export type StillReviewInput = {
  /** The still as shown (its Gallery or output URL). */
  imageUrl: string;
  /** Where ComfyUI's pose and face checks read it from (its output view URL). */
  checkUrl: string;
  /** The still's prompt as queued (a two-person intimate still has no pose check). */
  stillPrompt: string;
  beat?: string;
  setting?: string;
  /** The place as the place judge reads it (a location record's name and look), when set. */
  place?: string;
  /** What happens there, for the place judge. */
  moment?: string;
  outfit?: string;
  expectation?: StillPoseExpectation;
  /** With a companion possible, no face check and any number of people. */
  companionsPossible: boolean;
  /** An adult mood (extra people count differently). */
  adultMood: boolean;
  /** The plate the still queued from, for the face pair; '' with a companion possible. */
  referenceUrl: string;
  /** The plate as ComfyUI reads it, for the face check (null: none). */
  faceReferenceUrl: string | null;
  /** Skip a check that is off for the session (its node pack missing). */
  poseCheckOff?: boolean;
  faceCheckOff?: boolean;
  /** A pose miss redoes the still (the player's opt-in); otherwise it only warns. */
  poseMissRedo: boolean;
  rerollsUsed: number;
  realismRedone: boolean;
  lead: GestureLead;
  shared: Shared;
  /** Status lines as it goes ("Checking Morning pose…"). */
  onStatus?: (text: string) => void;
  label?: string;
};

export type StillReview = {
  decision: SlotQualityDecision;
  report: SlotQualityReport;
  poseMatch: PoseMatchResult | null;
  faceMatch: number | null;
  /** Said beside the verdict ("pose 82%", "pose check skipped (…)"). */
  poseNote: string;
  detectedPeople: NormalizedBody[];
  detectedAspect: number;
  missView: PoseMissView | null;
  /** The limbs / gesture to fix, for a redo on a pose miss. */
  poseLimbNudge: string;
  /** Recorded on the still (Gallery play checks): what the review found. */
  checks: Partial<GalleryPlayChecks>;
  /** A check found its node pack missing: off for the rest of the session. */
  poseCheckOff?: string;
  faceCheckOff?: string;
  realism: RealismVerdict | null;
  place: PlaceVerdict | null;
};

export async function reviewStill(
  input: StillReviewInput,
  checks: StillReviewChecks
): Promise<StillReview> {
  const label = input.label ?? 'the still';
  const status = input.onStatus ?? (() => undefined);
  const pair = input.referenceUrl
    ? await checks.facePair({ referenceUrl: input.referenceUrl, stillUrl: input.imageUrl })
    : null;
  const expectation = input.expectation;
  let poseMatch: PoseMatchResult | null = null;
  let poseNote = '';
  let detectedPeople: NormalizedBody[] = [];
  let detectedAspect = 1;
  let poseCheckOff: string | undefined;
  let faceCheckOff: string | undefined;
  // The checks that couldn't run (the LLM busy, off, no vision model): recorded with why, never
  // read as a pass (unchecked takes, play-checks.ts).
  const unchecked: TakeUncheckedCheck[] = [];
  // Two-person intimate stills: no pose check (it can't judge them and only caused false
  // rerolls); the face and vision review still run.
  const intimateDuo = isIntimateDuoStillPrompt(input.stillPrompt);
  if (expectation && !input.poseCheckOff && !intimateDuo) {
    status(`Checking ${label} pose…`);
    try {
      const detected = await checks.detectPose(input.checkUrl);
      if (detected.available) {
        poseMatch = scorePoseMatch({
          guide: expectation.keypoints,
          guideAspect: expectation.aspect,
          detected: detected.pose,
          customPose: isCustomPoseKey(expectation.poseKey) && !expectation.wordsOnly,
          plannedPosture: expectation.plannedPosture,
          eitherSeat: poseAllowsEitherSeat(expectation.poseKey, expectation.beat ?? input.beat),
        });
        // A words-only ground-sit redo: on her feet first, its limbs on a looser bar.
        if (expectation.wordsOnly) poseMatch = judgeWordsOnlyRedo(poseMatch);
        // Keypoints can't read the posture against a clear guide, or the beat has a visible
        // action: one vision call asks both.
        if (poseMatch.score >= DEFAULT_MIN_POSE_MATCH) {
          status(`Checking ${label} gesture…`);
          let visionUnchecked: { pose?: LlmFallbackReason } | undefined;
          ({ match: poseMatch, unchecked: visionUnchecked } = await checkStillPoseVision({
            imageUrl: input.imageUrl,
            beat: expectation.beat ?? input.beat,
            poseKey: expectation.poseKey,
            lead: input.lead,
            guide: expectation.keypoints,
            guideAspect: expectation.aspect,
            detected: detected.pose,
            match: poseMatch,
            shared: input.shared,
            ask: checks.askGesture,
          }));
          if (visionUnchecked?.pose) unchecked.push(uncheckedEntry('pose', visionUnchecked.pose));
        }
        detectedPeople = detected.pose.people;
        const { width, height } = detected.pose.canvas;
        detectedAspect = width > 0 && height > 0 ? width / height : expectation.aspect;
        poseNote = describePoseMatch(poseMatch);
      } else {
        poseCheckOff = detected.reason;
      }
    } catch (error) {
      poseNote = `pose check skipped (${error instanceof Error ? error.message : 'error'})`;
      unchecked.push(uncheckedEntry('pose', 'other', 'the pose couldn’t be read'));
    }
    // The map's posture against the scene's own words (a standing map, "she sits"): the words
    // drew the still, so the map cannot judge it.
    if (poseMatch && guidePostureContradictsWords(poseMatch, expectation.beat ?? input.beat)) {
      poseNote = 'pose not judged — the pose drawing disagrees with the scene words';
      poseMatch = null;
    }
  }
  // Face check: solo stills only — with a companion in frame the detector can't know which face
  // should be the Cast.
  let faceMatch: number | null = null;
  if (input.faceReferenceUrl && !input.faceCheckOff) {
    status(`Checking ${label} face…`);
    try {
      const measured = await checks.faceMatch({
        referenceUrl: input.faceReferenceUrl,
        imageUrl: input.checkUrl,
      });
      if (measured?.available) faceMatch = measured.similarity;
      else if (measured && !measured.available) faceCheckOff = measured.reason;
    } catch {
      // Skipped for this still.
    }
  }
  status(`Reviewing ${label}…`);
  // How real it looks, and where it is: one vision call.
  const looked = await checkStillRealismAndPlace({
    imageUrl: input.checkUrl,
    place: input.place ?? input.setting,
    ...(input.moment?.trim() ? { moment: input.moment } : {}),
    shared: input.shared,
    ask: checks.askGesture,
  }).catch(() => ({
    realism: null,
    place: null,
    unchecked: { realism: 'other' as const, place: 'other' as const },
  }));
  if (looked.unchecked?.realism)
    unchecked.push(uncheckedEntry('realism', looked.unchecked.realism));
  // Auto-review's place check got no answer: the review is unchecked for it.
  if (looked.unchecked?.place && (input.place ?? input.setting)?.trim()) {
    unchecked.push(
      uncheckedEntry(
        'review',
        looked.unchecked.place,
        `its place check: ${LLM_FALLBACK_REASON_TEXT[looked.unchecked.place]}`
      )
    );
  }
  const report = await checks.slotReview({
    imageUrl: pair ?? input.imageUrl,
    ...(pair ? { outfitImageUrl: input.imageUrl } : {}),
    context: {
      beat: input.beat,
      setting: input.setting,
      outfit: input.outfit,
      expectedPeople: input.companionsPossible ? 'any' : 1,
      referencePair: Boolean(pair),
    },
    shared: input.shared,
  });
  const decision = decideSlotQuality(
    report,
    input.rerollsUsed,
    // A pose miss is advisory unless the player opted into redoing it.
    { ...DEFAULT_SLOT_QUALITY_POLICY, poseRerolls: input.poseMissRedo },
    {
      poseMatch: poseMatch?.score ?? null,
      faceMatch,
      // A third body in a duo, or a stranger beside a solo. Skipped on clothed days with
      // companions on and a one-person guide — a friend in frame is allowed there.
      extraPeople:
        poseMatch && !(input.companionsPossible && !input.adultMood && poseMatch.expectedPeople < 2)
          ? { extra: poseMatch.extraPeople, expected: poseMatch.expectedPeople }
          : null,
      photoLook: looked.realism?.rating ?? null,
      realismRedone: input.realismRedone,
      place: looked.place,
    }
  );
  let missView: PoseMissView | null = null;
  let poseLimbNudge = '';
  if (poseMatch && expectation) {
    const ordered = poseMatch.assignment.map(index => detectedPeople[index]);
    missView = decision.poseMiss
      ? buildPoseMissView({
          imageUrl: input.imageUrl,
          score: poseMatch.score,
          guide: expectation.keypoints,
          guideAspect: expectation.aspect,
          still: ordered,
          stillAspect: detectedAspect,
          posture: posturePairWords(poseMatch),
          limbs: limbMissWords(poseMatch),
          gesture: gestureMissWords(poseMatch),
        })
      : null;
    poseLimbNudge = [
      missView
        ? poseLimbFixNudge(missView.misses, 3, {
            handsInWords: promptGivesHandsAJob(input.stillPrompt),
          })
        : '',
      decision.poseMiss
        ? gestureFixNudge(gestureMissWords(poseMatch), expectation.poseKey, input.lead)
        : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  return {
    decision,
    report,
    poseMatch,
    faceMatch,
    poseNote,
    detectedPeople,
    detectedAspect,
    missView,
    poseLimbNudge,
    checks: {
      ...(poseMatch ? { pose: poseMatch.score, poseMiss: Boolean(decision.poseMiss) } : {}),
      ...(faceMatch !== null ? { face: faceMatch, faceMiss: Boolean(decision.faceMiss) } : {}),
      // The vision verdicts, so they become findings like the rest (M7 T2).
      ...slotReviewChecks({
        report,
        outfit: input.outfit,
        place: looked.place,
        gesture: poseMatch ? { missed: gestureMissWords(poseMatch) } : null,
      }),
      ...(unchecked.length ? { unchecked } : {}),
    },
    ...(poseCheckOff ? { poseCheckOff } : {}),
    ...(faceCheckOff ? { faceCheckOff } : {}),
    realism: looked.realism,
    place: looked.place,
  };
}

/** What a redo of a reviewed still is told: its nudge, a new layout or not, words only. */
export type StillReviewRedo = {
  /** Added to the next take's prompt ('' when nothing). */
  nudge: string;
  /** Try another arrangement (broken bodies often come from the layout itself). */
  newLayout: boolean;
  /** Queue it without the pose map, in these words (a ground-sit redo, or words-only kept). */
  wordsOnly?: { words: string; expectation: StillPoseExpectation };
  /** She sat on the ground for a crouch / off-balance guide. */
  groundSit: boolean;
};

/** The redo for a review whose verdict is `reroll`. */
export function stillReviewRedo(
  review: StillReview,
  input: Pick<StillReviewInput, 'expectation' | 'poseMissRedo'>
): StillReviewRedo {
  const { decision, poseMatch } = review;
  const expectation = input.expectation;
  // Rerolled for the pose itself (the opt-in), not for something else on an advisory miss.
  const poseReroll = Boolean(decision.poseMiss) && input.poseMissRedo;
  const groundSit =
    poseReroll && poseMatch && expectation
      ? groundSitRedoFor(poseMatch, { body: expectation.keypoints[0], aspect: expectation.aspect })
      : null;
  const words = groundSit?.words ?? expectation?.wordsOnly;
  const nudge = [
    slotRerollNudge(review.report.flags),
    poseReroll && !groundSit ? POSE_MISMATCH_NUDGE : '',
    poseReroll && !groundSit ? review.poseLimbNudge : '',
    decision.faceMiss ? FACE_MISMATCH_NUDGE : '',
  ]
    .filter(Boolean)
    .join(' ');
  // A pure pose miss keeps the guide and retries the render.
  const onlyPoseMiss = poseReroll && decision.reasons.length === 1;
  return {
    nudge,
    newLayout: !onlyPoseMiss,
    ...(words && expectation ? { wordsOnly: { words, expectation } } : {}),
    groundSit: Boolean(groundSit),
  };
}
