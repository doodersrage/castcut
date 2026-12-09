/**
 * Server-only: probe ComfyUI (object_info) and the local ffmpeg for Play's optional checks.
 */

import { managerInstalledNames } from '../comfyui/node-pack-catalog';
import { probeFilmScore } from '../film/score-server';
import { isLlmEnabled } from '@/lib/llm/client';
import { detectVisionModel } from '@/lib/vision/model-auto';
import { detectLmStudio } from '@/lib/vision/model-download-server';
import { comfyBaseUrl, resolveComfyNode } from '@/lib/comfyui/comfy-utility-graph-server';
import {
  ffmpegHasDrawtext,
  resolveFfmpegBinary,
  resolveFilmFontFile,
} from '@/lib/video/server-encode';
import { parseComfyUiSystemStats } from '@/lib/castcut/nodes-setup';
import { buildPlayChecksReadiness, type PlayChecksReadiness } from '@/lib/play/checks-readiness';

async function comfyReachable(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/system_stats`, { signal: AbortSignal.timeout(5000) });
    return response.ok;
  } catch {
    return false;
  }
}

export async function probePlayChecksReadiness(
  comfyUrl?: string,
  options?: { sessionVisionModel?: string }
): Promise<PlayChecksReadiness> {
  const baseUrl = comfyBaseUrl(comfyUrl);
  const reachable = await comfyReachable(baseUrl);
  const [pose, models, distance, previewAny] = reachable
    ? await Promise.all([
        resolveComfyNode(baseUrl, ['DWPreprocessor', 'OpenposePreprocessor'], { fresh: true }),
        resolveComfyNode(baseUrl, ['FaceAnalysisModels'], { fresh: true }),
        resolveComfyNode(baseUrl, ['FaceEmbedDistance'], { fresh: true }),
        resolveComfyNode(baseUrl, ['PreviewAny'], { fresh: true }),
      ])
    : [null, null, null, null];
  const reactor = reachable
    ? await resolveComfyNode(baseUrl, ['ReActorRestoreFace'], { fresh: true })
    : null;
  const [installedPacks, system] = reachable
    ? await Promise.all([readInstalledPacks(baseUrl), readSystem(baseUrl)])
    : [null, null];
  const ffmpeg = await resolveFfmpegBinary();
  const drawtext = ffmpeg ? await ffmpegHasDrawtext(ffmpeg) : false;
  const font = drawtext ? Boolean(await resolveFilmFontFile()) : false;
  const sessionVision = options?.sessionVisionModel?.trim();
  const envVision = process.env.LLM_VISION_MODEL?.trim();
  const llmEnabled = isLlmEnabled();
  const detected =
    llmEnabled && !sessionVision && !envVision ? await detectVisionModel() : undefined;
  const model = sessionVision || envVision || detected;
  const vision = {
    llmEnabled,
    model,
    lmStudio: llmEnabled && !model ? Boolean(await detectLmStudio()) : false,
    source: sessionVision
      ? ('session' as const)
      : envVision
        ? ('env' as const)
        : detected
          ? ('detected' as const)
          : undefined,
  };
  return buildPlayChecksReadiness({
    comfyReachable: reachable,
    poseNode: pose?.node ?? null,
    faceNodes: {
      models: Boolean(models),
      distance: Boolean(distance),
      previewAny: Boolean(previewAny),
    },
    ffmpeg: { available: Boolean(ffmpeg), drawtext, font },
    vision,
    installedPacks,
    system,
    faceRestore: reachable
      ? { node: Boolean(reactor), models: restoreModelOptions(reactor?.info) }
      : null,
    filmScore: reachable ? await probeFilmScore(baseUrl, { fresh: true }) : null,
    pictureCheck: await pictureCheckStatus(),
  });
}

/** The picture check's state (nudity-classifier-server.ts); null when it can't be asked. */
async function pictureCheckStatus() {
  try {
    const { nudityClassifierStatus, nudityModelStatus } =
      await import('@/lib/adult/nudity-classifier-server');
    const model = await nudityModelStatus();
    return {
      ...nudityClassifierStatus(),
      model: { state: model.state, files: model.files, lastError: model.lastError },
    };
  } catch {
    return null;
  }
}

async function getJson(url: string): Promise<unknown | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/**
 * Packs ComfyUI-Manager lists as installed and enabled, to tell "not installed" from "installed
 * but its nodes did not load" (ComfyUI_FaceAnalysis without InsightFace). Null without a Manager.
 */
export function installedCheckPacks(
  payload: unknown
): { faceAnalysis: boolean; controlnetAux: boolean } | null {
  const enabled = managerInstalledNames(payload);
  if (!enabled) return null;
  return {
    faceAnalysis: enabled.has('comfyui_faceanalysis'),
    controlnetAux: enabled.has('comfyui_controlnet_aux'),
  };
}

async function readInstalledPacks(baseUrl: string) {
  const payload =
    (await getJson(`${baseUrl}/api/customnode/installed`)) ??
    (await getJson(`${baseUrl}/customnode/installed`));
  return installedCheckPacks(payload);
}

async function readSystem(baseUrl: string) {
  const info = parseComfyUiSystemStats(await getJson(`${baseUrl}/system_stats`));
  return info ? { os: info.os, embeddedPython: info.embeddedPython } : null;
}

/** The restore models ReActorRestoreFace offers (its `model` combo), without "none". */
export function restoreModelOptions(info: unknown): string[] {
  const spec = (info as { input?: { required?: Record<string, unknown> } } | undefined)?.input
    ?.required?.model;
  if (!Array.isArray(spec)) return [];
  const raw = Array.isArray(spec[0])
    ? spec[0]
    : (spec[1] as { options?: unknown } | undefined)?.options;
  return Array.isArray(raw)
    ? raw.filter((name): name is string => typeof name === 'string' && name !== 'none')
    : [];
}
