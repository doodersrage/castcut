/**
 * Best of two for hard poses on a server run (settings-parity B4): with the run's Auto-review off
 * and Best of two on, a take whose guide draws a hard pose is read back (best-of-two-read.ts) and,
 * when it scores, the Shot is rendered once more on a new seed with the first take kept beside
 * it; when the second lands, the closer one is kept on the card — the page's pair
 * (useDayBestOfTwo), through the same gate and steps (best-of-two.ts) and the functions behind the
 * page's routes. A read that couldn't run is never a score: no pick, and the first take stays.
 */
import type { PictureIo } from '@/lib/media/picture-io';
import type { SharedToolSettings } from '@/lib/settings/cache';
import { isIntimateDuoStillPrompt } from '@/lib/still/clip-prompt';
import type { DaySlotStill } from './planner';
import { bestOfTwoReadSkip } from './best-of-two';
import { readBestOfTwoTake, type BestOfTwoRead } from './best-of-two-read';
import type { PoseCheckTools } from './pose-check';
import { serverPoseCheckTools } from './run-pose-check-server';
import type { ServerTakeReport } from './run-take-server';

/** What it did, when the second take can't be used: the first stays. */
export const BEST_OF_TWO_SECOND_WAITING =
  'Best of two: the second take is waiting for its check, so the first stays';

/** What it did, when the card was picked or changed while the second take rendered. */
export const BEST_OF_TWO_CARD_CHANGED =
  'Best of two: the card changed while the second take rendered, so the pair was left alone';

/** What it did, once per run, when the pose can't be read here (DWPose missing). */
export function bestOfTwoOffNote(reason: string): string {
  return `Best of two is off for the rest of this run: the pose can’t be read (${reason}).`;
}

/** Does Best of two read this run take? The page's gate (best-of-two.ts bestOfTwoReadSkip). */
export function serverBestOfTwoReads(
  report: Pick<ServerTakeReport, 'toolSettings' | 'prompt' | 'poseExpectation'>,
  still: Pick<DaySlotStill, 'previousTake' | 'bestOfTwo'>,
  take: { preview: boolean; paired: boolean }
): boolean {
  const tool = report.toolSettings;
  return (
    bestOfTwoReadSkip({
      enabled: tool.bestOfTwoHardPoses === true,
      autoReview: tool.autoReviewStills === true,
      still,
      poseKey: report.poseExpectation?.poseKey,
      hasGuide: Boolean(report.poseExpectation),
      intimateDuo: isIntimateDuoStillPrompt(report.prompt ?? ''),
      twoTakes: take.paired,
      preview: take.preview,
    }) === null
  );
}

/** Read a landed run take for its pair (call when {@link serverBestOfTwoReads}). */
export async function readBestOfTwoOnServer(input: {
  imageUrl: string;
  report: Pick<ServerTakeReport, 'poseExpectation' | 'slot' | 'leadNoun'>;
  shared: Partial<SharedToolSettings>;
  tools: Pick<PoseCheckTools, 'detectPose' | 'poseVision'>;
}): Promise<BestOfTwoRead> {
  const expectation = input.report.poseExpectation;
  if (!expectation) return { kind: 'unchecked', reason: 'other', detail: 'no pose guide' };
  return readBestOfTwoTake({
    imageUrl: input.imageUrl,
    checkUrl: input.imageUrl,
    expectation,
    sceneHints: input.report.slot.sceneHints,
    lead: input.report.leadNoun,
    shared: input.shared as never,
    tools: input.tools,
  });
}

/** The server's pose read and vision call (as Check poses has them). */
export function serverBestOfTwoTools(input: {
  io: Pick<PictureIo, 'loadBlob'>;
  comfyUrl: string;
}): Pick<PoseCheckTools, 'detectPose' | 'poseVision'> {
  const tools = serverPoseCheckTools(input);
  return { detectPose: tools.detectPose, poseVision: tools.poseVision };
}

/** Why a read gave no score, for What it did. */
export function bestOfTwoNotReadWhy(read: Exclude<BestOfTwoRead, { kind: 'scored' }>): string {
  if (read.kind === 'off') return read.reason;
  return read.detail ? `${read.reason}: ${read.detail}` : read.reason;
}
