/**
 * Auto-review on the server: a run's take reviewed as the page reviews it (still-review.ts, the
 * page's useDaySlotQualityGate), with the functions behind the page's routes — the pose read in
 * ComfyUI, the vision questions, the face match, the identity pair drawn here (sharp, the page's
 * layout), the vision review. What it finds goes on the take's checks (the run keeps the best
 * take by them, bestSceneTake); what a redo should change goes to the next take of that Scene.
 */
import sharp from 'sharp';
import { comfyInputViewUrl } from '@/lib/face/match-client';
import { FaceMatchNoFaceError, measureFaceMatchInComfy } from '@/lib/face/match-server';
import type { GalleryPlayChecks } from '@/lib/gallery/comfyui-gallery-entry';
import { runCheckLlmOptions } from './run-check-llm-server';
import type { LocationRecord } from '@/lib/location/records';
import { withLocation } from '@/lib/location/records';
import type { PictureIo } from '@/lib/media/picture-io';
import { faceComparePairLayout } from '@/lib/play/face-compare';
import { reviewOutfitLabel } from '@/lib/play/slot-quality';
import { reviewPlaySlotStill } from '@/lib/play/slot-review-server';
import { detectPoseInComfyStill } from '@/lib/pose/detect-server';
import { actionText } from '@/lib/pose/gesture';
import { askGestureVision } from '@/lib/pose/gesture-vision-server';
import type { SharedToolSettings } from '@/lib/settings/cache';
import { isDayAdultMood, normalizeDayIntimateMix, normalizeDayMood } from './planner';
import { poseMissRedoInEffect } from './pose-redo';
import type { ServerTakeReport } from './run-take-server';
import {
  reviewStill,
  stillReviewRedo,
  type StillReview,
  type StillReviewChecks,
  type StillReviewInput,
  type StillReviewRedo,
} from './still-review';

type Io = Pick<PictureIo, 'loadBlob'>;

async function bytesOf(io: Io, url: string): Promise<{ bytes: Buffer; type: string }> {
  const blob = await io.loadBlob([url]);
  return { bytes: Buffer.from(await blob.arrayBuffer()), type: blob.type || 'image/png' };
}

async function dataUrlOf(io: Io, url: string): Promise<string> {
  const { bytes, type } = await bytesOf(io, url);
  return `data:${type};base64,${bytes.toString('base64')}`;
}

/**
 * The plate and the still side by side, as the page's canvas draws them (face-compare.ts): each
 * cropped to cover a square tile, on black, as a JPEG. Null when either can't be read.
 */
export async function faceComparePairOnServer(input: {
  io: Io;
  referenceUrl: string;
  stillUrl: string;
}): Promise<string | null> {
  try {
    const [reference, still] = await Promise.all([
      bytesOf(input.io, input.referenceUrl),
      bytesOf(input.io, input.stillUrl),
    ]);
    const [refMeta, stillMeta] = await Promise.all([
      sharp(reference.bytes).rotate().metadata(),
      sharp(still.bytes).rotate().metadata(),
    ]);
    const size = (meta: { width?: number; height?: number; orientation?: number }) => {
      const swap = (meta.orientation ?? 1) >= 5;
      return swap ? [meta.height ?? 0, meta.width ?? 0] : [meta.width ?? 0, meta.height ?? 0];
    };
    const [rw, rh] = size(refMeta);
    const [sw, sh] = size(stillMeta);
    const layout = faceComparePairLayout(rw, rh, sw, sh);
    const tile = async (bytes: Buffer, rect: { sx: number; sy: number; sw: number; sh: number }) =>
      sharp(bytes)
        .rotate()
        .extract({
          left: Math.max(0, Math.round(rect.sx)),
          top: Math.max(0, Math.round(rect.sy)),
          width: Math.max(1, Math.round(rect.sw)),
          height: Math.max(1, Math.round(rect.sh)),
        })
        .resize(layout.tile, layout.tile, { fit: 'fill' })
        .toBuffer();
    const [left, right] = await Promise.all([
      tile(reference.bytes, layout.left),
      tile(still.bytes, layout.right),
    ]);
    const pair = await sharp({
      create: { width: layout.width, height: layout.height, channels: 3, background: '#000' },
    })
      .composite([
        { input: left, left: layout.left.dx, top: 0 },
        { input: right, left: layout.right.dx, top: 0 },
      ])
      .jpeg({ quality: 90 })
      .toBuffer();
    return `data:image/jpeg;base64,${pair.toString('base64')}`;
  } catch {
    return null;
  }
}

/** Auto-review's checks on the server: the functions behind the page's routes. */
export function serverReviewChecks(input: {
  io: Io;
  comfyUrl: string;
  /** The run's face match (run-face-match-server.ts): the reading its checks got for the take. */
  measureFace?: typeof measureFaceMatchInComfy;
}): StillReviewChecks {
  const { io, comfyUrl } = input;
  const measureFace = input.measureFace ?? measureFaceMatchInComfy;
  return {
    detectPose: imageUrl => detectPoseInComfyStill({ imageUrl, comfyUrl }),
    askGesture: async options => {
      if (options.questions.length === 0 && options.realism !== true) return null;
      return askGestureVision({
        imageDataUrl: await dataUrlOf(io, options.imageUrl),
        questions: options.questions,
        ...(options.realism ? { realism: true } : {}),
        ...(options.place ? { place: options.place } : {}),
        ...(options.place && options.moment ? { moment: options.moment } : {}),
        llm: runCheckLlmOptions(options.shared ?? {}),
      });
    },
    faceMatch: async ({ referenceUrl, imageUrl }) => {
      try {
        return await measureFace({ referenceUrl, imageUrl, comfyUrl });
      } catch (error) {
        // No face to read (the route's 422): skipped, as on the page.
        if (error instanceof FaceMatchNoFaceError) return null;
        throw error;
      }
    },
    facePair: ({ referenceUrl, stillUrl }) =>
      faceComparePairOnServer({ io, referenceUrl, stillUrl }),
    slotReview: async ({ imageUrl, outfitImageUrl, context, shared }) =>
      reviewPlaySlotStill({
        imageDataUrl: imageUrl.startsWith('data:') ? imageUrl : await dataUrlOf(io, imageUrl),
        ...(outfitImageUrl ? { outfitImageDataUrl: await dataUrlOf(io, outfitImageUrl) } : {}),
        context,
        llm: runCheckLlmOptions(shared),
      }),
  };
}

/** The review's input for a server take, as the page builds it for its still. */
export function serverReviewInput(input: {
  imageUrl: string;
  report: ServerTakeReport;
  shared: Partial<SharedToolSettings>;
  locations: readonly LocationRecord[];
  /** Redos of this Scene the run has made already. */
  rerollsUsed: number;
  realismRedone: boolean;
}): StillReviewInput {
  const { report, imageUrl } = input;
  const { toolSettings, slot } = report;
  const mood = normalizeDayMood(toolSettings.dayMood);
  const companionsPossible =
    toolSettings.allowCompanions === true ||
    (isDayAdultMood(mood) && normalizeDayIntimateMix(toolSettings.intimateMix) !== 'solo');
  // Heat moods swap the Keep outfit for their own kit: the outfit is checked on everyday days.
  const outfit =
    mood === 'everyday'
      ? reviewOutfitLabel({
          customDescription: toolSettings.customGarmentDescription,
          wardrobeId: slot.wardrobeId,
          wardrobeLabel: report.wardrobeLabel(slot.wardrobeId),
        })
      : undefined;
  // Solo only: with a companion in frame the reviewer cannot say which face to match.
  const referenceUrl = companionsPossible ? '' : report.plate?.imageUrl?.trim() || '';
  const faceReferenceUrl = referenceUrl
    ? referenceUrl.includes('/api/comfyui/view?')
      ? referenceUrl
      : comfyInputViewUrl(report.plate?.filename)
    : null;
  const location = slot.locationId
    ? input.locations.find(entry => entry.id === slot.locationId)
    : undefined;
  return {
    imageUrl,
    checkUrl: imageUrl,
    stillPrompt: report.prompt ?? '',
    beat: slot.sceneHints,
    setting: slot.location,
    place: location ? withLocation(slot.location, location) : slot.location,
    ...(slot.sceneHints?.trim() ? { moment: actionText(slot.sceneHints) } : {}),
    ...(outfit ? { outfit } : {}),
    ...(report.poseExpectation ? { expectation: report.poseExpectation } : {}),
    companionsPossible,
    adultMood: isDayAdultMood(mood),
    referenceUrl,
    faceReferenceUrl,
    poseMissRedo: poseMissRedoInEffect(toolSettings.poseMissRedo),
    rerollsUsed: input.rerollsUsed,
    realismRedone: input.realismRedone,
    lead: report.leadNoun,
    shared: input.shared,
    label: slot.label,
  };
}

export type ServerTakeReview = {
  review: StillReview;
  /** Merged into the take's checks. */
  checks: Partial<GalleryPlayChecks>;
  /** What the next take of this Scene is told, when the verdict is a redo. */
  redo: StillReviewRedo | null;
};

/** Review a server take. Null when there is nothing to review (an empty place) or it failed. */
export async function reviewServerTake(input: {
  imageUrl: string;
  report: ServerTakeReport;
  shared: SharedToolSettings;
  comfyUrl: string;
  io: Io;
  locations: readonly LocationRecord[];
  rerollsUsed: number;
  realismRedone: boolean;
  /** The run's face match (run-face-match-server.ts), shared with its checks of the take. */
  faceMatch?: typeof measureFaceMatchInComfy;
  /** Tests replace the checks. */
  checks?: StillReviewChecks;
}): Promise<ServerTakeReview | null> {
  if (input.report.slot.placeOnly) return null;
  const reviewInput = serverReviewInput(input);
  const review = await reviewStill(
    reviewInput,
    input.checks ??
      serverReviewChecks({
        io: input.io,
        comfyUrl: input.comfyUrl,
        ...(input.faceMatch ? { measureFace: input.faceMatch } : {}),
      })
  );
  return {
    review,
    checks: review.checks,
    redo: review.decision.action === 'reroll' ? stillReviewRedo(review, reviewInput) : null,
  };
}
