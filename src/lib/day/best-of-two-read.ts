/**
 * Best of two for hard poses: one take's pose read, shared by the page (useDayBestOfTwo) and
 * server runs (run-best-of-two-server.ts). The pose is read back (DWPose), scored against the
 * take's guide, and the beat's gesture and a realism rating are asked in one vision call; the
 * pair is ranked on poseTakeRankScore, a computer-made take below any that isn't.
 *
 * A read that couldn't run is never a score (settings-parity B4): DWPose missing, the read
 * failing, or a vision question left unanswered (the LLM busy, off, no vision model) gives
 * `unchecked`, with why — the pair then never picks on it, and the first take stays.
 */
import { llmFailureReason, type LlmFallbackReason } from '../llm/fallback-tally';
import {
  DEFAULT_MIN_POSE_MATCH,
  isCustomPoseKey,
  poseAllowsEitherSeat,
  poseTakeRankScore,
  scorePoseMatch,
} from '../pose/score';
import type { GestureLead } from '../pose/gesture';
import { realismRankedScore, type RealismVerdict } from '../still/realism';
import type { PoseCheckTools } from './pose-check';
import type { StillPoseExpectation } from './still-review';

export type BestOfTwoRead =
  | {
      kind: 'scored';
      /** The pair's ranking (bestOfTwoDecision's poseScore). */
      score: number;
      /** The pose check's own score, recorded on the take's checks (`pose`). */
      poseScore: number;
      realism: RealismVerdict | null;
    }
  /** The pose can't be read here (DWPose not installed). */
  | { kind: 'off'; reason: string }
  /** The read ran but couldn't answer: never a score. */
  | { kind: 'unchecked'; reason: LlmFallbackReason; detail?: string };

/** Read one take of a pair (or the take that may start one). */
export async function readBestOfTwoTake(input: {
  /** The still as shown (the vision call reads it). */
  imageUrl: string;
  /** Where the pose read reads it (ComfyUI's view URL). */
  checkUrl: string;
  expectation: StillPoseExpectation;
  /** The slot's beat, when the guide didn't record one. */
  sceneHints?: string;
  lead: GestureLead;
  shared?: Parameters<PoseCheckTools['poseVision']>[0]['shared'];
  tools: Pick<PoseCheckTools, 'detectPose' | 'poseVision'>;
}): Promise<BestOfTwoRead> {
  const { expectation } = input;
  let detected;
  try {
    detected = await input.tools.detectPose(input.checkUrl);
  } catch (error) {
    return uncheckedOf(error);
  }
  if (!detected.available) return { kind: 'off', reason: detected.reason };
  const beat = expectation.beat ?? input.sceneHints;
  const scored = scorePoseMatch({
    guide: expectation.keypoints,
    guideAspect: expectation.aspect,
    detected: detected.pose,
    customPose: isCustomPoseKey(expectation.poseKey),
    plannedPosture: expectation.plannedPosture,
    eitherSeat: poseAllowsEitherSeat(expectation.poseKey, beat),
  });
  let vision;
  try {
    vision = await input.tools.poseVision({
      imageUrl: input.imageUrl,
      beat,
      poseKey: expectation.poseKey,
      lead: input.lead,
      guide: expectation.keypoints,
      guideAspect: expectation.aspect,
      detected: detected.pose,
      match: scored,
      realism: true,
      shared: input.shared,
    });
  } catch (error) {
    return uncheckedOf(error);
  }
  const unanswered = vision.unchecked?.pose ?? vision.unchecked?.realism;
  if (unanswered) return { kind: 'unchecked', reason: unanswered };
  return {
    kind: 'scored',
    score: realismRankedScore(
      poseTakeRankScore(vision.match),
      vision.realism,
      DEFAULT_MIN_POSE_MATCH
    ),
    poseScore: vision.match.score,
    realism: vision.realism,
  };
}

function uncheckedOf(error: unknown): BestOfTwoRead {
  const reason = llmFailureReason(error);
  const detail = error instanceof Error ? error.message : String(error);
  return { kind: 'unchecked', reason, ...(reason === 'other' && detail ? { detail } : {}) };
}
