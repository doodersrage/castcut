import type { ComfyImageModel } from '@/lib/comfy-models/client';
import { engineIdForTool } from '@/lib/engine/play-tools';
import type { WorkflowParamValues } from '@/lib/comfyui/config';
import { loadSettingsCache } from '@/lib/settings/cache';
import { resolveQueueParams } from '@/lib/queue/params-settings';
import type { SendComfyUiOptions } from '@/hooks/prompt-result/comfy-ui-types';
import { PLAY_FACE_CROP_CANVAS } from '@/lib/plate/render-size';
import { queuePictureRolesByFilename } from '@/lib/workflow/picture-roles';

export async function buildQueueSingleParams(input: {
  config: { tool: string };
  options?: SendComfyUiOptions;
  queueModel: ComfyImageModel;
  effectiveTool: string;
  workflow?: Record<string, unknown>;
  effectiveQualityProfile: import('@/lib/queue/quality-profile').QueueQualityProfile;
  inputImageFilename?: string;
  inputImageFilenames: string[];
  maskImageFilename?: string;
  controlImageFilename?: string;
  controlImageFilenames: string[];
  uploadedFigureSize?: { width: number; height: number };
  pluginDenoise?: string | number;
  pluginCfg?: string | number;
  /** Settings passed in (the server's synced copies, FINISHING_PLAN Phase 3); this browser's when absent. */
  settings?: NonNullable<
    import('@/lib/queue/params-settings').ResolveQueueParamsOptions['settings']
  >;
}): Promise<WorkflowParamValues> {
  const {
    options,
    queueModel,
    effectiveTool,
    workflow,
    effectiveQualityProfile,
    inputImageFilename,
    inputImageFilenames,
    maskImageFilename,
    controlImageFilename,
    controlImageFilenames,
    uploadedFigureSize,
    pluginDenoise,
    pluginCfg,
  } = input;

  const queueParams = resolveQueueParams({
    model: queueModel,
    tool: effectiveTool,
    base: options?.seed
      ? { ...options?.queueParamsBase, seed: options.seed }
      : options?.queueParamsBase,
    workflow,
    inputImageFilename,
    inputImageFilenames: inputImageFilenames.some(Boolean) ? inputImageFilenames : undefined,
    maskImageFilename,
    controlImageFilename,
    controlImageFilenames: controlImageFilenames.length > 0 ? controlImageFilenames : undefined,
    qualityProfile: effectiveQualityProfile,
    resolutionSizeTier: options?.resolutionSizeTier,
    resolutionOrientation: options?.resolutionOrientation,
    preserveInputAspect: options?.preserveInputAspect,
    forceNewSeed: !options?.seed,
    // Cast-plate stills whose Image 1 went by filename (face crops) have no probed size. Per-tool
    // fixes (Day 852b2681, Story 10b24647) each missed the other path; default here so every
    // caller gets the plate's 3:4 portrait instead of the square sidebar latent.
    figurePixelSize:
      options?.figurePixelSize ??
      uploadedFigureSize ??
      (options?.castPlateReference === true ? { ...PLAY_FACE_CROP_CANVAS } : undefined),
    castPlateReference: options?.castPlateReference,
    ...(input.settings ? { settings: input.settings } : {}),
  });

  // The shared settings hold the active Cast's face: not this job's, when it is another Cast's.
  if (options?.otherCastActive && !options.queueParamsBase?.ipAdapterImageFilename) {
    delete queueParams.ipAdapterImageFilename;
    delete queueParams.ipAdapterImageFilenames;
  }

  // What each picture is (runDayTake's roles, positional like the pictures), by the name it was
  // uploaded under: the same map on the page and in a server run.
  const pictureRoles = queuePictureRolesByFilename(
    [inputImageFilename, ...inputImageFilenames.slice(1)],
    options?.inputImageRoles
  );
  if (pictureRoles) queueParams.inputImageRoles = pictureRoles;

  if (pluginDenoise != null && pluginDenoise.toString().trim() !== '') {
    const { resolveUserSamplerDenoiseOverride } = await import('@/lib/model/sampler-defaults');
    if (
      !resolveUserSamplerDenoiseOverride(
        (input.settings?.shared ?? loadSettingsCache().shared).modelSamplerOverrides
      )
    ) {
      queueParams.denoise = pluginDenoise;
    }
  }
  if (pluginCfg != null && pluginCfg.toString().trim() !== '') {
    queueParams.cfg = pluginCfg;
  }

  {
    const { ensureDistilledSamplerParams } = await import('@/lib/model/sampler-defaults');
    const { isQwenRapidAioModel, isWanRapidAioModel } =
      await import('@/lib/model/denoise-defaults');
    const { isQwenLightningModel, isWanLightningModel } =
      await import('@/lib/workflow/model-sampling-patch');
    const isDistilled =
      isQwenLightningModel(queueModel) ||
      isWanLightningModel(queueModel) ||
      isQwenRapidAioModel(queueModel) ||
      isWanRapidAioModel(queueModel);
    if (isDistilled) {
      Object.assign(queueParams, ensureDistilledSamplerParams(queueParams, queueModel));
      const { resolveDistilledQueueDenoise } = await import('@/lib/model/denoise-defaults');
      const { resolveUserSamplerDenoiseOverride } = await import('@/lib/model/sampler-defaults');
      const userDenoiseOverride = resolveUserSamplerDenoiseOverride(
        (input.settings?.shared ?? loadSettingsCache().shared).modelSamplerOverrides
      );
      const resolvedDenoise = resolveDistilledQueueDenoise(queueModel, {
        tool: effectiveTool,
        hasInputImage: Boolean(inputImageFilename),
        hasMaskImage: Boolean(maskImageFilename),
        paramsDenoise: queueParams.denoise,
        userDenoiseOverride,
      });
      if (resolvedDenoise != null) {
        queueParams.denoise = resolvedDenoise;
      }
    }
  }

  if (effectiveTool === 'compose') {
    const { isFluxKleinModel, isZImageModel } = await import('@/lib/model/denoise-defaults');
    const { isCloudEngine } = await import('@/lib/engine/capabilities');
    const cloudEngine = isCloudEngine(
      engineIdForTool(
        input.config.tool,
        (input.settings?.shared ?? loadSettingsCache().shared).inferenceEngine
      )
    );
    // Cloud face-ref uses ordered image refs + prompt instruction — never IP-Adapter patches.
    if (!cloudEngine && isFluxKleinModel(queueModel)) {
      const { buildComposeKleinQueuePatch } = await import('@/lib/prompt/compose-identity-lock');
      const kleinPatch = buildComposeKleinQueuePatch({
        model: queueModel,
        inputImageFilename,
        inputImageFilenames,
        identityLock: options?.identityLock === true,
        identityLockStrength: options?.identityLockStrength,
        identityKind: options?.identityKind,
      });
      if (kleinPatch) {
        Object.assign(queueParams, kleinPatch);
      }
    } else if (!cloudEngine && options?.identityLock && !isZImageModel(queueModel)) {
      const { buildComposeIdentityLockQueuePatch } =
        await import('@/lib/prompt/compose-identity-lock');
      const identityPatch = buildComposeIdentityLockQueuePatch({
        enabled: true,
        strength: options.identityLockStrength,
        identityKind: options.identityKind,
        inputImageFilename,
      });
      if (identityPatch) {
        Object.assign(queueParams, identityPatch);
      }
    }
  } else if (options?.identityLock) {
    const { isCloudEngine } = await import('@/lib/engine/capabilities');
    // The page tool's engine (engine/play-tools.ts): page and server alike, a Short take's
    // identity lock is ComfyUI's whatever Settings → Engine says.
    const engine = engineIdForTool(
      input.config.tool,
      (input.settings?.shared ?? loadSettingsCache().shared).inferenceEngine
    );
    if (!isCloudEngine(engine)) {
      const { buildComposeIdentityLockQueuePatch } =
        await import('@/lib/prompt/compose-identity-lock');
      const identityPatch = buildComposeIdentityLockQueuePatch({
        enabled: true,
        strength: options.identityLockStrength,
        identityKind: options.identityKind,
        inputImageFilename,
      });
      if (identityPatch) {
        Object.assign(queueParams, identityPatch);
      }
    }
  }

  return queueParams;
}
