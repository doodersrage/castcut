/**
 * Server-only: count faces, hands, bodies and limbs on a two-person intimate still in one
 * check-priority ComfyUI graph (duo-still-check.ts). Needs DWPose (comfyui_controlnet_aux), the
 * Impact Pack's Ultralytics detector with its face and hand models, and core PreviewAny; reports
 * `available: false` (never throws) when any is missing, so the Two takes ordering switches
 * itself off for the session.
 */

import {
  checkComfyNode,
  comfyBaseUrl,
  comfyNodeAbsentReason,
  foundComfyNode,
  parseComfyViewRef,
  runComfyUtilityGraph,
  stageComfyImageAsInput,
  type ComfyNodeCheck,
  type ComfyNodeInfo,
} from '@/lib/comfyui/comfy-utility-graph-server';
import { buildDetectorInputs } from '@/lib/pose/detect-server';
import {
  castcutCanAnalyze,
  castcutDuoCounts,
  castcutRoutes,
  recordCastcutFallback,
  type CastcutDuoCounts,
} from '@/lib/castcut/routes-server';
import {
  buildDuoCountGraph,
  DUO_COUNT_NODES,
  DUO_COUNT_READ_IDS,
  DUO_COUNT_THRESHOLD,
  DUO_FACE_MODEL,
  DUO_HAND_MODEL,
  DUO_PENIS_MODEL,
  DUO_VAGINA_MODEL,
  readDuoCountReplies,
  type DuoStillCheckResult,
} from '@/lib/checks/duo-still-check';

export type { DuoStillCheckResult };

/** The pack's reply in the shape the count graph's outputs have, for readDuoCountReplies. */
export function duoCountOutputsFromPack(reply: CastcutDuoCounts): Record<string, unknown> {
  const outputs: Record<string, unknown> = {
    [DUO_COUNT_READ_IDS.pose]: { openpose_json: [reply.openposeJson] },
  };
  for (const key of ['faces', 'hands', 'penises', 'vaginas'] as const) {
    const count = reply.counts[key];
    if (typeof count === 'number') outputs[DUO_COUNT_READ_IDS[key]] = { text: [String(count)] };
  }
  return outputs;
}

const DETECTOR_NODES = ['DWPreprocessor', 'OpenposePreprocessor'] as const;

/** The model files UltralyticsDetectorProvider offers (its `model_name` combo). */
export function ultralyticsModels(info: ComfyNodeInfo): string[] {
  const spec = info.input?.required?.model_name;
  const [type, config] = spec ?? [];
  const options = Array.isArray(type)
    ? type
    : (config as { options?: unknown } | undefined)?.options;
  return Array.isArray(options) ? options.map(String) : [];
}

/** The face or hand model missing from the models on offer (none listed: not known missing). */
function duoModelMissing(models: string[]): string | null {
  if (models.length === 0) return null;
  return [DUO_FACE_MODEL, DUO_HAND_MODEL].find(model => !models.includes(model)) ?? null;
}

/** The optional part models on offer. */
function duoParts(models: string[]) {
  return {
    penis: models.includes(DUO_PENIS_MODEL),
    vagina: models.includes(DUO_VAGINA_MODEL),
  };
}

/** The models the pack's duo-counts op is sent, as the count graph uses them. */
function duoPackModels(parts: ReturnType<typeof duoParts>) {
  return {
    faces: { model: DUO_FACE_MODEL, segm: false },
    hands: { model: DUO_HAND_MODEL, segm: false },
    ...(parts.penis ? { penises: { model: DUO_PENIS_MODEL, segm: true } } : {}),
    ...(parts.vagina ? { vaginas: { model: DUO_VAGINA_MODEL, segm: true } } : {}),
  };
}

export async function countDuoStillInComfy(input: {
  imageUrl: string;
  comfyUrl?: string;
  timeoutMs?: number;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
}): Promise<DuoStillCheckResult> {
  const ref = parseComfyViewRef(input.imageUrl);
  if (!ref) {
    return { available: false, reason: 'Still is not a ComfyUI image.' };
  }
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  // A node ComfyUI confirmed missing switches the check off; one it didn't answer (slow, down)
  // throws instead — the route answers 502 and the next pair is still counted (#294).
  const absent = (check: ComfyNodeCheck, what: string, missing: string) => {
    if (check.state === 'unknown') throw new Error(comfyNodeAbsentReason(check, what, missing));
    return { available: false as const, reason: missing };
  };
  // The pack counts in-process (no queue wait behind a render); the graph is the fallback. The
  // pack needs only the model files on offer: the graph's own node lookups wait until it fails.
  if (castcutCanAnalyze(await castcutRoutes(baseUrl), 'duo-counts')) {
    const offered = foundComfyNode(await checkComfyNode(baseUrl, ['UltralyticsDetectorProvider']));
    const models = offered ? ultralyticsModels(offered.info) : [];
    // No model list, or the face or hand model missing: the lookups below say why.
    if (offered && !duoModelMissing(models)) {
      try {
        const reply = await castcutDuoCounts(baseUrl, {
          image: ref,
          threshold: DUO_COUNT_THRESHOLD,
          timeoutMs: input.timeoutMs,
          models: duoPackModels(duoParts(models)),
        });
        const counts = reply ? readDuoCountReplies(duoCountOutputsFromPack(reply)) : null;
        if (counts) return { available: true, counts };
      } catch (error) {
        console.warn('Castcut duo counts failed; counting with a graph:', error);
      }
      recordCastcutFallback('duo-counts');
    }
  }
  const detectorCheck = await checkComfyNode(baseUrl, DETECTOR_NODES);
  const detector = foundComfyNode(detectorCheck);
  if (!detector) {
    return absent(
      detectorCheck,
      'DWPose',
      'DWPose not installed in ComfyUI (comfyui_controlnet_aux).'
    );
  }
  const preview = await checkComfyNode(baseUrl, ['PreviewAny']);
  if (preview.state !== 'found') {
    return absent(preview, 'PreviewAny', 'PreviewAny not in this ComfyUI (update ComfyUI).');
  }
  let ultralytics: ComfyNodeInfo | null = null;
  for (const node of DUO_COUNT_NODES) {
    const check = await checkComfyNode(baseUrl, [node]);
    const found = foundComfyNode(check);
    if (!found) {
      return absent(check, node, `${node} not installed in ComfyUI (Impact Pack).`);
    }
    if (node === 'UltralyticsDetectorProvider') ultralytics = found.info;
  }
  const models = ultralytics ? ultralyticsModels(ultralytics) : [];
  const missingModel = duoModelMissing(models);
  if (missingModel) {
    return {
      available: false,
      reason: `${missingModel} missing from ComfyUI's models/ultralytics.`,
    };
  }
  const parts = duoParts(models);
  const imageName = await stageComfyImageAsInput(baseUrl, ref, 'duo-count');
  const run = await runComfyUtilityGraph({
    baseUrl,
    label: 'duo-count',
    priority: 'check',
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    prompt: buildDuoCountGraph({
      imageName,
      detectorNode: detector.node,
      // Body only: hands come from the hand model, the face from the face model.
      detectorInputs: image => ({
        ...buildDetectorInputs(detector.info, image),
        detect_hand: 'disable',
      }),
      parts,
    }),
    read: entry => (entry.status?.completed ? entry.outputs : undefined),
  });
  // ComfyUI re-runs nothing it has cached: a second identical graph (the same staged still,
  // the same DWPose inputs) comes back without the DWPose `openpose_json`, so the body counts
  // read null and only the face / hand counts tell (seen live 2026-10-05). Each pair is counted
  // once, so this only touches a replay.
  const counts = run.result ? readDuoCountReplies(run.result) : null;
  if (!counts) {
    return {
      available: false,
      reason: 'The count graph ran but reported nothing (update the Impact Pack).',
    };
  }
  return { available: true, counts };
}
