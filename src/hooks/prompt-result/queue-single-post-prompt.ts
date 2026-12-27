import { queueRatingOf } from '@/lib/adult/queue-rating';
import type { MutableRefObject } from 'react';
import type { ComfyImageModel } from '@/lib/comfy-models/client';
import type { WorkflowParamValues } from '@/lib/comfyui/config';
import { rememberedSamplerOverrides } from '@/lib/history/sampler-memory';
import {
  resolveSharedEffectiveSessionLoraIds,
  resolveSharedEffectiveSessionLoraStrengthOverrides,
} from '@/lib/comfyui/settings';
import { loadSettingsCache } from '@/lib/settings/cache';
import { queuedTakeModel } from '@/lib/queue/tool-model';
import { engineDisplayName, isCloudEngine, parseEngineId } from '@/lib/engine/capabilities';
import {
  loadEngineSettings,
  resolveCloudEngineHost,
  resolveCloudQueueExtras,
  resolveCloudQueueModel,
} from '@/lib/engine/settings';
import { workshopCropToApi } from '@/lib/engine/diffusers-defaults';
import { formatDiffusersQueueRouting } from '@/lib/engine/diffusers-workflow-support';
import { comfyOnlyStatusNote, comfyOnlyTakeNote } from '@/lib/engine/play-tools';
import { rememberQueueNotes } from '@/lib/queue/queue-notes';
import { toastQueueOutcome } from '@/lib/app/toast';
import { joinQueueStatusNotes } from '@/lib/queue/status-notes';
import { VRAM_DOWNGRADE_NOTE } from '@/lib/queue/quality-profile';
import { dispatchWebhook } from '@/lib/settings/webhook-settings';
import { markOnboardingFirstQueue } from '@/lib/app/onboarding-hooks';
import type {
  ComfyUiTrackerApi,
  SendComfyUiOptions,
  TrackComfyUiJobInput,
} from '@/hooks/prompt-result/comfy-ui-types';
import type { EngineId } from '@/lib/engine/types';

type QueueRuntime = Awaited<
  ReturnType<typeof import('@/lib/comfyui/runtime-for-model').resolveRuntimeForQueueAsync>
>;

export async function postQueueSinglePrompt(input: {
  engineAdapter: ReturnType<typeof import('@/lib/engine').getEngineAdapter>;
  /** The page's tool (its queue config): Short, Shot, Film, Outfit and Story say they rendered on ComfyUI. */
  pageTool?: string;
  preparedPrompt: string;
  negativePrompt: string | undefined;
  queueModel: ComfyImageModel;
  configModel: ComfyImageModel;
  effectiveTool: string;
  queueParams: WorkflowParamValues;
  runtime: QueueRuntime | undefined;
  effectiveQualityProfile: import('@/lib/queue/quality-profile').QueueQualityProfile;
  inputImageFilename: string | undefined;
  inputImageFilenames: string[];
  clipMode: import('@/lib/video/clip-mode').VideoClipMode | undefined;
  parentVideoUrl: string | undefined;
  previewComfyUrlHint: string | undefined;
  resolvedHistoryId: string | undefined;
  options: SendComfyUiOptions | undefined;
  vramGuard: { downgraded: boolean };
  tracker: Pick<ComfyUiTrackerApi, 'setComfyUiStatus' | 'setComfyUiJob' | 'trackComfyUiJob'>;
  identityRelocateAttemptRef: MutableRefObject<boolean>;
}): Promise<string | undefined> {
  const {
    engineAdapter,
    preparedPrompt,
    negativePrompt,
    queueModel,
    configModel,
    effectiveTool,
    queueParams,
    runtime,
    effectiveQualityProfile,
    inputImageFilename,
    inputImageFilenames,
    clipMode,
    parentVideoUrl,
    previewComfyUrlHint,
    resolvedHistoryId,
    options,
    vramGuard,
    tracker,
    identityRelocateAttemptRef,
  } = input;

  const { setComfyUiStatus, setComfyUiJob, trackComfyUiJob } = tracker;
  const engineSettings = loadEngineSettings();
  const cloudEngine = isCloudEngine(engineAdapter.id);
  const { cloudNativeExtendEngines } = await import('@/lib/video/clip-mode');
  const nativeExtend = clipMode === 'extend' && cloudNativeExtendEngines(engineAdapter.id);
  const usesInitImage = Boolean(inputImageFilename) && clipMode !== 't2v' && !nativeExtend;

  if (options?.stillWanted?.() === false) {
    setComfyUiStatus(null);
    return undefined;
  }
  const rating = queueRatingOf({ rating: options?.rating, tool: input.pageTool ?? effectiveTool });
  const queued = await engineAdapter.postPrompt({
    prompt: preparedPrompt,
    negativePrompt,
    model: cloudEngine
      ? resolveCloudQueueModel(engineAdapter.id, effectiveTool, {
          hasInputImage: usesInitImage,
          clipMode,
        })
      : queueModel,
    params: queueParams,
    front: true,
    ...(rating ? { rating } : {}),
    ...(options?.repeatOf?.trim() ? { repeatOf: options.repeatOf.trim() } : {}),
    ...(cloudEngine
      ? {
          ...resolveCloudQueueExtras(engineAdapter.id, {
            hasInputImage: usesInitImage,
            inputImageFilename: nativeExtend || clipMode === 't2v' ? undefined : inputImageFilename,
            inputImageFilenames:
              nativeExtend || clipMode === 't2v' ? undefined : inputImageFilenames,
            tool: effectiveTool,
            clipMode,
            videoUrl: nativeExtend ? parentVideoUrl : undefined,
          }),
          qualityProfile: effectiveQualityProfile,
        }
      : engineAdapter.id === 'diffusers'
        ? {
            engineUrl: engineSettings.diffusersApiUrl,
            workshopCrop: workshopCropToApi(loadSettingsCache().shared.diffusersWorkshopCrop),
            modelCheckpointMap: loadSettingsCache().shared.modelCheckpointMap,
            qualityProfile: effectiveQualityProfile,
            hasInputImage: Boolean(inputImageFilename),
          }
        : runtime
          ? { comfy: runtime }
          : {}),
  });

  try {
    if (!queued.ok || !queued.promptId) {
      const error = new Error(
        queued.error ?? `${engineDisplayName(engineAdapter.id)} queue failed.`
      );
      if (queued.href?.trim()) {
        (error as Error & { href?: string }).href = queued.href.trim();
      }
      throw error;
    }

    const actualEngineId: EngineId = parseEngineId(queued.engineId) ?? engineAdapter.id;
    // The take's notes: the VRAM guard's drop to Final first (audit B1), as runs say it.
    const takeNotes = [
      ...(vramGuard.downgraded ? [VRAM_DOWNGRADE_NOTE] : []),
      ...(queued.queueNotes ?? []),
    ];
    if (takeNotes.length) options?.onQueueNotes?.(takeNotes);
    // The engine setting isn't ComfyUI, but this page's takes render there (engine/play-tools.ts):
    // the status line says so, and the take keeps the longer note with the queue's own.
    const comfyOnly = comfyOnlyStatusNote(input.pageTool, engineSettings.engine);
    const comfyOnlyTake = comfyOnlyTakeNote(input.pageTool, engineSettings.engine);
    if (comfyOnlyTake) {
      rememberQueueNotes(queued.promptId, [...(queued.queueNotes ?? []), comfyOnlyTake]);
    }
    const routing = formatDiffusersQueueRouting({
      preferredEngineId: engineAdapter.id,
      actualEngineId,
      workflowSource: queued.workflowSource,
      family: queued.family,
      diffusersFallbackReason: queued.diffusersFallbackReason,
    });

    setComfyUiStatus(
      joinQueueStatusNotes(
        [
          `prompt_id ${queued.promptId}`,
          queueModel !== configModel ? `as ${queueModel}` : null,
          queued.workflowSource ? `workflow: ${queued.workflowSource}` : null,
          routing.statusNote,
          negativePrompt ? 'with negative' : null,
          ...(queued.queueNotes ?? []),
          options?.identityLock && cloudEngine
            ? `identity lock · cloud face-ref ${Number(options.identityLockStrength ?? 0.5).toFixed(2)}`
            : options?.identityLock && queueParams.ipAdapterImageFilename
              ? `identity lock · ${
                  queueParams.identityKind === 'instantid'
                    ? 'InstantID'
                    : queueParams.identityKind === 'pulid'
                      ? 'PuLID'
                      : queueParams.identityKind === 'auto'
                        ? 'InstantID/PuLID auto'
                        : 'IP-Adapter'
                } ${Number(queueParams.ipAdapterStrength ?? 0.5).toFixed(2)}`
              : null,
        ],
        {
          model: queueModel,
          qualityProfile: runtime?.queueQualityProfile,
          tool: effectiveTool,
          vramDowngraded: vramGuard.downgraded,
          samplerMemory: Object.keys(rememberedSamplerOverrides(queueModel)).length > 0,
          hasInputImage: Boolean(inputImageFilename),
          comfyUrl: queued.engineUrl,
        }
      )
    );
    toastQueueOutcome({
      ok: true,
      // No job id: it means nothing to the reader, and the Queue page lists the job.
      text: `Queued to ${engineDisplayName(actualEngineId)}`,
      href: '/gallery',
    });

    setComfyUiJob({
      promptId: queued.promptId,
      status: 'pending',
      statusMessage: [
        `Submitted to ${engineDisplayName(actualEngineId)}`,
        comfyOnly,
        routing.statusNote,
      ]
        .filter(Boolean)
        .join(' · '),
      comfyUrl: queued.engineUrl,
      engineId: actualEngineId,
    });

    const trackInput: TrackComfyUiJobInput = {
      promptId: queued.promptId,
      prompt: preparedPrompt,
      negativePrompt,
      tool: effectiveTool,
      comfyUrl:
        queued.engineUrl ??
        previewComfyUrlHint ??
        (cloudEngine
          ? resolveCloudEngineHost(engineAdapter.id)
          : actualEngineId === 'diffusers'
            ? 'http://127.0.0.1:8190'
            : 'http://127.0.0.1:8188'),
      clientId: queued.clientId,
      historyId: resolvedHistoryId,
      queueParams,
      workflowJson: runtime?.workflowJson,
      parentGalleryEntryId: options?.parentGalleryEntryId,
      characterId: options?.characterId,
      lookId: options?.lookId,
      derivedKind: options?.derivedKind,
      sourceImageUrl:
        options?.sourceImageUrl || options?.controlImageUrl || options?.inputImageUrl || undefined,
      queueQualityProfile: runtime?.queueQualityProfile ?? effectiveQualityProfile,
      model: cloudEngine
        ? resolveCloudQueueModel(engineAdapter.id, effectiveTool, {
            hasInputImage: usesInitImage,
            clipMode,
          })
        : queuedTakeModel(options?.queueModel ?? configModel, queueModel),
      sessionActiveLoraIds:
        options?.sessionActiveLoraIds ?? resolveSharedEffectiveSessionLoraIds(queueModel),
      sessionLoraStrengthOverrides: resolveSharedEffectiveSessionLoraStrengthOverrides(queueModel),
      engineId: actualEngineId,
      mood: options?.rating,
      ...(options?.adultGate
        ? {
            adultCheck: {
              state: 'pending' as const,
              ...(options.adultGate.strong ? { strong: true } : {}),
              ...(options.adultGate.covered ? { covered: true } : {}),
              ...(options.adultGate.backdrop ? { backdrop: true } : {}),
              at: Date.now(),
            },
          }
        : {}),
    };
    trackComfyUiJob(trackInput);
    queued.releaseLiveSocket();
    markOnboardingFirstQueue();
    identityRelocateAttemptRef.current = false;
    void dispatchWebhook({
      event: 'comfyui.job.queued',
      promptId: queued.promptId,
      prompt: preparedPrompt,
      negativePrompt,
      model: queueModel,
      tool: effectiveTool,
      status: 'queued',
      queueParams,
      completedAt: Date.now(),
    });
    return queued.promptId;
  } catch (queueError) {
    queued.releaseLiveSocket();
    throw queueError;
  }
}
