/**
 * Server-only: read the body pose out of a finished still with ComfyUI's DWPose preprocessor
 * (comfyui_controlnet_aux). Feeds the Day / Story pose-match checks and the pose library.
 *
 * Runs LoadImage → DWPreprocessor → PreviewImage and reads the preprocessor's `openpose_json`
 * UI output. Reports `available: false` (never throws) when the node pack is not installed, so
 * callers can quietly skip the check.
 */

import {
  castcutCanAnalyze,
  castcutPersonPoses,
  castcutPoseJson,
  castcutRoutes,
  recordCastcutFallback,
} from '@/lib/castcut/routes-server';
import {
  checkComfyNode,
  comfyBaseUrl,
  comfyNodeAbsentReason,
  fillComfyNodeInputs,
  foundComfyNode,
  parseComfyViewRef,
  runComfyUtilityGraph,
  stageComfyImageAsInput,
  type ComfyNodeCheck,
  type ComfyNodeInfo,
} from '@/lib/comfyui/comfy-utility-graph-server';
import {
  buildPersonReadGraph,
  mergePersonReadReplies,
  PERSON_READ_COUNT,
  PERSON_READ_NODES,
  PERSON_SEGMENT_MODEL,
  personReadNodeId,
} from '@/lib/pose/person-reads';
import { parseOpenPoseJson, type PoseDetectResult } from '@/lib/pose/score';
import type { ComfyReader } from '@/lib/comfyui/file-read-server';

export type { PoseDetectResult };
export { parseComfyViewRef };

/**
 * A still named for someone (`reader` given: a page's request) that they may not have is refused
 * before its name reaches ComfyUI (file-read-server.ts). The app's own callers name stills the app
 * made and pass no reader.
 */
async function refuseUnreadableStill(
  reader: ComfyReader | undefined,
  ref: { filename: string; subfolder?: string; type?: string },
  baseUrl: string
): Promise<void> {
  if (reader === undefined) return;
  // Loaded only here: the app's own callers (and their tests) never need the owner store.
  const { ComfyFileRefused, comfyFileReadableBy } = await import('@/lib/comfyui/file-read-server');
  if (!(await comfyFileReadableBy(reader, ref, { comfyUrl: baseUrl }))) {
    throw new ComfyFileRefused('owner');
  }
}

/** Preferred first: DWPose is far more reliable on rendered bodies than the old OpenPose net. */
const DETECTOR_NODES = ['DWPreprocessor', 'OpenposePreprocessor'] as const;

/** DWPose not installed — or not checked, when ComfyUI didn't answer (#294). */
function dwposeAbsentReason(check: ComfyNodeCheck): string {
  return comfyNodeAbsentReason(
    check,
    'DWPose',
    'DWPose not installed in ComfyUI (comfyui_controlnet_aux).'
  );
}

/**
 * Fill every required widget from object_info defaults, then pin body + hands (the gesture check
 * reads the hands, `pose-gesture.ts`) and no face. The flags are optional inputs on DWPose: they
 * must be sent, or the node runs on its Python defaults.
 */
export function buildDetectorInputs(
  info: ComfyNodeInfo,
  imageLink: [string, number]
): Record<string, unknown> {
  return fillComfyNodeInputs(
    info,
    { image: imageLink },
    { detect_body: 'enable', detect_hand: 'enable', detect_face: 'disable' }
  );
}

export async function detectPoseInComfyStill(input: {
  imageUrl: string;
  comfyUrl?: string;
  timeoutMs?: number;
  /** Whom the still is read for (a page's request): checked by the owner rule first. */
  reader?: ComfyReader;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
}): Promise<PoseDetectResult> {
  const ref = parseComfyViewRef(input.imageUrl);
  if (!ref) {
    return { available: false, reason: 'Still is not a ComfyUI image.' };
  }
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  await refuseUnreadableStill(input.reader, ref, baseUrl);
  // The Castcut pack reads the pose on the CPU inside ComfyUI, without waiting for the render in
  // progress or staging the still; the same DWPose models and settings as the graph below.
  if (castcutCanAnalyze(await castcutRoutes(baseUrl), 'pose')) {
    try {
      const text = await castcutPoseJson(baseUrl, { image: ref, timeoutMs: input.timeoutMs });
      const pose = text ? parseOpenPoseJson(text) : null;
      if (pose) return { available: true, pose };
      // Null: this ComfyUI has no such read, not a failure. Anything else unusable is one (#620).
      if (text !== null) throw new Error('The answer had no usable pose.');
    } catch (error) {
      console.warn('Castcut pose read failed; queueing the DWPose graph instead:', error);
      recordCastcutFallback('pose');
    }
  }
  const detectorCheck = await checkComfyNode(baseUrl, DETECTOR_NODES);
  const detector = foundComfyNode(detectorCheck);
  if (!detector) return { available: false, reason: dwposeAbsentReason(detectorCheck) };
  const imageName = await stageComfyImageAsInput(baseUrl, ref, 'pose-check');
  const run = await runComfyUtilityGraph({
    baseUrl,
    label: 'pose-check',
    priority: 'check',
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    prompt: {
      '1': { class_type: 'LoadImage', inputs: { image: imageName } },
      '2': { class_type: detector.node, inputs: buildDetectorInputs(detector.info, ['1', 0]) },
      '3': { class_type: 'PreviewImage', inputs: { images: ['2', 0] } },
    },
    read: entry => entry.outputs?.['2']?.openpose_json?.[0],
  });
  if (run.result === undefined) {
    return {
      available: false,
      reason: `${detector.node} ran but reported no keypoints (update comfyui_controlnet_aux).`,
    };
  }
  const pose = parseOpenPoseJson(run.result);
  if (!pose) {
    throw new Error('DWPose returned keypoints in an unknown format.');
  }
  return { available: true, pose };
}

/**
 * Two-person stills: each person read on their own (person masks, the body alone on grey,
 * DWPose — pose-person-reads.ts), so a couple in contact comes back as two bodies instead of
 * one merged one. `available: false` when DWPose or the Impact Pack segmentation nodes are
 * missing.
 */
export async function detectPeopleInComfyStill(input: {
  imageUrl: string;
  comfyUrl?: string;
  timeoutMs?: number;
  /** Whom the still is read for (a page's request): checked by the owner rule first. */
  reader?: ComfyReader;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
}): Promise<PoseDetectResult> {
  const ref = parseComfyViewRef(input.imageUrl);
  if (!ref) {
    return { available: false, reason: 'Still is not a ComfyUI image.' };
  }
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  await refuseUnreadableStill(input.reader, ref, baseUrl);
  // The Castcut pack runs the same person read in-process (YOLO and DWPose on the CPU), without
  // waiting for the render in progress or staging the still.
  if (castcutCanAnalyze(await castcutRoutes(baseUrl), 'person-poses')) {
    try {
      const replies = await castcutPersonPoses(baseUrl, {
        image: ref,
        model: PERSON_SEGMENT_MODEL,
        count: PERSON_READ_COUNT,
        timeoutMs: input.timeoutMs,
      });
      const pose = replies ? mergePersonReadReplies(replies) : null;
      if (pose) return { available: true, pose };
      if (replies !== null) throw new Error('The answer had no usable pose.');
    } catch (error) {
      console.warn('Castcut person read failed; queueing the person-read graph instead:', error);
      recordCastcutFallback('person-poses');
    }
  }
  const detectorCheck = await checkComfyNode(baseUrl, DETECTOR_NODES);
  const detector = foundComfyNode(detectorCheck);
  if (!detector) return { available: false, reason: dwposeAbsentReason(detectorCheck) };
  for (const node of PERSON_READ_NODES) {
    const check = await checkComfyNode(baseUrl, [node]);
    if (check.state !== 'found') {
      return {
        available: false,
        reason: comfyNodeAbsentReason(
          check,
          node,
          `${node} not installed in ComfyUI (Impact Pack).`
        ),
      };
    }
  }
  const imageName = await stageComfyImageAsInput(baseUrl, ref, 'pose-people');
  const run = await runComfyUtilityGraph({
    baseUrl,
    label: 'pose-people',
    priority: 'check',
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    prompt: buildPersonReadGraph({
      imageName,
      detectorNode: detector.node,
      detectorInputs: image => buildDetectorInputs(detector.info, image),
    }),
    read: entry =>
      entry.status?.completed
        ? Array.from(
            { length: PERSON_READ_COUNT },
            (_, index) => entry.outputs?.[personReadNodeId(index)]?.openpose_json?.[0]
          )
        : undefined,
  });
  const pose = run.result ? mergePersonReadReplies(run.result) : null;
  if (!pose) {
    return { available: false, reason: 'The per-person read returned no keypoints.' };
  }
  return { available: true, pose };
}
