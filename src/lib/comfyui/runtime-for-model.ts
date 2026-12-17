import { appFlag } from '../app/flags';
import { isH3Model } from '../engine/h3-renderer';
import { isFibo2Model } from '../engine/fibo2-renderer';
import { isLtx25Model } from '../video/ltx25-renderer';
import { poseModelFamily } from '../pose/pose-model-profile';
import {
  hasQwenImage21TurboCheckpoint,
  qwenImage21FastSampler,
  isQwenImage21NoctFastModel,
  isQwenImage21NoctModel,
} from '../engine/qwen-image-21-renderer';
import type { ComfyImageModel } from '../comfy-models/client';
import {
  loadComfyWorkflowFiles,
  loadDeletedComfyWorkflowFiles,
  workflowFileDisplayName,
  mergeCustomWorkflowTokens,
  collectLightningLoraTokenFromWorkflowLibrary,
} from './workflow-files';
import {
  syncLightningLoraLibraryEntry,
  comfyUiSettingsToRuntime,
  loadComfyUiSettings,
} from './settings';
import { enrichLoraLibraryForUltraRealModel } from '../lora/ultrareal-amplifier-lora';
import { enrichLoraLibraryForKleinBaseModel } from '../lora/klein-realistic-detail-lora';
import type { ComfyUiSettings } from './settings';
import { loadSettingsCache, saveSharedSettings } from '../settings/cache';
import type { ComfyUiModelLists } from './object-info';
import {
  fetchComfyObjectInfoCached,
  readAnyCachedComfyObjectInfoModels,
  readCachedComfyObjectInfoModels,
} from './object-info-cache';
import {
  loaderMapsChanged,
  syncLoaderMapsFromInventory,
} from '../workflow/loader-map-inventory-sync';
import { resolveWorkflowForModel, resolveWorkflowForModelSelection } from '../model/workflow-map';
import { resolveSelectedWorkflowRuntime, getSelectedWorkflowFileId } from './runtime';
import type { ComfyUiRuntimeConfig } from './config';
import {
  DEFAULT_NEURAL_UPSCALE_TILE_SIZE,
  resolveQueueQualityProfile,
  normalizeQueueQualityProfile,
} from '../queue/quality-profile';
import { isVideoModel, resolveModelForQueueTool } from '../queue/tool-model';
import { workflowGraphIsVideo } from '../workflow/graph-kind';
import { rankWorkflowFilesForModel } from '../workflow/category-defaults';
import {
  extractWorkflowStackFingerprint,
  workflowStackMatchesModel,
} from '../workflow/stack-fingerprint';
import { isQwenLightningModel } from '../workflow/model-sampling-patch';
import { workflowHasLoraLoader } from '../workflow/lightning-queue';
import {
  applySystemWorkflowToRuntime,
  usesSystemWorkflowPath,
  sharedHasEditSource,
} from '../workflow/system-workflow-runtime';
import { resolveIdentityLockApiUrl } from '../character/identity-lock-host';

export { resolveIdentityLockApiUrl } from '../character/identity-lock-host';

// Cache for parsed workflow JSON — avoids redundant parse on same string across model checks.
const _workflowParseCache = new Map<string, Record<string, unknown>>();
function getWorkflowParsed(workflowJson: string): Record<string, unknown> | null {
  if (!workflowJson || typeof workflowJson !== 'string') return null;

  const key = workflowJson.length < 120 ? workflowJson : workflowJson.slice(0, 80);
  let cached = _workflowParseCache.get(key);

  // Verify the cached value came from the full string (key was a prefix).
  if (!cached) {
    try {
      cached = JSON.parse(workflowJson) as Record<string, unknown>;
      _workflowParseCache.set(key, cached);
    } catch {
      return null;
    }
  } else if (key !== workflowJson && workflowJson.length > 120) {
    // Key was a prefix — re-parse to verify content matches the full string.
    try {
      const full = JSON.parse(workflowJson) as Record<string, unknown>;
      _workflowParseCache.set(key, full);
      cached = full;
    } catch {
      return null;
    }
  }

  return cached ?? null;
}

export type ResolveRuntimeOptions = {
  ignoreManualWorkflow?: boolean;
  /** Live ComfyUI inventory — when set, system scaffolds/maps adapt to it. */
  inventory?: ComfyUiModelLists | null;
  /** Inventory for the Qwen-Image 2.1 Turbo checkpoint check only (fetched at queue time). */
  turboInventory?: ComfyUiModelLists | null;
  /**
   * Override the Shared session LoRA stack (e.g. gallery re-queue restoring the
   * stack recorded on the original entry).
   */
  sessionActiveLoraIds?: string[];
  /** Job-pinned strength tweaks (e.g. Story dips SNOFS when Image 3 pose must win). */
  sessionLoraStrengthOverrides?: import('../lora/stack').SessionLoraStrengthOverrides;
  /** Cast-locked queue (Day, Story): skip LoRAs whose Check on Cast says they change faces. */
  skipFaceChangingLoras?: boolean;
  /** Cap the Klein color anchor for this queue (kleinColorAnchorStrengthForTool). */
  kleinColorAnchorMax?: number;
  /**
   * The settings to resolve with, instead of this browser's stores (FINISHING_PLAN Phase 3,
   * step 6): the server passes its synced copies. With it, nothing is read from or saved to
   * browser storage, and the inventory isn't fetched — pass `inventory`.
   */
  settings?: RuntimeSettingsSource;
  /**
   * "Pick the best engine per pose" off: no still leaves the picked engine (qwenImage21KeepEngine).
   * Unset: this browser's answer (appFlag 'render.keepPickedEngine') — which the server, with no
   * Play features registered, never has: a server run passes its own setting here.
   */
  keepPickedEngine?: boolean;
};

/** What a queue's runtime is resolved from: the shared settings, workflow files, ComfyUI's. */
export type RuntimeSettingsSource = {
  shared: ReturnType<typeof loadSettingsCache>['shared'];
  workflowFiles: ReturnType<typeof loadComfyWorkflowFiles>;
  comfyUi: ComfyUiSettings;
  /**
   * The names of mapped or picked workflows missing from the library but in Recently deleted,
   * frozen at a run's Start (id → name): a take's note names the workflow, never its id.
   */
  deletedWorkflowNames?: Record<string, string>;
  /**
   * The Video tool has an init image (videoInitImageConfigured), frozen at a run's Start: the
   * system pack pick prefers an image-to-video pack, as on the page (settings-parity audit B6).
   */
  videoInitImage?: boolean;
};

const sharedOf = (options?: ResolveRuntimeOptions) =>
  options?.settings?.shared ?? loadSettingsCache().shared;
const workflowFilesOf = (options?: ResolveRuntimeOptions) =>
  options?.settings?.workflowFiles ?? loadComfyWorkflowFiles();

/**
 * Scan ComfyUI inventory and persist healed loader maps when system workflows
 * are enabled. Returns the models list (or null if unreachable).
 */
export async function scanAndAdaptSystemWorkflowInventory(input?: {
  comfyUrl?: string;
  persist?: boolean;
}): Promise<ComfyUiModelLists | null> {
  let models: ComfyUiModelLists | null = null;
  try {
    const payload = await fetchComfyObjectInfoCached({
      comfyUrl: input?.comfyUrl,
    });
    models = payload?.models ?? null;
  } catch {
    return null;
  }
  if (!models) {
    return null;
  }

  const shared = loadSettingsCache().shared;
  if (shared.useSystemWorkflows !== true) {
    return models;
  }

  const synced = syncLoaderMapsFromInventory({
    models,
    checkpointMap: shared.modelCheckpointMap,
    vaeMap: shared.modelVaeMap,
    upscaleMap: shared.modelUpscaleMap,
    controlNetMap: shared.modelControlNetMap,
    healMissing: true,
  });

  if (
    input?.persist !== false &&
    loaderMapsChanged(
      {
        checkpointMap: shared.modelCheckpointMap,
        vaeMap: shared.modelVaeMap,
        upscaleMap: shared.modelUpscaleMap,
        controlNetMap: shared.modelControlNetMap,
      },
      synced
    )
  ) {
    saveSharedSettings({
      ...shared,
      modelCheckpointMap: synced.modelCheckpointMap,
      modelVaeMap: synced.modelVaeMap,
      modelUpscaleMap: synced.modelUpscaleMap,
      modelControlNetMap: synced.modelControlNetMap,
    });
  }

  return models;
}
function resolveStackCompatibleWorkflowRuntime(
  model: ComfyImageModel,
  base: ComfyUiRuntimeConfig | undefined,
  workflowFiles: ReturnType<typeof loadComfyWorkflowFiles>,
  settings: RuntimeSettingsSource | undefined
): ComfyUiRuntimeConfig | undefined {
  if (!base?.workflowJson?.trim() || base.syncWorkflowLoadersToModel) {
    return base;
  }

  const fingerprint = extractWorkflowStackFingerprint(base.workflowJson);
  if (!fingerprint.isMixed && workflowStackMatchesModel(fingerprint, model)) {
    if (isQwenLightningModel(model)) {
      try {
        const parsed = getWorkflowParsed(base.workflowJson);
        if (parsed && workflowHasLoraLoader(parsed)) {
          return base;
        }
        // Queue prep inserts Lightning LoRA when the token is mapped on this file.
        const hasLightningToken =
          Boolean(
            [...(base.customTokens ?? []), ...(base.workflowCustomTokens ?? [])].some(
              entry => entry.token.trim() === '{{LORA_LIGHTNING}}' && entry.value.trim()
            )
          ) || base.workflowJson.includes('{{LORA_LIGHTNING}}');
        if (hasLightningToken) {
          return base;
        }
      } catch {
        return base;
      }
    } else {
      return base;
    }
  }

  const ranked = rankWorkflowFilesForModel(model, workflowFiles);
  const replacement = ranked.find(entry => {
    try {
      const candidate = extractWorkflowStackFingerprint(entry.file.workflowJson);
      if (candidate.isMixed || !workflowStackMatchesModel(candidate, model)) {
        return false;
      }
      if (isQwenLightningModel(model)) {
        const parsed = getWorkflowParsed(entry.file.workflowJson);
        if (!parsed) return false;
        return workflowHasLoraLoader(parsed);
      }
      return true;
    } catch {
      return false;
    }
  });
  if (!replacement) {
    return base;
  }

  const swapped = resolveSelectedWorkflowRuntime(replacement.file.id, settings);
  if (!swapped?.workflowJson?.trim()) {
    return base;
  }

  return {
    ...base,
    ...swapped,
    workflowJson: swapped.workflowJson,
    workflowOptimizedHash: swapped.workflowOptimizedHash,
    workflowOptimizedModel: swapped.workflowOptimizedModel,
    workflowOptimizedProfile: swapped.workflowOptimizedProfile,
  };
}

function attachLightningTokens(
  model: ComfyImageModel,
  customTokens: ComfyUiRuntimeConfig['customTokens'],
  workflowCustomTokens: ComfyUiRuntimeConfig['workflowCustomTokens']
): {
  customTokens: ComfyUiRuntimeConfig['customTokens'];
  workflowCustomTokens: ComfyUiRuntimeConfig['workflowCustomTokens'];
} {
  if (!isQwenLightningModel(model)) {
    return { customTokens, workflowCustomTokens };
  }
  const hasLightning = [...(customTokens ?? []), ...(workflowCustomTokens ?? [])].some(
    entry => entry.token.trim() === '{{LORA_LIGHTNING}}' && entry.value.trim()
  );
  if (hasLightning) {
    return { customTokens, workflowCustomTokens };
  }
  const fallback = collectLightningLoraTokenFromWorkflowLibrary(model);
  if (!fallback) {
    return { customTokens, workflowCustomTokens };
  }
  syncLightningLoraLibraryEntry(fallback.value);
  return {
    customTokens: mergeCustomWorkflowTokens(customTokens, [fallback]),
    workflowCustomTokens: mergeCustomWorkflowTokens(workflowCustomTokens, [fallback]),
  };
}

function loadComfyUiSettingsForModel(
  model: ComfyImageModel,
  inventory?: ComfyUiModelLists | null,
  given?: ComfyUiSettings
): ComfyUiSettings {
  const settings = given ?? loadComfyUiSettings();
  return {
    ...settings,
    loraLibrary: enrichLoraLibraryForKleinBaseModel(
      model,
      enrichLoraLibraryForUltraRealModel(model, settings.loraLibrary, inventory?.loras),
      inventory?.loras
    ),
  };
}

/**
 * Outfit try-ons on Klein 9B Distilled looked over-baked (hard contrast, crunchy skin and hair)
 * with the color anchor at the 0.45 default; at 0.1 they read as photos and keep their colours
 * (A/B on two try-ons x 2 seeds, 2026-10-08: anchor off cut edge energy 2.18 -> 1.53; the text
 * enhancer made no visible difference). The setting stays as it is for every other tool.
 */
export const FITTING_KLEIN_COLOR_ANCHOR_MAX = 0.1;

export function kleinColorAnchorStrengthForTool(
  strength: number | undefined,
  tool: string | undefined,
  max?: number
): number | undefined {
  const cap = tool === 'fitting' ? FITTING_KLEIN_COLOR_ANCHOR_MAX : max;
  if (typeof cap !== 'number') return strength;
  return Math.min(strength ?? 0.45, cap);
}

function sharedQueueFlags(
  shared: ReturnType<typeof loadSettingsCache>['shared'],
  model: ComfyImageModel,
  overrides?: Partial<ComfyUiRuntimeConfig>,
  tool?: string,
  anchorMax?: number
): ComfyUiRuntimeConfig {
  const profile = normalizeQueueQualityProfile(shared.queueQualityProfile);
  const isMax = profile === 'max';
  const preferredComfyHost = shared.preferredComfyHost?.trim() || undefined;
  const comfyPoolBusyThreshold =
    typeof shared.comfyPoolBusyThreshold === 'number' &&
    Number.isFinite(shared.comfyPoolBusyThreshold) &&
    shared.comfyPoolBusyThreshold >= 0
      ? shared.comfyPoolBusyThreshold
      : undefined;
  const identityUrl = resolveIdentityLockApiUrl(shared);
  return {
    directWorkflowPatching: shared.directWorkflowPatching !== false,
    syncWorkflowLoadersToModel: shared.syncWorkflowLoadersToModel === true,
    workflowQueueOptimize: shared.workflowQueueOptimize !== false,
    workflowGraphEnrich: shared.workflowGraphEnrich !== false,
    workflowSdxlRefinerEnrich: shared.workflowSdxlRefinerEnrich !== false,
    workflowNeuralUpscalePolish: isMax || shared.workflowNeuralUpscalePolish !== false,
    workflowSharpenAfterUpscale: isMax
      ? shared.workflowSharpenAfterUpscale !== false
      : shared.workflowSharpenAfterUpscale === true,
    compactDraftSaves: shared.compactDraftSaves !== false,
    kleinEnhancerEnabled: shared.kleinEnhancerEnabled !== false,
    kleinEnhancerIdentityPreset: shared.kleinEnhancerIdentityPreset,
    kleinEnhancerTextEnabled: shared.kleinEnhancerTextEnabled !== false,
    kleinEnhancerColorAnchorEnabled: shared.kleinEnhancerColorAnchorEnabled !== false,
    kleinEnhancerColorAnchorStrength: kleinColorAnchorStrengthForTool(
      shared.kleinEnhancerColorAnchorStrength,
      tool,
      anchorMax
    ),
    // The Upscale tile size the user set (the default 512 isn't sent: the server's default).
    ...(typeof shared.neuralUpscaleTileSize === 'number' &&
    Number.isInteger(shared.neuralUpscaleTileSize) &&
    shared.neuralUpscaleTileSize >= 0 &&
    shared.neuralUpscaleTileSize !== DEFAULT_NEURAL_UPSCALE_TILE_SIZE
      ? { neuralUpscaleTileSize: shared.neuralUpscaleTileSize }
      : {}),
    queueTargetModel: model,
    queueQualityProfile: profile,
    modelCheckpointMap: shared.modelCheckpointMap,
    modelVaeMap: shared.modelVaeMap,
    modelRefinerMap: shared.modelRefinerMap,
    modelUpscaleMap: shared.modelUpscaleMap,
    ...(preferredComfyHost ? { preferredComfyHost } : {}),
    comfyPoolLoadBalance: shared.comfyPoolLoadBalance !== false,
    ...(comfyPoolBusyThreshold != null ? { comfyPoolBusyThreshold } : {}),
    ...(Array.isArray(shared.comfyPoolUrls) && shared.comfyPoolUrls.length > 0
      ? { comfyPoolUrls: shared.comfyPoolUrls }
      : {}),
    ...overrides,
    ...(identityUrl ? { apiUrl: identityUrl } : {}),
  };
}

/**
 * The user's mapped or picked workflow (Settings' model → workflow map, the picker) that isn't in
 * the workflow files given (a run's bundle) or this browser's: its id, else undefined. A server
 * workflow (`server:`) is ComfyUI's own, not looked up here.
 */
export function missingUserWorkflow(
  model: ComfyImageModel,
  options?: ResolveRuntimeOptions
): string | undefined {
  const shared = sharedOf(options);
  const files = workflowFilesOf(options);
  const picked = options?.ignoreManualWorkflow
    ? undefined
    : options?.settings
      ? shared.selectedWorkflowFileId
      : getSelectedWorkflowFileId();
  for (const id of [resolveWorkflowForModel(model, shared.modelWorkflowMap), picked]) {
    const trimmed = id?.trim();
    if (!trimmed || trimmed.startsWith('server:')) continue;
    if (!files.some(file => file.id === trimmed)) return trimmed;
  }
  return undefined;
}

export function resolveRuntimeForModel(
  model: ComfyImageModel,
  tool?: string,
  options?: ResolveRuntimeOptions
): ComfyUiRuntimeConfig {
  const runtime = resolveRuntimeForModelOf(model, tool, options);
  // Never silent (#437 review): the take says the system workflow stood in for the user's —
  // by its name from Recently deleted when known, never its id.
  const missing = missingUserWorkflow(model, options);
  if (!missing) return runtime;
  const name = options?.settings
    ? options.settings.deletedWorkflowNames?.[missing]?.trim()
    : deletedWorkflowName(missing);
  return { ...runtime, workflowNotFound: missing, ...(name ? { workflowNotFoundName: name } : {}) };
}

/** A workflow's name in this browser's Recently deleted, or undefined. */
function deletedWorkflowName(id: string): string | undefined {
  const entry = loadDeletedComfyWorkflowFiles().find(item => item.file.id === id);
  return entry ? workflowFileDisplayName(entry.file) : undefined;
}

/**
 * For a run's bundle, at Start (run-bundle-client.ts): the names of the mapped or picked
 * workflows missing from the library but in Recently deleted, id → name.
 */
export function deletedWorkflowNamesFor(
  shared: RuntimeSettingsSource['shared'],
  workflowFiles: readonly { id: string }[]
): Record<string, string> {
  const ids = new Set(
    [...Object.values(shared.modelWorkflowMap ?? {}), shared.selectedWorkflowFileId]
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(id => id && !id.startsWith('server:') && !workflowFiles.some(file => file.id === id))
  );
  const names: Record<string, string> = {};
  for (const entry of loadDeletedComfyWorkflowFiles()) {
    if (ids.has(entry.file.id)) names[entry.file.id] = workflowFileDisplayName(entry.file);
  }
  return names;
}

function resolveRuntimeForModelOf(
  model: ComfyImageModel,
  tool?: string,
  options?: ResolveRuntimeOptions
): ComfyUiRuntimeConfig {
  const shared = sharedOf(options);
  const inventory =
    options?.inventory !== undefined
      ? options.inventory
      : options?.settings
        ? null
        : readCachedComfyObjectInfoModels();
  const videoRequest = tool === 'video' || isVideoModel(model);

  const resolveViaSystemPath = (): ComfyUiRuntimeConfig => {
    const workflowFiles = workflowFilesOf(options);
    // System packs replace workflow JSON / loader maps but must keep the session
    // LoRA stack from Settings — otherwise Lightning neutralize leaves style LoRAs
    // at 0 and sidebar picks never re-apply.
    const settingsRuntime = comfyUiSettingsToRuntime(
      loadComfyUiSettingsForModel(model, inventory, options?.settings?.comfyUi),
      {
        sessionActiveLoraIds: options?.sessionActiveLoraIds,
        sessionLoraStrengthOverrides: options?.sessionLoraStrengthOverrides,
        model,
        skipFaceChangingLoras: options?.skipFaceChangingLoras,
      }
    );
    const base = applySystemWorkflowToRuntime(
      model,
      shared,
      workflowFiles,
      sharedQueueFlags(
        shared,
        model,
        {
          loraLibrary: settingsRuntime?.loraLibrary,
          apiUrl: settingsRuntime?.apiUrl,
          ...(settingsRuntime?.customTokens?.length
            ? { customTokens: settingsRuntime.customTokens }
            : {}),
        },
        tool,
        options?.kleinColorAnchorMax
      ),
      inventory,
      {
        tool: videoRequest ? (tool ?? 'video') : tool,
        ...(options?.settings
          ? {
              comfyUi: options.settings.comfyUi,
              // The pack pick's edit source and init image from the given settings, not this
              // browser's stores (empty on the server: settings-parity audit B6).
              editSourceImage: sharedHasEditSource(shared),
              videoInitImage: options.settings.videoInitImage === true,
            }
          : {}),
      }
    );
    const lightning = attachLightningTokens(model, base.customTokens, base.workflowCustomTokens);
    return {
      ...base,
      ...(lightning.customTokens?.length ? { customTokens: lightning.customTokens } : {}),
      ...(lightning.workflowCustomTokens?.length
        ? { workflowCustomTokens: lightning.workflowCustomTokens }
        : {}),
    };
  };

  // System workflows for FLUX/Qwen/video: scored pack → scaffold. Unsupported
  // families (hybrid mode) fall through to mapped/manual resolution below.
  if (usesSystemWorkflowPath(shared, model)) {
    return resolveViaSystemPath();
  }

  const workflowFiles = workflowFilesOf(options);
  const selectionTool = videoRequest ? (tool ?? 'video') : tool;
  const manualId = options?.ignoreManualWorkflow
    ? undefined
    : options?.settings
      ? (shared.selectedWorkflowFileId ?? shared.selectedWorkflowPresetId)
      : getSelectedWorkflowFileId();
  const mappedId = resolveWorkflowForModel(model, shared.modelWorkflowMap);
  const autoId =
    shared.autoSelectWorkflowForModel !== false
      ? resolveWorkflowForModelSelection(model, {
          map: shared.modelWorkflowMap,
          workflowFiles,
          tool: selectionTool,
        })
      : undefined;
  const acceptWorkflowId = (id?: string): string | undefined => {
    const trimmed = id?.trim();
    if (!trimmed) {
      return undefined;
    }
    if (!videoRequest) {
      // A still queue never runs on the selected clip graph (Animate selects the WAN scaffold
      // globally) — its {{CHECKPOINT}} put the WAN video model under Qwen Day stills → static.
      return workflowGraphIsVideo(
        resolveSelectedWorkflowRuntime(trimmed, options?.settings)?.workflowJson
      )
        ? undefined
        : trimmed;
    }
    return workflowGraphIsVideo(
      resolveSelectedWorkflowRuntime(trimmed, options?.settings)?.workflowJson
    )
      ? trimmed
      : undefined;
  };
  // Explicit map assignment, then the workflow picker selection, then auto-ranked default.
  // Clip queues skip still-image graphs so Roleplay/Video cannot finish as a PNG.
  const workflowId =
    acceptWorkflowId(mappedId) ?? acceptWorkflowId(manualId) ?? acceptWorkflowId(autoId);
  if (videoRequest && !workflowId) {
    return resolveViaSystemPath();
  }
  const base = workflowId
    ? resolveSelectedWorkflowRuntime(workflowId, options?.settings)
    : undefined;
  // Never stack-swap away from an explicit model→workflow map or the picker
  // selection — that dropped per-workflow {{LORA_LIGHTNING}} overrides.
  // Clip graphs must also stay video: stack ranking can prefer a Hunyuan still.
  const trustExplicitWorkflow = Boolean(
    videoRequest ||
    (mappedId?.trim() && workflowId === mappedId) ||
    (manualId?.trim() && workflowId === manualId)
  );
  const stackCompatible = trustExplicitWorkflow
    ? base
    : resolveStackCompatibleWorkflowRuntime(model, base, workflowFiles, options?.settings);
  if (videoRequest && !workflowGraphIsVideo(stackCompatible?.workflowJson ?? base?.workflowJson)) {
    return resolveViaSystemPath();
  }

  const lightning = attachLightningTokens(
    model,
    stackCompatible?.customTokens,
    stackCompatible?.workflowCustomTokens
  );
  // Same as the system-workflow path: always forward the session-filtered LoRA
  // library. Mapped/manual graphs may omit it when no workflow file resolves,
  // and Lightning cannot fall back to {{LORA_*}} custom-token injection.
  const settingsRuntime = comfyUiSettingsToRuntime(
    loadComfyUiSettingsForModel(model, inventory, options?.settings?.comfyUi),
    {
      sessionActiveLoraIds: options?.sessionActiveLoraIds,
      sessionLoraStrengthOverrides: options?.sessionLoraStrengthOverrides,
      model,
      skipFaceChangingLoras: options?.skipFaceChangingLoras,
    }
  );

  return {
    ...(stackCompatible ?? {}),
    ...sharedQueueFlags(
      shared,
      model,
      {
        loraLibrary: settingsRuntime?.loraLibrary ?? stackCompatible?.loraLibrary,
        apiUrl: settingsRuntime?.apiUrl ?? stackCompatible?.apiUrl,
        ...(lightning.customTokens?.length ? { customTokens: lightning.customTokens } : {}),
        ...(lightning.workflowCustomTokens?.length
          ? { workflowCustomTokens: lightning.workflowCustomTokens }
          : {}),
      },
      tool,
      options?.kleinColorAnchorMax
    ),
  };
}

export function resolveRuntimeForQueue(
  model: ComfyImageModel,
  tool?: string,
  options?: ResolveRuntimeOptions
): ComfyUiRuntimeConfig {
  const queueModel = resolveModelForQueueTool(model, tool);
  const remapped = queueModel !== model;
  const videoQueue = tool === 'video' || isVideoModel(queueModel);
  // When Generate remaps Edit Lightning → 2512 Lightning, resolve the T2I
  // counterpart's mapped workflow — never keep the Edit graph from the picker.
  let base = resolveRuntimeForModel(queueModel, tool, {
    ...options,
    ignoreManualWorkflow: remapped || options?.ignoreManualWorkflow,
  });
  if (videoQueue && !workflowGraphIsVideo(base.workflowJson)) {
    base = resolveRuntimeForModel(queueModel, 'video', {
      ...options,
      ignoreManualWorkflow: true,
    });
  }
  const shared = sharedOf(options);
  const resolvedProfile = resolveQueueQualityProfile({
    tool,
    global: shared.queueQualityProfile,
    toolProfiles: shared.toolQueueQualityProfiles,
    model: queueModel,
  });
  const withProfile: ComfyUiRuntimeConfig = {
    ...base,
    // The picked engine renders on Qwen-Image 2.1; the graph above is its Rapid AIO base.
    ...(poseModelFamily(model) === 'qwen-image-2.1'
      ? {
          qwenRenderer: 'qwen-image-2.1' as const,
          // "Pick the best engine per pose" off: no still leaves the picked engine.
          ...((options?.keepPickedEngine ?? appFlag('render.keepPickedEngine'))
            ? { qwenImage21KeepEngine: true as const }
            : {}),
          // Settings → Stronger pose control: the Union on solo custom poses (when installed).
          ...(shared.qwenImage21PoseControl === true
            ? { qwenImage21PoseControl: true as const }
            : {}),
          // Noct-Q: its own file and pass; its sex-pose duos are why it's picked, so they stay.
          ...(isQwenImage21NoctModel(model)
            ? {
                qwenImage21Noct: isQwenImage21NoctFastModel(model) ? ('fast' as const) : true,
                qwenImage21KeepEngine: true as const,
              }
            : {}),
          // Fibo 2.0 Edit Turbo: the 2.1 graph, then Fibo's model and sampler (fibo2-renderer.ts).
          ...(isFibo2Model(model) ? { fibo2: true as const } : {}),
          ...(qwenImage21FastSampler(model) === 'fun-acc-4'
            ? { qwenImage21FourStep: true as const }
            : {}),
          ...(qwenImage21FastSampler(model) === 'pruna-8'
            ? { qwenImage21EightStep: true as const }
            : {}),
          ...(qwenImage21FastSampler(model) === 'turbo-8'
            ? {
                qwenImage21EightStep: 'turbo' as const,
                // The Turbo checkpoint when ComfyUI has it; else the 2.1 base + Turbo LoRA.
                // The URL-keyed cache is empty when the browser uses the server's default ComfyUI
                // (the async resolver then passes null): read whichever inventory was fetched.
                ...(hasQwenImage21TurboCheckpoint(
                  options?.turboInventory ??
                    options?.inventory ??
                    readCachedComfyObjectInfoModels() ??
                    readAnyCachedComfyObjectInfoModels()
                )
                  ? { qwenImage21TurboCheckpoint: true as const }
                  : {}),
              }
            : {}),
        }
      : {}),
    // The picked clip engine renders on LTX-2.5; the graph above is its WAN base.
    ...(isLtx25Model(model) ? { videoRenderer: 'ltx-2.5' as const } : {}),
    ...(isH3Model(model) ? { videoRenderer: 'minimax-h3' as const } : {}),
    queueQualityProfile: resolvedProfile,
    modelSamplerOverrides: shared.modelSamplerOverrides,
    // System packs may disable enrich when the *global* profile is Draft. Tool-level
    // Final/Max (e.g. Compose) must still get Lanczos / polish enrich.
    ...(resolvedProfile === 'final' || resolvedProfile === 'max'
      ? {
          workflowGraphEnrich: shared.workflowGraphEnrich !== false ? true : false,
        }
      : {}),
  };

  // An engine that rides another graph (Qwen-Image 2.1) has no workflow tokens of its own.
  if (!remapped || poseModelFamily(model) === 'qwen-image-2.1' || isLtx25Model(model)) {
    return withProfile;
  }

  // Keep {{LORA_LIGHTNING}} (and other) overrides from the Edit workflow the user
  // already configured — the remapped 2512 file often has the placeholder but no
  // per-workflow token value, which false-fails preflight as "Unresolved".
  const source = resolveRuntimeForModel(model, tool, options);
  const customTokens = mergeCustomWorkflowTokens(source.customTokens, withProfile.customTokens);
  const workflowCustomTokens = mergeCustomWorkflowTokens(
    source.workflowCustomTokens,
    withProfile.workflowCustomTokens
  );

  return {
    ...withProfile,
    customTokens: customTokens.length > 0 ? customTokens : undefined,
    workflowCustomTokens: workflowCustomTokens.length > 0 ? workflowCustomTokens : undefined,
  };
}

/**
 * Queue resolve that scans ComfyUI inventory first when system workflows are on,
 * so scaffolds and loader maps match installed files before preflight/queue.
 */
export async function resolveRuntimeForQueueAsync(
  model: ComfyImageModel,
  tool?: string,
  options?: ResolveRuntimeOptions & { comfyUrl?: string }
): Promise<ComfyUiRuntimeConfig> {
  // Settings passed in (the server): resolved from them and the inventory given, nothing fetched.
  if (options?.settings) {
    return resolveRuntimeForQueue(model, tool, {
      ...options,
      inventory: options.inventory ?? null,
    });
  }
  const shared = loadSettingsCache().shared;
  let inventory = options?.inventory;
  if (shared.useSystemWorkflows === true && inventory === undefined) {
    inventory = await scanAndAdaptSystemWorkflowInventory({
      comfyUrl: options?.comfyUrl,
      persist: true,
    });
  }
  inventory = inventory ?? readCachedComfyObjectInfoModels();
  // Turbo loads its own checkpoint only when ComfyUI has it. This chunk's inventory cache can be
  // empty (Day queued through the LoRA route on a server that had the checkpoint): ask ComfyUI.
  const turboInventory =
    qwenImage21FastSampler(model) === 'turbo-8' && !hasQwenImage21TurboCheckpoint(inventory)
      ? ((await fetchComfyObjectInfoCached({ comfyUrl: options?.comfyUrl }).catch(() => null))
          ?.models ?? null)
      : undefined;
  return resolveRuntimeForQueue(model, tool, {
    ...options,
    inventory,
    ...(turboInventory !== undefined ? { turboInventory } : {}),
  });
}
