/**
 * Check poses on a server run (settings-parity B3): with the run's Auto-review off and its Check
 * poses on, each landed take's pose is read back against its guide, the beat's gesture and a
 * realism rating asked in one vision call — the page's check (useDayPoseMissRedo), through the
 * same shared steps (pose-check.ts) and the functions behind the page's routes. What it finds
 * goes on the take's checks; a check that couldn't run is unchecked, with why (and joins the
 * run's re-check queue), never a pass. A redo — a pose miss only with "Redo a pose miss" in
 * effect, a computer-made look always — is once per take, never in a One event short.
 */
import type { GalleryPlayChecks } from '@/lib/gallery/comfyui-gallery-entry';
import { uncheckedEntry, uncheckedFromMessage } from '@/lib/gallery/play-checks';
import type { PictureIo } from '@/lib/media/picture-io';
import { detectPoseInComfyStill } from '@/lib/pose/detect-server';
import { checkStillPoseVision, checkStillRealismAndPlace } from '@/lib/pose/gesture-vision-client';
import type { SharedToolSettings } from '@/lib/settings/cache';
import { UI_LABELS } from '@/lib/app/ui-labels';
import type { DayToolCache } from '@/lib/play/settings';
import { activeDayEvent } from './event';
import {
  checkTakePose,
  poseCheckSkip,
  type PoseCheckRedo,
  type PoseCheckTools,
} from './pose-check';
import { notePoseRedoTake, poseMissRedoInEffect, type PoseRedoLedger } from './pose-redo';
import { serverReviewChecks } from './run-review-server';
import type { ServerTakeReport } from './run-take-server';

/** The pose read and vision calls on the server: the functions behind the page's routes. */
export function serverPoseCheckTools(input: {
  io: Pick<PictureIo, 'loadBlob'>;
  comfyUrl: string;
}): PoseCheckTools {
  const ask = serverReviewChecks(input).askGesture;
  return {
    detectPose: imageUrl => detectPoseInComfyStill({ imageUrl, comfyUrl: input.comfyUrl }),
    poseVision: options => checkStillPoseVision({ ...options, ask }),
    realism: options => checkStillRealismAndPlace({ ...options, ask }),
  };
}

/** Does Check poses look at this run take? The page's gate (pose-check.ts poseCheckSkip). */
export function serverPoseCheckApplies(
  report: Pick<ServerTakeReport, 'toolSettings' | 'slot' | 'prompt' | 'poseExpectation'>,
  take: { preview: boolean; paired: boolean }
): boolean {
  const tool = report.toolSettings;
  return (
    poseCheckSkip({
      redoPoseMisses: tool.redoPoseMisses,
      autoReviewStills: tool.autoReviewStills,
      preview: take.preview,
      placeOnly: report.slot.placeOnly,
      stillPrompt: report.prompt ?? '',
      // Two takes: the pair is ranked by its own checks; the page never pose-checks a pair.
      twoTakesJudged: take.paired,
      bestOfTwoHardPoses: tool.bestOfTwoHardPoses,
      expectation: report.poseExpectation,
    }) === null
  );
}

export type ServerPoseCheck = {
  /** Merged into the take's checks. */
  checks: Partial<GalleryPlayChecks>;
  /** The redo to render, with what the next take is told; null when none. */
  redo: PoseCheckRedo | null;
  /**
   * The run's ledger with this take noted. A redo the run renders is added with
   * {@link withPoseRedoQueued} (a run out of takes renders none).
   */
  ledger: PoseRedoLedger;
  /** What it did: why the take is rendered again, or why it isn't (a One event short). */
  line: string | null;
};

const redoWhy = (redo: PoseCheckRedo, gestureMissed: string | null, score: number | null) =>
  redo.reason === 'realism'
    ? 'it looked computer-made'
    : redo.reason === 'ground-sit'
      ? 'she sat on the ground for the pose'
      : gestureMissed
        ? `it missed the gesture (${gestureMissed})`
        : `it missed the pose (${Math.round((score ?? 0) * 100)}% match)`;

/** Check a landed run take's pose (call when {@link serverPoseCheckApplies}). */
export async function checkPoseOnServer(input: {
  imageUrl: string;
  sceneId: string;
  /** The take's job id. */
  take: string;
  report: ServerTakeReport;
  shared: Partial<SharedToolSettings>;
  ledger: PoseRedoLedger;
  tools: PoseCheckTools;
  now?: () => number;
}): Promise<ServerPoseCheck> {
  const now = input.now ?? Date.now;
  const { report, sceneId, take } = input;
  const tool = report.toolSettings;
  const ledger = notePoseRedoTake(input.ledger, sceneId, take);
  const kind = report.poseExpectation ? 'pose' : 'realism';
  try {
    const outcome = await checkTakePose({
      imageUrl: input.imageUrl,
      checkUrl: input.imageUrl,
      expectation: report.poseExpectation,
      sceneHints: report.slot.sceneHints,
      stillPrompt: report.prompt ?? '',
      lead: report.leadNoun,
      shared: input.shared,
      slotId: sceneId,
      take,
      ledger,
      redoPoseMisses: tool.redoPoseMisses === true,
      poseMissRedo: poseMissRedoInEffect(tool.poseMissRedo),
      autoReviewStills: tool.autoReviewStills === true,
      tools: input.tools,
      now,
    });
    if (outcome.kind === 'off') {
      return {
        checks: { unchecked: [uncheckedEntry('pose', 'other', outcome.reason, now())] },
        redo: null,
        ledger,
        line: null,
      };
    }
    if (outcome.kind === 'unjudged' || !outcome.redo) {
      return { checks: outcome.checks, redo: null, ledger, line: null };
    }
    const why = redoWhy(outcome.redo, outcome.gestureMissed, outcome.score);
    // One event: the moments after this one were made from it — a redo here leaves the next
    // moment no longer matching. Said; redone by hand.
    if (activeDayEvent(tool.dayEvent, tool.slots ?? [])) {
      return {
        checks: outcome.checks,
        redo: null,
        ledger,
        line: `${why} — in a One event short, redo it by hand (and the moments after it)`,
      };
    }
    return {
      checks: outcome.checks,
      redo: outcome.redo,
      ledger,
      line: `${why} — rendering it again`,
    };
  } catch (error) {
    // The pose read or its vision call failed: unchecked, with why — never a pass.
    return {
      checks: { unchecked: [uncheckedFromMessage(kind, error, now())] },
      redo: null,
      ledger,
      line: null,
    };
  }
}

/** The ledger once a take's redo is queued: that take, and the redo's own, are never redone. */
export function withPoseRedoQueued(
  ledger: PoseRedoLedger,
  sceneId: string,
  take: string,
  redo: PoseCheckRedo
): PoseRedoLedger {
  return { ...ledger, [sceneId]: { missedTake: take, reason: redo.reason } };
}

/**
 * What it did’s one line for a run whose own settings (the bundle as the page sent it, before the
 * server fills the page’s defaults in) don’t say whether Check poses is on (a
 * run saved before the switch was): nothing is checked — the page's default is not assumed.
 * '' otherwise (and with Auto-review on, which checks poses itself).
 */
export function runCheckPosesMissingNote(
  tool: Pick<DayToolCache, 'redoPoseMisses' | 'autoReviewStills'> | null | undefined
): string {
  return tool && tool.redoPoseMisses === undefined && tool.autoReviewStills !== true
    ? `${UI_LABELS.checkPoses} wasn’t in this run’s settings, so its poses weren’t checked. Start the run again from the page to use it.`
    : '';
}
