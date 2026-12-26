/**
 * Server-only: where is the face on a Cast plate? InsightFace (cubiq's ComfyUI_FaceAnalysis
 * `FaceBoundingBox`) in a small check-priority ComfyUI graph. The Cast face crop (Day / Story
 * Image 1, Face finish conditioning) is cut around this box instead of the top of the plate,
 * which on a plate where she lies down held only hair.
 *
 * A face turned on its side (lying with the head sideways) is looked for again in the plate
 * turned a quarter each way, and the box is mapped back.
 */

import {
  castcutFaceBoxes,
  castcutCanAnalyze,
  castcutRoutes,
  type CastcutFaceBoxTurn,
  recordCastcutFallback,
} from '@/lib/castcut/routes-server';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import {
  checkComfyNode,
  comfyBaseUrl,
  comfyNodeAbsentReason,
  foundComfyNode,
  parseComfyViewRef,
  resolveComfyNode,
  runComfyUtilityGraph,
  stageComfyImageAsInput,
  type ComfyHistoryEntry,
} from '@/lib/comfyui/comfy-utility-graph-server';
import {
  FACE_LOCATE_ROTATIONS,
  largestFaceBox,
  mapRotatedFaceBox,
  parseFaceBoxLists,
  type FaceBox,
  type FaceLocateResult,
  type FaceLocateRotation,
} from '@/lib/face/locate';
import { RequestAbandonedError, rethrowIfAbandoned } from '@/lib/server/request-abort';
import type { UploadMadeFrom } from '@/lib/comfyui/comfy-input-upload-server';

const BOX_NODES = ['fx', 'fy', 'fw', 'fh'] as const;

export function buildFaceLocateGraph(input: {
  imageName: string;
  rotation: FaceLocateRotation;
}): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  const source: [string, number] = input.rotation === 'none' ? ['1', 0] : ['r', 0];
  return {
    '1': { class_type: 'LoadImage', inputs: { image: input.imageName } },
    ...(input.rotation === 'none'
      ? {}
      : {
          r: { class_type: 'ImageRotate', inputs: { image: ['1', 0], rotation: input.rotation } },
        }),
    '4': { class_type: 'FaceAnalysisModels', inputs: { library: 'insightface', provider: 'CUDA' } },
    b: {
      class_type: 'FaceBoundingBox',
      inputs: {
        analysis_models: ['4', 0],
        image: source,
        padding: 0,
        padding_percent: 0,
        index: -1,
      },
    },
    ...Object.fromEntries(
      BOX_NODES.map((id, index) => [
        id,
        { class_type: 'PreviewAny', inputs: { source: ['b', index + 1] } },
      ])
    ),
  };
}

function readBoxTexts(entry: ComfyHistoryEntry): unknown[][] | undefined {
  const lists = BOX_NODES.map(
    id => (entry.outputs?.[id] as { text?: unknown[] } | undefined)?.text
  );
  return lists.every(Array.isArray) ? (lists as unknown[][]) : undefined;
}

/**
 * The Castcut pack's /castcut/analyze route: the same boxes and turns as the graphs below, read
 * from the plate where it is and without waiting for the render in progress. Null when the route
 * is missing or fails (the graphs run).
 */
async function locateFaceDirect(
  baseUrl: string,
  input: {
    bytes?: Uint8Array;
    imageUrl?: string;
    width: number;
    height: number;
    signal?: AbortSignal;
  }
): Promise<FaceLocateResult | null> {
  const routes = await castcutRoutes(baseUrl);
  if (!castcutCanAnalyze(routes, 'face-boxes')) return null;
  const ref = !input.bytes && input.imageUrl ? parseComfyViewRef(input.imageUrl) : null;
  if (!input.bytes && !ref) return null;
  let turns: CastcutFaceBoxTurn[];
  try {
    turns = await castcutFaceBoxes(baseUrl, {
      image: input.bytes ? { data: Buffer.from(input.bytes).toString('base64') } : ref!,
      rotations: FACE_LOCATE_ROTATIONS,
      signal: input.signal,
    });
  } catch (error) {
    // The page went away: stop here, with no warning and no fallback graphs queued for nobody.
    if (input.signal?.aborted) throw new RequestAbandonedError('Finding the face');
    console.warn('Castcut face locate failed; queueing the face graphs instead:', error);
    recordCastcutFallback('face-boxes');
    return null;
  }
  for (const turn of turns) {
    const rotation = FACE_LOCATE_ROTATIONS.find(name => name === turn.rotation);
    if (!rotation) continue;
    const boxes = (turn.boxes ?? []).filter(box => box.width > 0 && box.height > 0);
    const found = largestFaceBox(boxes);
    if (!found) continue;
    return {
      available: true,
      face: mapRotatedFaceBox(found, rotation, input.width, input.height),
      rotation,
      faces: boxes.length,
    };
  }
  return { available: true, face: null, faces: 0 };
}

/**
 * Stage the plate bytes (named by content, so the same plate is staged once) and find its face.
 * `available: false` when ComfyUI or the FaceAnalysis pack is missing — the caller keeps its old
 * crop without flagging the plate.
 */
export async function locateFaceInComfy(
  input: (
    | {
        bytes: Uint8Array;
        /** What the bytes are made from: their copy in ComfyUI is recorded as made from it. */
        madeFrom: UploadMadeFrom;
        imageUrl?: undefined;
      }
    | { bytes?: undefined; imageUrl: string }
  ) & {
    mimeType?: string;
    width: number;
    height: number;
    comfyUrl?: string;
    /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
    signal?: AbortSignal;
  }
): Promise<FaceLocateResult> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const direct = await locateFaceDirect(baseUrl, input);
  if (direct) return direct;
  const checks = await Promise.all(
    ['FaceAnalysisModels', 'FaceBoundingBox', 'PreviewAny', 'ImageRotate'].map(name =>
      checkComfyNode(baseUrl, [name])
    )
  );
  const [models, box, preview, rotate] = checks.map(foundComfyNode);
  if (!models || !box || !preview) {
    return {
      available: false,
      reason: comfyNodeAbsentReason(
        checks.slice(0, 3),
        'the face-finding nodes',
        'Finding the face needs ComfyUI_FaceAnalysis (cubiq) with insightface in ComfyUI.'
      ),
    };
  }
  let imageName: string;
  if (input.bytes) {
    const staged = await uploadComfyInputContent({
      baseUrl,
      bytes: input.bytes,
      filename: 'face-locate.png',
      mimeType: input.mimeType,
      madeFrom: input.madeFrom,
      timeoutMs: 30000,
    });
    imageName = staged.subfolder ? `${staged.subfolder}/${staged.name}` : staged.name;
  } else {
    const ref = input.imageUrl ? parseComfyViewRef(input.imageUrl) : null;
    if (!ref) return { available: false, reason: 'The plate is not a ComfyUI image.' };
    imageName = await stageComfyImageAsInput(baseUrl, ref, 'face-locate');
  }
  const rotations = rotate ? FACE_LOCATE_ROTATIONS : (['none'] as const);
  for (const rotation of rotations) {
    let texts: unknown[][] | undefined;
    try {
      const run = await runComfyUtilityGraph({
        baseUrl,
        label: 'face-locate',
        priority: 'check',
        timeoutMs: 60_000,
        signal: input.signal,
        prompt: buildFaceLocateGraph({ imageName, rotation }),
        read: readBoxTexts,
      });
      texts = run.result;
    } catch (error) {
      // FaceBoundingBox raises when it finds no face: try the next turn.
      if (error instanceof Error && /no face|failed in ComfyUI/i.test(error.message)) continue;
      throw error;
    }
    const boxes = parseFaceBoxLists(texts);
    const found = largestFaceBox(boxes);
    if (!found) continue;
    return {
      available: true,
      face: mapRotatedFaceBox(found, rotation, input.width, input.height),
      rotation,
      faces: boxes.length,
    };
  }
  return { available: true, face: null, faces: 0 };
}

/**
 * Every face in a picture already in ComfyUI's input folder (upright only), largest first — Make
 * longer's two-person parts give H3 each person's face (M11 T21). Empty when none is found or
 * the FaceAnalysis pack is missing.
 */
export async function locateFacesInComfy(input: {
  imageName: string;
  comfyUrl?: string;
  /** How long to wait for ComfyUI (default 60 s; the check runs after the job running now). */
  timeoutMs?: number;
  /** Throw when the check fails or times out, instead of answering "no faces". */
  throwOnFailure?: boolean;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
}): Promise<FaceBox[]> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const [models, box, preview] = await Promise.all([
    resolveComfyNode(baseUrl, ['FaceAnalysisModels']),
    resolveComfyNode(baseUrl, ['FaceBoundingBox']),
    resolveComfyNode(baseUrl, ['PreviewAny']),
  ]);
  if (!models || !box || !preview) return [];
  try {
    const run = await runComfyUtilityGraph({
      baseUrl,
      label: 'face-locate',
      priority: 'check',
      timeoutMs: input.timeoutMs ?? 60_000,
      signal: input.signal,
      prompt: buildFaceLocateGraph({ imageName: input.imageName, rotation: 'none' }),
      read: readBoxTexts,
    });
    return parseFaceBoxLists(run.result).sort((a, b) => b.width * b.height - a.width * a.height);
  } catch (error) {
    rethrowIfAbandoned(error);
    if (input.throwOnFailure) throw error;
    return [];
  }
}
