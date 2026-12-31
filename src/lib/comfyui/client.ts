import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { workflowNotFoundNote } from './workflow-not-found';
import {
  clampQwenImage21MultiReferenceCfg,
  convertQwenEditWorkflowToImage21,
  hasQwenImage21TurboCheckpoint,
  isNudePrompt,
  qwenImage21StayReason,
  qwenImage21TurboCheckpointFor,
} from '../engine/qwen-image-21-renderer';
import {
  fibo2InventoryFrom,
  fibo2RendersStill,
  hasQwenImage21TurboLoraRoute,
} from '../engine/fibo2-renderer';
import path from 'node:path';
import {
  type ComfyUiRuntimeConfig,
  type ResolvedComfyUiConfig,
  injectPromptsWithFallbacks,
  parseWorkflowJson,
  resolvePlaceholderTokens,
  resolveQueueInjectionContext,
  resolveWorkflowGraphEnrichOptions,
  findUnresolvedLoaderPlaceholders,
  normalizeComfyApiWorkflow,
  type WorkflowParamValues,
} from './config';
import { writeQueueArtifact } from '../queue/artifacts';
import { currentComfyOwner, noteQueuedComfyJob } from './file-owner-server';
import type { JobScene } from '../sqlite/submitted-graphs';
import {
  assertGraphFilesReadable,
  currentComfyReader,
  isComfyGraphFileRefused,
  type ComfyReader,
} from './graph-file-access-server';
import { loadServerWorkflowJson } from './server-workflows';
import { applyUserComfyUiOverride } from './user-comfy-url';
import {
  assertConfiguredComfyUiAddress,
  configuredComfyUiPoolExtras,
  envComfyUiBaseUrl,
  isConfiguredComfyUiAddress,
} from '../server/engine-addresses';
import {
  ensureComfyUiPoolStatsForQueue,
  getComfyUiPoolStatsCache,
  getDefaultPoolBusyThreshold,
  markComfyUiPoolEndpointUnhealthy,
  parseComfyUiPool,
  parseEnvComfyUiPool,
  resolveComfyUiUrlWithPoolDetailed,
  type ComfyUiPoolRoutingMeta,
} from './pool';
import {
  isDeadHostErrorMessage,
  isDeadHostHttpStatus,
  pickAlternateComfyUrl,
} from '../queue/oom-retry';
import {
  getComfyUiAllowedHosts,
  isAddressInList,
  isComfyClientUrlAllowed,
  normalizeSafeHttpUrl,
} from '../server/url-safety';
import { optimizeWorkflowForQueue } from '../workflow/queue-optimizer';
import { runWorkflowPreflightSync } from '../workflow/preflight-sync';
import { resolveActiveLoraStack } from '../lora/stack';
import { fetchComfyObjectInfoPayload } from './object-info';
import { withCastcutQwen21Encode } from '../castcut/nodes';
import { capQwenEditEncoderForEngine } from '../workflow/lightning-qwen-edit-queue';
import { readQueuePictureRoles } from '../workflow/picture-roles';
import { h3VoiceFallbackNote } from '../engine/h3-renderer';
import {
  UI_LABELS,
  bestEngineSwitchPages,
  bestEngineSwitchPath,
  getModelsPath,
} from '../app/ui-labels';
import { formatComfyUiQueueValidationError } from './queue-validation-error';
import { workflowContentHash } from '../workflow/content-hash';
import {
  comfyInputFilesInGraph,
  findMissingComfyInputs,
  missingComfyInputsMessage,
} from './comfy-input-presence';
import { captureComfyInputs, restoreComfyInputsFromStore } from './input-store-server';
import { withTestOutputFolder } from './test-seed';

export type ComfyQueueRequest = {
  prompt: string;
  negativePrompt?: string;
  params?: WorkflowParamValues;
  /** Target model for server-side loader resolution when runtime is trimmed. */
  model?: string;
  workflowId?: string;
  nodeTitle?: string;
  /**
   * ComfyUI WebSocket client id — must match `?clientId=` on the browser WS
   * so latent preview frames are associated with this session.
   */
  clientId?: string;
  /** Jump ahead of pending jobs (ComfyUI `front: true`). Interactive singles only. */
  front?: boolean;
  /** The rating or mood of the scene the prompt was written for (sqlite/job-rating.ts). */
  rating?: string;
  /** The job this one repeats, or whose still it edits: its rating counts, when it is the asker's own. */
  repeatOf?: string;
};

export type ComfyQueueResult = {
  ok: boolean;
  promptId?: string;
  error?: string;
  comfyUrl: string;
  clientId?: string;
  workflowSource?: 'client' | 'env' | 'minimal' | 'diffusers-workflow' | 'comfy-fallback';
  /** Which backend actually accepted the job (Diffusers-first may fall back). */
  engineId?: import('../engine/types').EngineId;
  family?: string;
  /** Why Diffusers classify/queue declined before Comfy accepted the job. */
  diffusersFallbackReason?: string;
  replacements?: { positive: number; negative: number };
  /**
   * What the queue changed in the graph that the take should say (capQwenEditEncoderImageInputs:
   * a picture past the edit encoder's inputs, sent as a reference latent only or left out).
   */
  queueNotes?: string[];
  /** How a multi-host pool pick routed this queue (when COMFYUI_POOL is set). */
  poolRouting?: ComfyUiPoolRoutingMeta;
  /**
   * 404: the graph loads a file its reader may not open (graph-file-access-server.ts). Nothing
   * was queued; the route answers "Not found." with this status.
   */
  status?: 404;
};

function mergeHookParamsIntoWorkflowParams(
  base: WorkflowParamValues | undefined,
  hookParams: Record<string, string | number | boolean | null> | undefined,
  denoise: string | number | undefined,
  cfg: string | number | undefined
): WorkflowParamValues | undefined {
  const next: WorkflowParamValues = { ...(base ?? {}) };
  let changed = Boolean(base);
  if (hookParams) {
    if (hookParams.denoise !== undefined && hookParams.denoise !== null) {
      next.denoise = hookParams.denoise as string | number;
      changed = true;
    }
    if (hookParams.cfg !== undefined && hookParams.cfg !== null) {
      next.cfg = hookParams.cfg as string | number;
      changed = true;
    }
    if (hookParams.steps !== undefined && hookParams.steps !== null) {
      next.steps = hookParams.steps as string | number;
      changed = true;
    }
    if (hookParams.seed !== undefined && hookParams.seed !== null) {
      next.seed = hookParams.seed as string | number;
      changed = true;
    }
    if (typeof hookParams.width === 'number' || typeof hookParams.width === 'string') {
      next.width = hookParams.width;
      changed = true;
    }
    if (typeof hookParams.height === 'number' || typeof hookParams.height === 'string') {
      next.height = hookParams.height;
      changed = true;
    }
  }
  if (denoise !== undefined && denoise !== null && String(denoise).trim() !== '') {
    next.denoise = denoise;
    changed = true;
  }
  if (cfg !== undefined && cfg !== null && String(cfg).trim() !== '') {
    next.cfg = cfg;
    changed = true;
  }
  return changed ? next : base;
}

/**
 * Privileged server plugin hooks (PROMPT_DATA_DIR/plugins) — rewrite allowlisted
 * fields before Comfy /prompt. Returns a blocked error string when a hook stops the queue.
 */
async function applyServerPluginQueueHooks(input: {
  request: ComfyQueueRequest;
  workflow: Record<string, unknown> | null;
  runtime?: ComfyUiRuntimeConfig;
}): Promise<
  | { ok: true; request: ComfyQueueRequest; workflow: Record<string, unknown> | null }
  | { ok: false; error: string }
> {
  try {
    const { runServerQueuePreflight } = await import('../plugin/server-plugin-hooks');
    const { isServerPluginRegistryEnabled } = await import('../plugin/server-plugin-registry');
    if (!isServerPluginRegistryEnabled()) {
      return { ok: true, request: input.request, workflow: input.workflow };
    }

    const preflight = await runServerQueuePreflight({
      event: 'queue-preflight',
      prompt: input.request.prompt,
      negativePrompt: input.request.negativePrompt,
      model: input.request.model ?? input.runtime?.queueTargetModel,
      denoise: input.request.params?.denoise as string | number | undefined,
      cfg: input.request.params?.cfg as string | number | undefined,
      params: input.request.params as Record<string, string | number | boolean | null> | undefined,
      workflow: input.workflow ?? undefined,
    });
    if (preflight.blocked) {
      return {
        ok: false,
        error:
          preflight.reason ||
          preflight.messages.join(' · ') ||
          'Server plugin hook blocked the queue.',
      };
    }

    const mutated = preflight.payload;
    const nextRequest: ComfyQueueRequest = {
      ...input.request,
      prompt: mutated.prompt || input.request.prompt,
      negativePrompt: mutated.negativePrompt ?? input.request.negativePrompt,
      params: mergeHookParamsIntoWorkflowParams(
        input.request.params,
        mutated.params,
        mutated.denoise,
        mutated.cfg
      ),
    };
    const nextWorkflow =
      mutated.workflow && typeof mutated.workflow === 'object' ? mutated.workflow : input.workflow;
    return { ok: true, request: nextRequest, workflow: nextWorkflow };
  } catch {
    return { ok: true, request: input.request, workflow: input.workflow };
  }
}

async function dispatchServerQueuePost(input: {
  request: ComfyQueueRequest;
  result: ComfyQueueResult;
  workflow?: Record<string, unknown>;
}): Promise<void> {
  try {
    const { runServerQueuePost } = await import('../plugin/server-plugin-hooks');
    const { isServerPluginRegistryEnabled } = await import('../plugin/server-plugin-registry');
    if (!isServerPluginRegistryEnabled()) {
      return;
    }
    await runServerQueuePost({
      event: 'queue-post',
      prompt: input.request.prompt,
      negativePrompt: input.request.negativePrompt,
      model: input.request.model,
      denoise: input.request.params?.denoise as string | number | undefined,
      cfg: input.request.params?.cfg as string | number | undefined,
      params: input.request.params as Record<string, string | number | boolean | null> | undefined,
      workflow: input.workflow,
      promptId: input.result.promptId,
      comfyUrl: input.result.comfyUrl,
      ok: input.result.ok,
      error: input.result.error,
    });
  } catch {
    // Best-effort.
  }
}

/** Keep the graph as its engine's warm-up template (comfy-warm-up-server.ts); best-effort. */
function rememberQueuedGraphForWarmUp(graph: unknown, model: string | undefined): void {
  if (!graph || typeof graph !== 'object') return;
  void import('./comfy-warm-up-server')
    .then(module => module.rememberWarmUpTemplate({ graph, model }))
    .catch(() => undefined);
}

/**
 * Keep the graph as ComfyUI received it, for exact replay on any device and after ComfyUI
 * restarts (M7 T4, sqlite/submitted-graphs.ts); best-effort.
 */
/** What the request says of its scene: a job it repeats only when it is the asker's own. */
async function jobSceneOf(request: ComfyQueueRequest): Promise<JobScene> {
  const repeatOf = typeof request.repeatOf === 'string' ? request.repeatOf.trim() : '';
  let own = false;
  if (repeatOf) {
    try {
      const owner = await currentComfyOwner();
      const { comfyJobOwners } = await import('../sqlite/comfy-file-owners');
      own = owner !== null && comfyJobOwners(repeatOf).includes(owner);
    } catch (error) {
      console.warn('[comfyui] whose job is repeated could not be read:', error);
      return { rating: request.rating, repeatUnread: true };
    }
  }
  return { rating: request.rating, ...(own ? { repeatOf } : {}) };
}

function rememberSubmittedGraph(input: {
  promptId: string | undefined;
  comfyUrl: string;
  model: string | undefined;
  graph: unknown;
  scene?: JobScene;
}): void {
  if (!input.promptId) return;
  void import('../sqlite/submitted-graphs')
    .then(module => module.recordSubmittedGraph(input))
    .catch(error => console.warn('[comfyui] a submitted graph was not kept:', error));
}

/** Max prompts accepted by /api/comfyui in one request. */
export const COMFYUI_MAX_BATCH_PROMPTS = 12;

export type ComfyPromptPostBody = {
  prompt: Record<string, unknown>;
  client_id: string;
  extra_data: {
    preview_method: 'auto';
    extra_pnginfo: {
      workflow: Record<string, unknown>;
    };
  };
  front?: boolean;
  /** Set by the app (a lowercase UUID, as ComfyUI asks): ComfyUI runs the job under this id. */
  prompt_id?: string;
};

/** Body for ComfyUI `POST /prompt`, including PNG replay metadata. */
export function buildComfyPromptPostBody(input: {
  prompt: Record<string, unknown>;
  clientId: string;
  front?: boolean;
  promptId?: string;
}): ComfyPromptPostBody {
  // The release test film's renders in their own output folder (test only: unset, unchanged).
  const prompt = withTestOutputFolder(input.prompt);
  return {
    prompt,
    client_id: input.clientId,
    extra_data: {
      preview_method: 'auto',
      extra_pnginfo: {
        workflow: prompt,
      },
    },
    ...(input.front ? { front: true } : {}),
    ...(input.promptId ? { prompt_id: input.promptId } : {}),
  };
}

function isLoopbackComfyUrl(raw: string): boolean {
  try {
    const host = new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.replace(
      /^\[|\]$/g,
      ''
    );
    return host === 'localhost' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}

/**
 * A browser-side 127.0.0.1 / localhost ComfyUI address is the built-in default (gallery entries,
 * old settings). When the server has its own non-loopback COMFYUI_API_URL — the Docker case,
 * where the container's loopback has no ComfyUI — it is read as that instead of the browser's
 * loopback. Not one listed in COMFYUI_POOL: the server has a ComfyUI there, and asking for it
 * gives it, not whichever member's turn it is (#633).
 */
export function isServerDefaultComfyUrl(raw: string): boolean {
  const envUrl = process.env.COMFYUI_API_URL?.trim();
  return (
    Boolean(envUrl) &&
    isLoopbackComfyUrl(raw) &&
    !isLoopbackComfyUrl(envUrl!) &&
    !isAddressInList(raw, parseEnvComfyUiPool())
  );
}

function dropLoopbackClientUrl<T extends { apiUrl?: string }>(runtime: T): T {
  const clientUrl = runtime.apiUrl?.trim();
  if (!clientUrl || !isServerDefaultComfyUrl(clientUrl)) {
    return runtime;
  }
  return { ...runtime, apiUrl: undefined };
}

export function getComfyUiBaseUrlWithRouting(
  runtime?: ComfyUiRuntimeConfig,
  routingSeed?: string
): { url: string; routing?: ComfyUiPoolRoutingMeta } {
  const runtimeWithUser = dropLoopbackClientUrl(applyUserComfyUiOverride(runtime ?? {}));
  const allowedHosts = getComfyUiAllowedHosts();
  const clientUrl = runtimeWithUser.apiUrl?.trim();
  // Only a configured address (configured-addresses.ts): a `comfyUrl` in a link or a page's own
  // address is refused, not fetched (2026-12-08: e2e links named the user's real ComfyUI).
  if (clientUrl) {
    assertConfiguredComfyUiAddress(clientUrl);
  }
  const preferredComfyHost = isConfiguredComfyUiAddress(runtime?.preferredComfyHost)
    ? runtime?.preferredComfyHost
    : undefined;

  if (clientUrl && isComfyClientUrlAllowed()) {
    return {
      url: normalizeSafeHttpUrl(clientUrl, {
        allowPrivate: true,
        allowedHosts,
      }),
      routing: { strategy: 'client' },
    };
  }

  const resolved = resolveComfyUiUrlWithPoolDetailed({
    userUrl: runtimeWithUser.apiUrl,
    envUrl: envComfyUiBaseUrl(),
    routingSeed,
    poolStats: getComfyUiPoolStatsCache(),
    preferredComfyHost,
    loadBalance: runtime?.comfyPoolLoadBalance,
    busyThreshold: runtime?.comfyPoolBusyThreshold ?? getDefaultPoolBusyThreshold(),
    poolUrls: configuredComfyUiPoolExtras(runtime?.comfyPoolUrls),
  });

  return {
    url: normalizeSafeHttpUrl(resolved.url, {
      allowPrivate: true,
      allowedHosts,
    }),
    routing: resolved.routing,
  };
}

export function getComfyUiBaseUrl(runtime?: ComfyUiRuntimeConfig, routingSeed?: string): string {
  return getComfyUiBaseUrlWithRouting(runtime, routingSeed).url;
}

function loadWorkflowFromEnv(): Record<string, unknown> | null {
  const inline = process.env.COMFYUI_WORKFLOW_JSON?.trim();
  if (inline) {
    return parseWorkflowJson(inline);
  }

  const filePath = process.env.COMFYUI_WORKFLOW_PATH?.trim();
  if (!filePath) {
    return null;
  }

  try {
    const resolved = path.isAbsolute(filePath)
      ? filePath
      : path.join(/* turbopackIgnore: true */ process.cwd(), filePath);
    return parseWorkflowJson(fs.readFileSync(resolved, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveComfyUiConfig(
  runtime?: ComfyUiRuntimeConfig
): ResolvedComfyUiConfig & { poolRouting?: ComfyUiPoolRoutingMeta } {
  const clientWorkflow = parseWorkflowJson(runtime?.workflowJson);
  const selectedServerWorkflow = runtime?.workflowFileId
    ? loadServerWorkflowJson(runtime.workflowFileId)
    : null;
  const envWorkflow = selectedServerWorkflow ?? loadWorkflowFromEnv();
  const workflowRaw = clientWorkflow ?? envWorkflow;
  const workflow = workflowRaw ? normalizeComfyApiWorkflow(workflowRaw) : null;

  const { url, routing } = getComfyUiBaseUrlWithRouting(runtime);

  return {
    apiUrl: url,
    workflow,
    placeholderTokens: resolvePlaceholderTokens(runtime),
    legacyPositiveNodeId:
      process.env.COMFYUI_POSITIVE_NODE_ID?.trim() ||
      process.env.COMFYUI_PROMPT_NODE_ID?.trim() ||
      undefined,
    legacyNegativeNodeId: process.env.COMFYUI_NEGATIVE_NODE_ID?.trim() || undefined,
    workflowSource: clientWorkflow ? 'client' : envWorkflow ? 'env' : 'none',
    poolRouting: routing,
  };
}

async function resolveComfyUiConfigForQueue(
  runtime?: ComfyUiRuntimeConfig
): Promise<ResolvedComfyUiConfig & { poolRouting?: ComfyUiPoolRoutingMeta }> {
  await ensureComfyUiPoolStatsForQueue({
    loadBalance: runtime?.comfyPoolLoadBalance,
    poolUrls: configuredComfyUiPoolExtras(runtime?.comfyPoolUrls),
  });
  return resolveComfyUiConfig(runtime);
}

/** Cache optimized graphs across batch queue requests that share the same workflow object. */
const optimizedWorkflowCache = new WeakMap<
  object,
  { key: string; workflow: Record<string, unknown> }
>();

/**
 * Content-hash cache for rebuilt workflow objects (WeakMap misses when identity changes).
 * Insertion-order eviction keeps recent batch profiles warm.
 */
const optimizedWorkflowByHash = new Map<
  string,
  { optimizeKey: string; workflow: Record<string, unknown> }
>();
const OPTIMIZED_WORKFLOW_HASH_CACHE_MAX = 48;

function rememberOptimizedWorkflowByHash(
  sourceHash: string,
  optimizeKey: string,
  /** Already-cloned snapshot — shared with WeakMap; do not mutate. */
  workflow: Record<string, unknown>
) {
  const cacheKey = `${sourceHash}|${optimizeKey}`;
  if (optimizedWorkflowByHash.has(cacheKey)) {
    optimizedWorkflowByHash.delete(cacheKey);
  }
  optimizedWorkflowByHash.set(cacheKey, {
    optimizeKey,
    workflow,
  });
  while (optimizedWorkflowByHash.size > OPTIMIZED_WORKFLOW_HASH_CACHE_MAX) {
    const oldest = optimizedWorkflowByHash.keys().next().value;
    if (oldest == null) {
      break;
    }
    optimizedWorkflowByHash.delete(oldest);
  }
}

/** Whether a graph still has `{{TOKEN}}` placeholders (a template, not a finished graph). */
export function hasWorkflowPlaceholders(workflow: Record<string, unknown>): boolean {
  return /\{\{[A-Z0-9_]+\}\}/.test(JSON.stringify(workflow));
}

function injectPromptsIntoWorkflow(
  workflow: Record<string, unknown>,
  request: ComfyQueueRequest,
  config: ResolvedComfyUiConfig,
  runtime?: ComfyUiRuntimeConfig,
  enrichInventory?: {
    availableUpscaleModels?: string[] | null;
    availableCheckpoints?: string[] | null;
    availableUnets?: string[] | null;
    availableVaes?: string[] | null;
    availableClips?: string[] | null;
    availableLoras?: string[] | null;
    availableFaceRestoreModels?: string[] | null;
    availableControlNets?: string[] | null;
    supportsNeuralUpscaleTileSize?: boolean;
    availableNodeTypes?: Iterable<string> | null;
    webpSaveAdapters?: import('../workflow/save-format').WebpSaveAdapter[] | null;
    fibo2Inventory?: import('../engine/fibo2-renderer').Fibo2Inventory | null;
  }
) {
  // A finished graph (an exact replay, M7 T4) goes as it is — unless it still has placeholders,
  // which only a template has.
  if (runtime?.workflowFinal === true && !hasWorkflowPlaceholders(workflow)) {
    return {
      workflow: structuredClone(workflow),
      positiveReplacements: 0,
      negativeReplacements: 0,
      paramReplacements: {},
    };
  }
  const { params, loaders, customTokens } = resolveQueueInjectionContext({
    runtime,
    override: request.params,
    model: runtime?.queueTargetModel ?? request.model,
    workflow,
    availableCheckpoints: enrichInventory?.availableCheckpoints,
    availableUnets: enrichInventory?.availableUnets,
    availableVaes: enrichInventory?.availableVaes,
    availableUpscaleModels: enrichInventory?.availableUpscaleModels,
  });
  const model = runtime?.queueTargetModel ?? request.model;
  const inventoryFingerprint = [
    enrichInventory?.availableUpscaleModels?.slice().sort().join(',') ?? '',
    String(enrichInventory?.availableCheckpoints?.length ?? 0),
    String(enrichInventory?.availableLoras?.length ?? 0),
    enrichInventory?.supportsNeuralUpscaleTileSize ? '1' : '0',
    enrichInventory?.availableNodeTypes
      ? [...enrichInventory.availableNodeTypes]
          .filter(name => /saveimage|image save/i.test(name))
          .sort()
          .join(',')
      : '',
  ].join(';');
  const hasInputImage = Boolean(
    params.inputImageFilename?.toString().trim() ||
    (Array.isArray(params.inputImageFilenames) &&
      params.inputImageFilenames.some(name => String(name ?? '').trim()))
  );
  const optimizeKey = [
    runtime?.queueQualityProfile ?? 'draft',
    model ?? '',
    params.upscaleModelFilename ?? '',
    params.refinerCheckpointFilename ?? '',
    runtime?.workflowGraphEnrich === false ? '0' : '1',
    runtime?.compactDraftSaves === false ? '0' : '1',
    hasInputImage ? 'i1' : 'i0',
    inventoryFingerprint,
  ].join('|');

  let optimizedWorkflow = workflow;
  if (runtime?.workflowQueueOptimize !== false) {
    const cached = optimizedWorkflowCache.get(workflow);
    if (cached && cached.key === optimizeKey) {
      optimizedWorkflow = structuredClone(cached.workflow);
    } else {
      // Use runtime-provided hash to skip redundant stringify when the caller already computed it.
      const preHash =
        typeof runtime?.workflowOptimizedHash === 'string' && runtime.workflowOptimizedHash.trim()
          ? runtime.workflowOptimizedHash
          : workflowContentHash(JSON.stringify(workflow));
      const byHash = optimizedWorkflowByHash.get(`${preHash}|${optimizeKey}`);
      if (byHash) {
        optimizedWorkflow = structuredClone(byHash.workflow);
        optimizedWorkflowCache.set(workflow, {
          key: optimizeKey,
          workflow: byHash.workflow,
        });
      } else {
        const optimized = optimizeWorkflowForQueue({
          workflow,
          tokens: config.placeholderTokens,
          model,
          qualityProfile: runtime?.queueQualityProfile,
          upscaleModelFilename: params.upscaleModelFilename,
          refinerCheckpointFilename: params.refinerCheckpointFilename,
          skipIfUnchanged: true,
          contentHash: runtime?.workflowOptimizedHash,
          optimizedModel: runtime?.workflowOptimizedModel,
          optimizedProfile: runtime?.workflowOptimizedProfile,
          availableUpscaleModels: enrichInventory?.availableUpscaleModels,
          availableCheckpoints: enrichInventory?.availableCheckpoints,
          supportsNeuralUpscaleTileSize: enrichInventory?.supportsNeuralUpscaleTileSize,
          availableNodeTypes: enrichInventory?.availableNodeTypes,
          webpSaveAdapters: enrichInventory?.webpSaveAdapters,
          compactDraftSaves: runtime?.compactDraftSaves,
          hasInputImage,
          ...resolveWorkflowGraphEnrichOptions(runtime),
        });
        // One snapshot shared by WeakMap + hash cache; inject clones before mutating.
        const cloned = structuredClone(optimized.workflow);
        optimizedWorkflow = cloned;
        optimizedWorkflowCache.set(workflow, {
          key: optimizeKey,
          workflow: cloned,
        });
        rememberOptimizedWorkflowByHash(preHash, optimizeKey, cloned);
      }
    }
  }

  return injectPromptsWithFallbacks(
    optimizedWorkflow,
    {
      positive: request.prompt,
      negative: request.negativePrompt,
      params,
      customTokens,
    },
    config.placeholderTokens,
    {
      legacyPositiveNodeId: config.legacyPositiveNodeId,
      legacyNegativeNodeId: config.legacyNegativeNodeId,
      directWorkflowPatching: runtime?.directWorkflowPatching,
      syncWorkflowLoadersToModel: runtime?.syncWorkflowLoadersToModel,
      loaders,
      model: runtime?.queueTargetModel ?? request.model,
      availableCheckpoints: enrichInventory?.availableCheckpoints,
      availableUnets: enrichInventory?.availableUnets,
      availableVaes: enrichInventory?.availableVaes,
      availableClips: enrichInventory?.availableClips,
      availableLoras: enrichInventory?.availableLoras,
      availableFaceRestoreModels: enrichInventory?.availableFaceRestoreModels,
      availableControlNets: enrichInventory?.availableControlNets,
      qualityProfile: runtime?.queueQualityProfile,
      loraLibrary: runtime?.loraLibrary,
      availableNodeTypes: enrichInventory?.availableNodeTypes,
      regionalSlots: runtime?.regionalSlots,
      kleinEnhancerEnabled: runtime?.kleinEnhancerEnabled,
      qwenRenderer: runtime?.qwenRenderer,
      qwenImage21FourStep: runtime?.qwenImage21FourStep,
      qwenImage21EightStep: runtime?.qwenImage21EightStep,
      qwenImage21KeepEngine: runtime?.qwenImage21KeepEngine,
      leadIsMan: runtime?.leadIsMan,
      qwenImage21PoseControl: runtime?.qwenImage21PoseControl,
      qwenImage21Noct: runtime?.qwenImage21Noct,
      fibo2: runtime?.fibo2,
      fibo2Inventory: enrichInventory?.fibo2Inventory,
      qwenImage21TurboCheckpoint: qwenImage21TurboCheckpointFor(
        enrichInventory?.availableUnets,
        runtime?.qwenImage21TurboCheckpoint
      ),
      videoRenderer: runtime?.videoRenderer,
      kleinEnhancerIdentityPreset: runtime?.kleinEnhancerIdentityPreset,
      kleinEnhancerTextEnabled: runtime?.kleinEnhancerTextEnabled,
      kleinEnhancerColorAnchorEnabled: runtime?.kleinEnhancerColorAnchorEnabled,
      kleinEnhancerColorAnchorStrength: runtime?.kleinEnhancerColorAnchorStrength,
      samplerOverrides: runtime?.modelSamplerOverrides,
    }
  );
}

/**
 * The take's note when Qwen-Image 2.1 (or Fibo, which renders on its graph) was picked but the
 * graph sent still encodes with the Rapid AIO edit encoder; null when it renders on the pick. The
 * setting is named only when it was the cause: the per-pose hand-off, with "keep the picked
 * engine" not set.
 */
export function qwenImage21HandOffNote(
  prompt: Record<string, unknown>,
  runtime?: { qwenImage21KeepEngine?: boolean; fibo2?: boolean } | null,
  /**
   * Whether this ComfyUI has Qwen-Image 2.1 Turbo (as config.ts's Fibo pass checks it: the
   * checkpoint, or the base + Turbo LoRA); null when its node list wasn't read.
   */
  turboInstalled?: boolean | null
): string | null {
  const types = Object.values(prompt).map(node =>
    String((node as { class_type?: unknown } | null)?.class_type ?? '')
  );
  if (!types.includes('TextEncodeQwenImageEditPlus')) return null;
  if (types.some(type => /QwenImage21|Fibo/i.test(type))) return null;
  const picked = runtime?.fibo2 ? 'Fibo 2.0 Edit Turbo' : 'Qwen-Image 2.1';
  const reason = qwenImage21StayReason(prompt);
  if (reason === 'hand-off' && runtime?.qwenImage21KeepEngine !== true) {
    // Where the switch is, in the menus' own labels (ui-labels.ts): Short or Shot page →
    // Quality → Advanced → Checks (DayPlanBar, DayAdvancedDrawer).
    const handedOff = `Rendered on Rapid AIO, not ${picked}: “${UI_LABELS.bestEnginePerPose}” hands this pose to Rapid.`;
    const pages = bestEngineSwitchPages();
    const path = bestEngineSwitchPath();
    const where = `${pages}, ${path}`;
    if (!runtime?.fibo2) {
      return `${handedOff} To keep Qwen-Image 2.1, turn it off on the ${pages}, under ${path}.`;
    }
    // Fibo: with the switch off, config.ts runs the 2.1 pass keeping the engine and gives the
    // result to Fibo unless it is a nude still (fibo2RendersStill); a nude one renders on 2.1
    // Turbo when this ComfyUI has it, else stays on Rapid. The same check here, on the same graph.
    const kept = convertQwenEditWorkflowToImage21(structuredClone(prompt), {
      eightStep: true,
      eightStepTurbo: true,
      keepEngine: true,
    });
    const fiboDrawsIt = kept.converted
      ? fibo2RendersStill(kept.workflow)
      : !isNudePrompt(
          String(
            (
              Object.values(prompt).find(
                node =>
                  (node as { class_type?: unknown } | null)?.class_type ===
                  'TextEncodeQwenImageEditPlus'
              ) as { inputs?: { prompt?: unknown } } | undefined
            )?.inputs?.prompt ?? ''
          )
        );
    if (fiboDrawsIt) {
      return `${handedOff} To keep Fibo 2.0 Edit Turbo, turn it off on the ${pages}, under ${path}.`;
    }
    if (turboInstalled === true) {
      return `${handedOff} If you turn that off (${where}), this pose renders on Qwen-Image 2.1 Turbo instead, because Fibo doesn’t draw nude stills.`;
    }
    if (turboInstalled === false) {
      return `${handedOff} Turning that off (${where}) won’t change it yet: Fibo doesn’t draw nude stills, and Qwen-Image 2.1 Turbo isn’t installed. To install it, go to ${getModelsPath()} and choose “Qwen-Image 2.1 Turbo (8-step)”.`;
    }
    return `${handedOff} If you turn that off (${where}), this pose renders on Qwen-Image 2.1 Turbo if it’s installed, or stays on Rapid if not, because Fibo doesn’t draw nude stills.`;
  }
  if (reason === 'no-sampler') {
    return `Rendered on Rapid AIO, not ${picked}: this engine’s workflow couldn’t be adapted for this shot.`;
  }
  if (runtime?.fibo2) {
    // Where it installs, in the menus' own labels: Settings → ComfyUI → Models → Get models, under the
    // registry's name for it (qwen-image-2.1-edit-turbo-8).
    return `Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: a nude still renders on Qwen-Image 2.1 Turbo, which isn’t installed here. Install “Qwen-Image 2.1 Turbo (8-step)” from ${getModelsPath()}.`;
  }
  return `Rendered on Rapid AIO, not ${picked}.`;
}

async function fetchComfyObjectInfoForPreflight(runtime?: ComfyUiRuntimeConfig) {
  try {
    return await fetchComfyObjectInfoPayload(runtime);
  } catch {
    return null;
  }
}

function buildPreflightFailure(
  preflight: ReturnType<typeof runWorkflowPreflightSync>,
  comfyUrl: string
): ComfyQueueResult {
  return {
    ok: false,
    error: preflight.issues
      .filter(issue => issue.severity === 'error')
      .map(issue => issue.message)
      .join(' · '),
    comfyUrl,
  };
}

function resolveDeadHostFailoverUrl(
  currentUrl: string,
  runtime: ComfyUiRuntimeConfig | undefined,
  error: unknown,
  httpStatus?: number
): string | undefined {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const dead =
    (typeof httpStatus === 'number' && isDeadHostHttpStatus(httpStatus)) ||
    isDeadHostErrorMessage(message) ||
    (typeof httpStatus !== 'number' && isDeadHostErrorMessage(String(error ?? '')));
  if (!dead) {
    return undefined;
  }
  markComfyUiPoolEndpointUnhealthy(currentUrl);
  return pickAlternateComfyUrl(
    parseComfyUiPool(configuredComfyUiPoolExtras(runtime?.comfyPoolUrls)),
    currentUrl
  );
}

export async function queuePromptToComfyUi(
  request: ComfyQueueRequest,
  runtime?: ComfyUiRuntimeConfig,
  options?: {
    preflight?: boolean;
    objectInfo?: Awaited<ReturnType<typeof fetchComfyObjectInfoForPreflight>>;
    /** Try Diffusers /v1/workflow before Comfy /prompt. */
    preferDiffusers?: boolean;
    diffusersUrl?: string;
    /** When Diffusers rejects the graph, fall back to Comfy (default true). */
    allowComfyFallback?: boolean;
    /**
     * Whose files the graph may load (the owner rule). Unset: the work's own (the request's user,
     * or the server job's recorded owner: currentComfyReader).
     */
    fileReader?: ComfyReader;
    /** False: a ComfyUI that is down fails the job; it isn't sent to another pool member. */
    failover?: boolean;
  }
): Promise<ComfyQueueResult> {
  const config = await resolveComfyUiConfigForQueue(runtime);
  let poolRouting = config.poolRouting;
  let routedUrl = config.apiUrl;
  const runPreflight = options?.preflight !== false;
  const preferDiffusers = options?.preferDiffusers === true;
  const allowComfyFallback = options?.allowComfyFallback !== false;
  const failoverUrl: typeof resolveDeadHostFailoverUrl = (...args) =>
    options?.failover === false ? undefined : resolveDeadHostFailoverUrl(...args);

  try {
    const objectInfo =
      config.workflow && runPreflight
        ? (options?.objectInfo ?? (await fetchComfyObjectInfoForPreflight(runtime)))
        : null;

    // Every file the graph loads by name must be one its reader may open (the owner rule), before
    // the preflight, before anything looks for it in ComfyUI or puts a kept copy back there.
    const fileReader =
      options?.fileReader !== undefined ? options.fileReader : await currentComfyReader();
    const checkGraphFiles = (graph: Record<string, unknown> | null | undefined) =>
      assertGraphFilesReadable(fileReader, graph, { comfyUrl: config.apiUrl });

    const promptBody = config.workflow
      ? await (async () => {
          const injected = injectPromptsIntoWorkflow(config.workflow!, request, config, runtime, {
            availableUpscaleModels: objectInfo?.models.upscaleModels,
            availableCheckpoints: objectInfo?.models.checkpoints,
            availableUnets: objectInfo?.models.unets,
            availableVaes: objectInfo?.models.vaes,
            availableClips: objectInfo?.models.clips,
            availableLoras: objectInfo?.models.loras,
            availableFaceRestoreModels: objectInfo?.models.faceRestoreModels,
            availableControlNets: objectInfo?.models.controlNets,
            supportsNeuralUpscaleTileSize: objectInfo?.supportsNeuralUpscaleTileSize,
            availableNodeTypes: objectInfo?.nodeTypes,
            webpSaveAdapters: objectInfo?.webpSaveAdapters,
            fibo2Inventory: fibo2InventoryFrom(objectInfo?.models, objectInfo?.nodeTypes),
          });
          await checkGraphFiles(injected.workflow as Record<string, unknown>);
          const unresolved = findUnresolvedLoaderPlaceholders(injected.workflow);
          if (unresolved.length > 0) {
            const modelHint = request.model ?? runtime?.queueTargetModel ?? 'unknown';
            const loaderHint = [
              request.params?.unetFilename ? `unet=${request.params.unetFilename}` : null,
              request.params?.vaeFilename ? `vae=${request.params.vaeFilename}` : null,
            ]
              .filter(Boolean)
              .join(', ');
            throw new Error(
              `Workflow still has unresolved loader placeholders (${unresolved.join(', ')}) for model "${modelHint}"${loaderHint ? ` (${loaderHint})` : ''}. Set Settings → checkpoint/VAE maps for your model, then retry.`
            );
          }

          if (runPreflight) {
            const preflight = runWorkflowPreflightSync({
              workflow: injected.workflow,
              model: request.model ?? runtime?.queueTargetModel ?? 'qwen-image-2512',
              syncWorkflowLoadersToModel: runtime?.syncWorkflowLoadersToModel,
              knownNodeTypes: objectInfo?.nodeTypes,
              models: objectInfo?.models,
              objectInfoUnavailable: !objectInfo,
              customTokens: runtime?.customTokens,
              lightningAlreadyPrepared: true,
              stackLoraFilenames: resolveActiveLoraStack(runtime?.loraLibrary).map(
                entry => entry.filename
              ),
            });
            if (!preflight.ok) {
              return {
                kind: 'preflight_failed' as const,
                preflight,
              };
            }
          }

          return {
            kind: 'ready' as const,
            injected,
          };
        })()
      : {
          kind: 'minimal' as const,
        };

    if (promptBody.kind === 'preflight_failed') {
      return buildPreflightFailure(promptBody.preflight, config.apiUrl);
    }
    const checkedGraph =
      promptBody.kind === 'ready'
        ? (promptBody.injected.workflow as Record<string, unknown>)
        : undefined;
    // One ComfyUI only: in a pool the pictures may sit on whichever host the job is routed to.
    const singleHost =
      !poolRouting?.strategy || ['user', 'client', 'env'].includes(poolRouting.strategy);
    if (promptBody.kind === 'ready' && runPreflight) {
      const graph = promptBody.injected.workflow as Record<string, unknown>;
      const missingInputs = await findMissingComfyInputs(config.apiUrl, graph);
      // The app keeps its own copy of the pictures it uploads: put missing ones back (a new
      // ComfyUI install, a cleaned input folder, another host in the pool).
      const { stillMissing } =
        missingInputs.length > 0
          ? await restoreComfyInputsFromStore(config.apiUrl, missingInputs)
          : { stillMissing: [] };
      if (stillMissing.length > 0 && singleHost) {
        return {
          ok: false,
          error: missingComfyInputsMessage(stillMissing),
          comfyUrl: config.apiUrl,
        };
      }
      // Keep copies of the pictures this ComfyUI has that the app has not kept yet.
      const missingKeys = new Set(
        missingInputs.map(ref => `${ref.type}/${ref.subfolder}/${ref.filename}`)
      );
      void captureComfyInputs(
        config.apiUrl,
        comfyInputFilesInGraph(graph).filter(
          ref => !missingKeys.has(`${ref.type}/${ref.subfolder}/${ref.filename}`)
        )
      ).catch(() => {});
    }

    const resolvedPromptBody =
      promptBody.kind === 'ready'
        ? {
            prompt: promptBody.injected.workflow,
            workflowSource:
              config.workflowSource === 'env' ? ('env' as const) : ('client' as const),
            replacements: {
              positive: promptBody.injected.positiveReplacements,
              negative: promptBody.injected.negativeReplacements,
            },
          }
        : {
            prompt: buildMinimalWorkflow(request.prompt, request.nodeTitle),
            workflowSource: 'minimal' as const,
            replacements: { positive: 1, negative: 0 },
          };

    const initialWorkflow =
      typeof resolvedPromptBody.prompt === 'object' && resolvedPromptBody.prompt
        ? (resolvedPromptBody.prompt as Record<string, unknown>)
        : null;
    const hooked = await applyServerPluginQueueHooks({
      request,
      workflow: initialWorkflow,
      runtime,
    });
    if (!hooked.ok) {
      return {
        ok: false,
        error: hooked.error,
        comfyUrl: config.apiUrl,
        engineId: 'comfyui',
        poolRouting,
      };
    }

    const activeRequest = hooked.request;
    type ActivePromptBody = {
      prompt: Record<string, unknown>;
      workflowSource: 'client' | 'env' | 'minimal';
      replacements: { positive: number; negative: number };
    };
    let activePromptBody: ActivePromptBody = {
      prompt:
        typeof resolvedPromptBody.prompt === 'object' && resolvedPromptBody.prompt
          ? (resolvedPromptBody.prompt as Record<string, unknown>)
          : {},
      workflowSource: resolvedPromptBody.workflowSource,
      replacements: resolvedPromptBody.replacements,
    };

    const promptRewritten =
      activeRequest.prompt !== request.prompt ||
      (activeRequest.negativePrompt ?? '') !== (request.negativePrompt ?? '') ||
      activeRequest.params !== request.params;
    const workflowRewritten = hooked.workflow && hooked.workflow !== initialWorkflow;

    if (workflowRewritten && hooked.workflow) {
      activePromptBody = {
        ...activePromptBody,
        prompt: hooked.workflow,
      };
    } else if (promptRewritten && config.workflow && promptBody.kind === 'ready') {
      const reinjected = injectPromptsIntoWorkflow(
        config.workflow,
        activeRequest,
        config,
        runtime,
        {
          availableUpscaleModels: objectInfo?.models.upscaleModels,
          availableCheckpoints: objectInfo?.models.checkpoints,
          availableUnets: objectInfo?.models.unets,
          availableVaes: objectInfo?.models.vaes,
          availableClips: objectInfo?.models.clips,
          availableLoras: objectInfo?.models.loras,
          availableFaceRestoreModels: objectInfo?.models.faceRestoreModels,
          availableControlNets: objectInfo?.models.controlNets,
          supportsNeuralUpscaleTileSize: objectInfo?.supportsNeuralUpscaleTileSize,
          availableNodeTypes: objectInfo?.nodeTypes,
          webpSaveAdapters: objectInfo?.webpSaveAdapters,
          fibo2Inventory: fibo2InventoryFrom(objectInfo?.models, objectInfo?.nodeTypes),
        }
      );
      activePromptBody = {
        prompt: reinjected.workflow as Record<string, unknown>,
        workflowSource: resolvedPromptBody.workflowSource,
        replacements: {
          positive: reinjected.positiveReplacements,
          negative: reinjected.negativeReplacements,
        },
      };
    } else if (promptRewritten && promptBody.kind === 'minimal') {
      activePromptBody = {
        prompt: buildMinimalWorkflow(activeRequest.prompt, activeRequest.nodeTitle) as Record<
          string,
          unknown
        >,
        workflowSource: 'minimal',
        replacements: { positive: 1, negative: 0 },
      };
    }

    // Last stop before /prompt (after sampler overrides and plugin hooks): a Qwen-Image 2.1
    // still with two or more references must sample at cfg 1 — above it ComfyUI segfaults.
    let queueNoteFields: { queueNotes?: string[] } = {};
    const comfyEncoderSlots = objectInfo ? (objectInfo.editEncoderImageSlots ?? null) : null;
    // What each picture is, when the job says (picture-roles.ts): the notes name it.
    const pictureRoles = readQueuePictureRoles(activeRequest.params?.inputImageRoles);
    // Qwen-Image 2.1 picked, but the still went out on the Rapid AIO edit graph it was built
    // from (the per-pose hand-off): said on the take, never silently (#321). It leads whichever
    // engine's notes the take ends up with.
    const handOffNote =
      runtime?.qwenRenderer === 'qwen-image-2.1' &&
      activePromptBody.prompt &&
      typeof activePromptBody.prompt === 'object'
        ? qwenImage21HandOffNote(
            activePromptBody.prompt as Record<string, unknown>,
            runtime,
            objectInfo
              ? hasQwenImage21TurboCheckpoint({ unets: objectInfo.models.unets }) ||
                  hasQwenImage21TurboLoraRoute({
                    unets: objectInfo.models.unets,
                    loras: objectInfo.models.loras,
                  })
              : null
          )
        : null;
    // A talking clip that went on H3's plain model because this ComfyUI lacks its reference
    // nodes: its kept voice (or read, or a conversation's voices) went unused — said (#393).
    const h3VoiceNote =
      activePromptBody.prompt && typeof activePromptBody.prompt === 'object'
        ? h3VoiceFallbackNote(
            activePromptBody.prompt as Record<string, unknown>,
            activeRequest.params,
            objectInfo?.nodeTypes
          )
        : null;
    // The user's mapped or picked workflow wasn't found: the system workflow stood in (B5).
    const missingWorkflow = runtime?.workflowNotFound?.trim();
    const leadNotes = [
      handOffNote,
      h3VoiceNote,
      missingWorkflow ? workflowNotFoundNote(runtime?.workflowNotFoundName) : null,
    ].filter((note): note is string => Boolean(note));
    const noteFieldsFor = (notes: string[]): { queueNotes?: string[] } => {
      const all = [...leadNotes, ...notes];
      return all.length > 0 ? { queueNotes: all } : {};
    };
    if (activePromptBody.prompt && typeof activePromptBody.prompt === 'object') {
      clampQwenImage21MultiReferenceCfg(activePromptBody.prompt);
      // No picture link on an edit encoder input this ComfyUI's node lacks (core's
      // TextEncodeQwenImageEditPlus: image1–3): ComfyUI fails the job on one. What was taken off
      // goes back with the result (queueNotes), for the take's notes and the Gallery entry.
      // A Diffusers job is capped on its own copy, at that engine's limit, in the Diffusers branch
      // below; the graph itself is capped at ComfyUI's only if it falls back to ComfyUI. The
      // node list: an object when it was read (an encoder it doesn't list: "not listed"), null
      // when it wasn't.
      if (!preferDiffusers) {
        const { notes } = capQwenEditEncoderForEngine(
          activePromptBody.prompt as Record<string, unknown>,
          'comfyui',
          comfyEncoderSlots,
          pictureRoles
        );
        queueNoteFields = noteFieldsFor(notes);
      }
      // Then a cfg-1 Qwen-Image 2.1 encode reads its pictures once (Castcut nodes 1.10.0+).
      if (!preferDiffusers) {
        activePromptBody = {
          ...activePromptBody,
          prompt: withCastcutQwen21Encode(
            activePromptBody.prompt as Record<string, unknown>,
            objectInfo?.nodeTypes
          ),
        };
      }
    }

    // A plugin hook (or a re-injection) changed the graph: its files are checked again.
    if (
      activePromptBody.prompt &&
      typeof activePromptBody.prompt === 'object' &&
      activePromptBody.prompt !== checkedGraph
    ) {
      await checkGraphFiles(activePromptBody.prompt as Record<string, unknown>);
    }

    // What the job is made from, read from the graph as it is sent (a Diffusers copy is capped from
    // it): kept against its prompt id, so its outputs follow each source's holds when they are
    // recorded (graph-job-sources-server.ts). On ComfyUI it is kept before the send, under the id
    // the app gives the job; not kept, nothing is sent. Diffusers names its jobs itself, so there
    // it is kept as soon as the id is known and before the job is recorded as the owner's; not
    // kept, the job isn't the owner's and its outputs get the picture check.
    const { JobSourceNotChecked, prepareGraphJobSources, recordGraphJobSources } =
      await import('./graph-job-sources-server');
    let jobSources: Awaited<ReturnType<typeof prepareGraphJobSources>>;
    try {
      jobSources = await prepareGraphJobSources(activePromptBody.prompt, {
        comfyUrl: config.apiUrl,
        reader: fileReader,
        sounds: true,
      });
    } catch (error) {
      if (!(error instanceof JobSourceNotChecked)) throw error;
      return { ok: false, error: error.message, comfyUrl: config.apiUrl };
    }
    const keepJobSources = async (
      promptId: string | undefined,
      knownOutputs: readonly string[] = []
    ): Promise<boolean> => {
      try {
        await recordGraphJobSources(promptId, jobSources);
        if (promptId && knownOutputs.length) {
          const { linkAdultJobOutputs } = await import('../sqlite/adult-held');
          linkAdultJobOutputs(
            promptId,
            knownOutputs.map(filename => ({ filename, subfolder: '', type: 'output' }))
          );
        }
        return true;
      } catch (error) {
        console.error("[comfyui] a job's sources could not be recorded:", error);
        return false;
      }
    };
    const sourcesNotKept = (
      comfyUrl: string,
      engineId: 'comfyui' | 'diffusers'
    ): ComfyQueueResult => ({
      ok: false,
      error:
        engineId === 'comfyui'
          ? 'The job was not sent: what it is made from could not be recorded.'
          : 'The job was sent, but what it is made from could not be recorded: its result waits for the picture check.',
      comfyUrl,
      engineId,
    });
    const jobScene = await jobSceneOf(request);
    // The id ComfyUI runs the job under (ComfyUI takes a client-set `prompt_id` on /prompt).
    const comfyPromptId = randomUUID();
    const sourcesRecorded = jobSources.sources.length > 0 || jobSources.ownCheck;
    // ComfyUI answered with another id (a build before v0.3.45 ignores `prompt_id`): the sources
    // kept under the id sent are kept again under the id it runs under, and the job goes on (the
    // row under the id sent is pruned with the others). Not kept: the job is not taken as the
    // owner's and its outputs get the check.
    const sentIdNotKept = (answered: string | undefined, comfyUrl: string): ComfyQueueResult => ({
      ok: false,
      error: `ComfyUI ran the job under id ${answered ?? '(none)'}, not the id it was sent with, and what it is made from could not be recorded under it: its result waits for the picture check.`,
      comfyUrl,
      engineId: 'comfyui',
    });
    const answeredIdKept = async (answered: string | undefined): Promise<boolean> =>
      !sourcesRecorded ||
      answered === comfyPromptId ||
      (Boolean(answered?.trim()) && (await keepJobSources(answered)));

    const clientId =
      activeRequest.clientId?.trim() ||
      `srv${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;

    if (preferDiffusers && activePromptBody.prompt && typeof activePromptBody.prompt === 'object') {
      const { classifyDiffusersWorkflow, queueDiffusersWorkflow } =
        await import('../engine/diffusers-client');
      const graph = activePromptBody.prompt as Record<string, unknown>;
      // What Diffusers gets: a copy capped at its own four pictures (its notes for this job).
      const forDiffusers = capQwenEditEncoderForEngine(graph, 'diffusers', null, pictureRoles);
      const diffusersGraph = forDiffusers.workflow;
      queueNoteFields = noteFieldsFor(forDiffusers.notes);
      const classified = await classifyDiffusersWorkflow(diffusersGraph, options?.diffusersUrl);
      let diffusersFallbackReason: string | undefined;
      if (classified?.supported) {
        const { freeComfyUiMemoryServer } = await import('./free-server');
        // Only an idle ComfyUI; not freed, the job is queued on Diffusers all the same.
        await freeComfyUiMemoryServer();
        // Diffusers names the job's picture `<prompt id>.png`: linked with its sources, before
        // the job is recorded as the owner's and before anything can ask for it
        // (engine-file-owner-server.ts links any later one when it is judged).
        const queued = await queueDiffusersWorkflow(
          {
            prompt: diffusersGraph,
            client_id: clientId,
          },
          options?.diffusersUrl,
          { beforeOwner: id => keepJobSources(id, [`${id}.png`]) }
        );
        if (queued.sourcesNotKept) {
          return {
            ...sourcesNotKept(
              queued.engineUrl ?? options?.diffusersUrl ?? config.apiUrl,
              'diffusers'
            ),
            ...(queued.promptId ? { promptId: queued.promptId } : {}),
            clientId,
          };
        }
        if (queued.ok && queued.promptId) {
          writeQueueArtifact({
            prompt: activeRequest.prompt,
            negativePrompt: activeRequest.negativePrompt,
            promptId: queued.promptId,
            comfyUrl: queued.engineUrl ?? options?.diffusersUrl ?? '',
            workflow: diffusersGraph,
          });
          // Whose job this is (the owner rule: comfy-file-owners.ts).
          await noteQueuedComfyJob(queued.promptId, queued.engineUrl ?? options?.diffusersUrl);
          const success: ComfyQueueResult = {
            ok: true,
            promptId: queued.promptId,
            comfyUrl: queued.engineUrl ?? options?.diffusersUrl ?? config.apiUrl,
            clientId,
            workflowSource: 'diffusers-workflow',
            engineId: 'diffusers',
            family: classified.family,
            replacements: activePromptBody.replacements,
            ...queueNoteFields,
          };
          void dispatchServerQueuePost({
            request: activeRequest,
            result: success,
            workflow: diffusersGraph,
          });
          return success;
        }
        if (!allowComfyFallback) {
          const failure: ComfyQueueResult = {
            ok: false,
            error: queued.error ?? 'Diffusers workflow queue failed.',
            comfyUrl: queued.engineUrl ?? options?.diffusersUrl ?? config.apiUrl,
            clientId,
            workflowSource: 'diffusers-workflow',
            engineId: 'diffusers',
            family: classified.family,
            replacements: activePromptBody.replacements,
            ...queueNoteFields,
          };
          void dispatchServerQueuePost({
            request: activeRequest,
            result: failure,
            workflow: diffusersGraph,
          });
          return failure;
        }
        diffusersFallbackReason =
          queued.error?.trim() || 'Diffusers queue failed after classify supported the graph.';
      } else if (!allowComfyFallback) {
        const failure: ComfyQueueResult = {
          ok: false,
          error:
            classified?.reason || 'Workflow not supported by Diffusers; Comfy fallback disabled.',
          comfyUrl: options?.diffusersUrl ?? config.apiUrl,
          clientId,
          workflowSource: 'diffusers-workflow',
          engineId: 'diffusers',
          family: classified?.family,
          replacements: activePromptBody.replacements,
          ...queueNoteFields,
        };
        void dispatchServerQueuePost({
          request: activeRequest,
          result: failure,
          workflow: diffusersGraph,
        });
        return failure;
      } else {
        const nodes =
          classified?.unsupportedNodes && classified.unsupportedNodes.length > 0
            ? ` Unsupported: ${classified.unsupportedNodes.slice(0, 4).join(', ')}${
                classified.unsupportedNodes.length > 4 ? '…' : ''
              }.`
            : '';
        diffusersFallbackReason = `${
          classified?.reason || 'Workflow not natively supported by Diffusers.'
        }${nodes}`;
      }

      // Falling back to ComfyUI: the graph capped at ComfyUI's own limit, with its latent rule;
      // the notes are this job's on ComfyUI (Diffusers' copy and its notes are not what ran).
      const { notes: comfyNotes } = capQwenEditEncoderForEngine(
        graph,
        'comfyui',
        comfyEncoderSlots,
        pictureRoles
      );
      queueNoteFields = noteFieldsFor(comfyNotes);

      // Fall through to Comfy with an explicit fallback tag for UI honesty.
      const comfyFallbackMeta = {
        workflowSource: 'comfy-fallback' as const,
        diffusersFallbackReason,
        family: classified?.family,
      };

      const postPrompt = (apiUrl: string) =>
        fetch(`${apiUrl}/prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            buildComfyPromptPostBody({
              prompt: activePromptBody.prompt as Record<string, unknown>,
              clientId,
              front: activeRequest.front === true,
              promptId: comfyPromptId,
            })
          ),
        });

      if (!(await keepJobSources(comfyPromptId))) {
        return { ...sourcesNotKept(routedUrl, 'comfyui'), clientId };
      }
      let workflowResponse: Response;
      try {
        workflowResponse = await postPrompt(routedUrl);
      } catch (error) {
        const alt = failoverUrl(routedUrl, runtime, error);
        if (!alt) {
          throw error;
        }
        routedUrl = alt;
        poolRouting = { strategy: 'failover' };
        workflowResponse = await postPrompt(routedUrl);
      }

      if (!workflowResponse.ok && isDeadHostHttpStatus(workflowResponse.status)) {
        const alt = failoverUrl(
          routedUrl,
          runtime,
          workflowResponse.statusText,
          workflowResponse.status
        );
        if (alt) {
          routedUrl = alt;
          poolRouting = { strategy: 'failover' };
          workflowResponse = await postPrompt(routedUrl);
        }
      }

      if (!workflowResponse.ok) {
        const text = await workflowResponse.text();
        const failure: ComfyQueueResult = {
          ok: false,
          error: formatComfyUiQueueValidationError(
            text || `ComfyUI returned ${workflowResponse.status}`
          ),
          comfyUrl: routedUrl,
          clientId,
          ...comfyFallbackMeta,
          engineId: 'comfyui',
          replacements: activePromptBody.replacements,
          ...queueNoteFields,
          poolRouting,
        };
        void dispatchServerQueuePost({
          request: activeRequest,
          result: failure,
          workflow: graph,
        });
        return failure;
      }

      const data = (await workflowResponse.json()) as { prompt_id?: string };

      writeQueueArtifact({
        prompt: activeRequest.prompt,
        negativePrompt: activeRequest.negativePrompt,
        promptId: data.prompt_id,
        comfyUrl: routedUrl,
        workflow: graph,
      });

      rememberQueuedGraphForWarmUp(graph, activeRequest.model);
      rememberSubmittedGraph({
        promptId: data.prompt_id,
        comfyUrl: routedUrl,
        model: activeRequest.model,
        graph,
        scene: jobScene,
      });
      if (!(await answeredIdKept(data.prompt_id))) {
        return { ...sentIdNotKept(data.prompt_id, routedUrl), clientId };
      }
      await noteQueuedComfyJob(data.prompt_id, routedUrl);
      const success: ComfyQueueResult = {
        ok: true,
        promptId: data.prompt_id,
        comfyUrl: routedUrl,
        clientId,
        ...comfyFallbackMeta,
        engineId: 'comfyui',
        replacements: activePromptBody.replacements,
        ...queueNoteFields,
        poolRouting,
      };
      void dispatchServerQueuePost({
        request: activeRequest,
        result: success,
        workflow: graph,
      });
      return success;
    }

    const postPrompt = (apiUrl: string) =>
      fetch(`${apiUrl}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildComfyPromptPostBody({
            prompt: activePromptBody.prompt as Record<string, unknown>,
            clientId,
            front: activeRequest.front === true,
            promptId: comfyPromptId,
          })
        ),
      });

    if (!(await keepJobSources(comfyPromptId))) {
      return { ...sourcesNotKept(routedUrl, 'comfyui'), clientId };
    }
    let workflowResponse: Response;
    try {
      workflowResponse = await postPrompt(routedUrl);
    } catch (error) {
      const alt = failoverUrl(routedUrl, runtime, error);
      if (!alt) {
        throw error;
      }
      routedUrl = alt;
      poolRouting = { strategy: 'failover' };
      workflowResponse = await postPrompt(routedUrl);
    }

    if (!workflowResponse.ok && isDeadHostHttpStatus(workflowResponse.status)) {
      const alt = failoverUrl(
        routedUrl,
        runtime,
        workflowResponse.statusText,
        workflowResponse.status
      );
      if (alt) {
        routedUrl = alt;
        poolRouting = { strategy: 'failover' };
        workflowResponse = await postPrompt(routedUrl);
      }
    }

    if (!workflowResponse.ok) {
      const text = await workflowResponse.text();
      const failure: ComfyQueueResult = {
        ok: false,
        error: formatComfyUiQueueValidationError(
          text || `ComfyUI returned ${workflowResponse.status}`
        ),
        comfyUrl: routedUrl,
        clientId,
        workflowSource: activePromptBody.workflowSource,
        engineId: 'comfyui',
        replacements: activePromptBody.replacements,
        ...queueNoteFields,
        poolRouting,
      };
      void dispatchServerQueuePost({
        request: activeRequest,
        result: failure,
        workflow:
          typeof activePromptBody.prompt === 'object'
            ? (activePromptBody.prompt as Record<string, unknown>)
            : undefined,
      });
      return failure;
    }

    const data = (await workflowResponse.json()) as { prompt_id?: string };

    writeQueueArtifact({
      prompt: activeRequest.prompt,
      negativePrompt: activeRequest.negativePrompt,
      promptId: data.prompt_id,
      comfyUrl: routedUrl,
      workflow:
        typeof activePromptBody.prompt === 'object'
          ? (activePromptBody.prompt as Record<string, unknown>)
          : undefined,
    });

    rememberQueuedGraphForWarmUp(activePromptBody.prompt, activeRequest.model);
    rememberSubmittedGraph({
      promptId: data.prompt_id,
      comfyUrl: routedUrl,
      model: activeRequest.model,
      graph: activePromptBody.prompt,
      scene: jobScene,
    });
    if (!(await answeredIdKept(data.prompt_id))) {
      return { ...sentIdNotKept(data.prompt_id, routedUrl), clientId };
    }
    // Whose job this is (the owner rule: comfy-file-owners.ts).
    await noteQueuedComfyJob(data.prompt_id, routedUrl);
    const success: ComfyQueueResult = {
      ok: true,
      promptId: data.prompt_id,
      comfyUrl: routedUrl,
      clientId,
      workflowSource: activePromptBody.workflowSource,
      engineId: 'comfyui',
      replacements: activePromptBody.replacements,
      ...queueNoteFields,
      poolRouting,
    };
    void dispatchServerQueuePost({
      request: activeRequest,
      result: success,
      workflow:
        typeof activePromptBody.prompt === 'object'
          ? (activePromptBody.prompt as Record<string, unknown>)
          : undefined,
    });
    return success;
  } catch (error) {
    if (isComfyGraphFileRefused(error)) {
      return { ok: false, error: 'Not found.', status: 404, comfyUrl: routedUrl };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'ComfyUI unreachable',
      comfyUrl: routedUrl,
      engineId: preferDiffusers ? 'diffusers' : 'comfyui',
    };
  }
}

export type ComfyBatchQueueResult = {
  ok: boolean;
  queued: number;
  failed: number;
  results: ComfyQueueResult[];
  comfyUrl: string;
};

export async function queueBatchToComfyUi(
  requests: ComfyQueueRequest[],
  runtime?: ComfyUiRuntimeConfig,
  options?: {
    preflight?: boolean;
    preferDiffusers?: boolean;
    allowComfyFallback?: boolean;
    diffusersUrl?: string;
    /** As queuePromptToComfyUi's: whose files the graphs may load. */
    fileReader?: ComfyReader;
  }
): Promise<ComfyBatchQueueResult> {
  const config = await resolveComfyUiConfigForQueue(runtime);
  const results: ComfyQueueResult[] = [];
  const runPreflight = options?.preflight !== false;
  const objectInfo =
    runPreflight && config.workflow ? await fetchComfyObjectInfoForPreflight(runtime) : null;

  for (const request of requests) {
    if (!request.prompt.trim()) {
      continue;
    }

    results.push(
      await queuePromptToComfyUi(request, runtime, {
        preflight: runPreflight,
        objectInfo: objectInfo ?? undefined,
        preferDiffusers: options?.preferDiffusers === true,
        allowComfyFallback: options?.allowComfyFallback !== false,
        diffusersUrl: options?.diffusersUrl,
        ...(options?.fileReader !== undefined ? { fileReader: options.fileReader } : {}),
      })
    );
  }

  const queued = results.filter(entry => entry.ok).length;
  return {
    ok: queued > 0,
    queued,
    failed: results.length - queued,
    results,
    comfyUrl: config.apiUrl,
  };
}

function buildMinimalWorkflow(prompt: string, nodeTitle = 'CLIP Text Encode') {
  return {
    '1': {
      class_type: 'CLIPTextEncode',
      inputs: { text: prompt, clip: ['2', 0] },
      _meta: { title: nodeTitle },
    },
    '2': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: 'model.safetensors' },
    },
  };
}
