import type { ComfyUiModelLists } from './object-info';
import { resolveSelectedWorkflowRuntime } from './runtime';
import type { WebpSaveAdapter } from '../workflow/save-format';

const CACHE_TTL_MS = 5 * 60 * 1000;

export type ComfyObjectInfoCachePayload = {
  models: ComfyUiModelLists;
  nodeTypes: Set<string>;
  supportsNeuralUpscaleTileSize: boolean;
  webpSaveAdapters: WebpSaveAdapter[];
};

type CacheEntry = {
  fetchedAt: number;
  comfyUrl: string;
} & ComfyObjectInfoCachePayload;

let memoryCache: CacheEntry | null = null;

function resolveCacheUrl(comfyUrl?: string): string {
  return (
    comfyUrl?.trim().replace(/\/+$/, '') ||
    resolveSelectedWorkflowRuntime()?.apiUrl?.trim().replace(/\/+$/, '') ||
    ''
  );
}

export function readCachedComfyObjectInfoModels(comfyUrl?: string): ComfyUiModelLists | null {
  return readCachedComfyObjectInfo(comfyUrl)?.models ?? null;
}

/**
 * The cached model lists whatever URL they were fetched under — including the server-configured
 * default, which {@link readCachedComfyObjectInfoModels} cannot see when no URL is set in the
 * browser. For "is this model installed?" answers (shown in the picker, and used to pick an
 * engine: the shoe pass, Cast edits). A cache fetched under a different saved address is not used.
 */
export function readAnyCachedComfyObjectInfoModels(): ComfyUiModelLists | null {
  if (!memoryCache || Date.now() - memoryCache.fetchedAt > CACHE_TTL_MS) {
    return null;
  }
  const resolved = resolveCacheUrl();
  if (resolved && memoryCache.comfyUrl !== resolved && memoryCache.comfyUrl !== 'default') {
    return null;
  }
  return memoryCache.models;
}

export function readCachedComfyObjectInfo(comfyUrl?: string): ComfyObjectInfoCachePayload | null {
  const resolved = resolveCacheUrl(comfyUrl);
  if (!resolved || !memoryCache) {
    return null;
  }
  if (memoryCache.comfyUrl !== resolved) {
    return null;
  }
  if (Date.now() - memoryCache.fetchedAt > CACHE_TTL_MS) {
    return null;
  }
  return {
    models: memoryCache.models,
    nodeTypes: memoryCache.nodeTypes,
    supportsNeuralUpscaleTileSize: memoryCache.supportsNeuralUpscaleTileSize,
    webpSaveAdapters: memoryCache.webpSaveAdapters,
  };
}

/**
 * What one request for ComfyUI's inventory came back with: the payload, or why there is none —
 * `offline` (the server could not read ComfyUI), `refused` (the server is not configured with the
 * address the page named, 2026-12-08) or `error` (any other failed answer, a 429 included).
 */
type ObjectInfoResult =
  | { status: 'ok'; payload: ComfyObjectInfoCachePayload }
  | { status: 'offline' | 'refused' | 'error'; payload: null; detail?: string; thrown?: unknown };

/** Requests under way, by ComfyUI URL — callers that arrive before the first answer share it. */
const inFlight = new Map<string, Promise<ObjectInfoResult>>();

/** The cache entry stored under exactly this key ('' is the server's default ComfyUI). */
function readCacheEntry(key: string): ComfyObjectInfoCachePayload | null {
  const stored = key.replace(/\/+$/, '') || 'default';
  if (!memoryCache || memoryCache.comfyUrl !== stored) return null;
  if (Date.now() - memoryCache.fetchedAt > CACHE_TTL_MS) return null;
  return {
    models: memoryCache.models,
    nodeTypes: memoryCache.nodeTypes,
    supportsNeuralUpscaleTileSize: memoryCache.supportsNeuralUpscaleTileSize,
    webpSaveAdapters: memoryCache.webpSaveAdapters,
  };
}

/** One shared request for this key (a request already under way is joined, never repeated). */
function sharedObjectInfoRequest(
  comfyUrl: string,
  forceRefresh: boolean
): Promise<ObjectInfoResult> {
  const pending = inFlight.get(comfyUrl);
  if (pending) return pending;
  const request = requestComfyObjectInfo(comfyUrl, forceRefresh).finally(() => {
    if (inFlight.get(comfyUrl) === request) inFlight.delete(comfyUrl);
  });
  inFlight.set(comfyUrl, request);
  return request;
}

/**
 * ComfyUI's model lists and node types, cached. A page's panels all ask for it on mount, before
 * any answer is cached: each sent its own request (7 on a Day load), and a few page changes used
 * up the route's rate limit (HTTP 429). Concurrent callers now wait on one request.
 */
export async function fetchComfyObjectInfoCached(input?: {
  comfyUrl?: string;
  forceRefresh?: boolean;
}): Promise<ComfyObjectInfoCachePayload | null> {
  const runtime = resolveSelectedWorkflowRuntime();
  const comfyUrl = input?.comfyUrl?.trim() || runtime?.apiUrl?.trim() || '';
  if (!input?.forceRefresh) {
    const cached = readCachedComfyObjectInfo(comfyUrl);
    if (cached) {
      return cached;
    }
    const pending = inFlight.get(comfyUrl);
    if (pending) {
      return unwrapObjectInfoResult(await pending);
    }
  } else {
    clearComfyObjectInfoCache();
  }
  const request = requestComfyObjectInfo(comfyUrl, input?.forceRefresh === true).finally(() => {
    if (inFlight.get(comfyUrl) === request) inFlight.delete(comfyUrl);
  });
  inFlight.set(comfyUrl, request);
  return unwrapObjectInfoResult(await request);
}

/** The payload, or null; a request that threw throws again (as it did before results). */
function unwrapObjectInfoResult(result: ObjectInfoResult): ComfyObjectInfoCachePayload | null {
  if (result.status === 'ok') return result.payload;
  if (result.status === 'error' && result.thrown !== undefined) throw result.thrown;
  return null;
}

async function requestComfyObjectInfo(
  comfyUrl: string,
  forceRefresh: boolean
): Promise<ObjectInfoResult> {
  const params = new URLSearchParams();
  if (comfyUrl) {
    params.set('comfyUrl', comfyUrl);
  }
  if (forceRefresh) {
    params.set('forceRefresh', '1');
  }
  const query = params.toString() ? `?${params.toString()}` : '';
  let data: {
    models?: ComfyUiModelLists;
    nodeTypes?: string[];
    supportsNeuralUpscaleTileSize?: boolean;
    webpSaveAdapters?: WebpSaveAdapter[];
    offline?: boolean;
    error?: string;
    code?: string;
  };
  let ok: boolean;
  let httpStatus: number | undefined;
  try {
    const response = await fetch(`/api/comfyui/object-info${query}`);
    ok = response.ok;
    httpStatus = response.status;
    if (!ok) {
      // A refused address answers 400 with its code (the route's AddressNotConfiguredError).
      const body = (await response.json().catch(() => null)) as typeof data | null;
      if (body?.code === 'address_not_configured') {
        return { status: 'refused', payload: null, detail: body.error };
      }
      return {
        status: 'error',
        payload: null,
        detail: body?.error || (httpStatus ? `HTTP ${httpStatus}` : 'no answer'),
      };
    }
    data = (await response.json()) as typeof data;
  } catch (error) {
    return {
      status: 'error',
      payload: null,
      detail: error instanceof Error ? error.message : String(error),
      thrown: error,
    };
  }
  if (!data.models) {
    return {
      status: data.offline ? 'offline' : 'error',
      payload: null,
      detail: data.error || undefined,
    };
  }

  memoryCache = {
    fetchedAt: Date.now(),
    comfyUrl: comfyUrl.replace(/\/+$/, '') || 'default',
    models: data.models,
    nodeTypes: new Set(data.nodeTypes ?? []),
    supportsNeuralUpscaleTileSize: data.supportsNeuralUpscaleTileSize === true,
    webpSaveAdapters: Array.isArray(data.webpSaveAdapters) ? data.webpSaveAdapters : [],
  };
  return {
    status: 'ok',
    payload: {
      models: memoryCache.models,
      nodeTypes: memoryCache.nodeTypes,
      supportsNeuralUpscaleTileSize: memoryCache.supportsNeuralUpscaleTileSize,
      webpSaveAdapters: memoryCache.webpSaveAdapters,
    },
  };
}

/**
 * Page addresses the server refused for this tab (not one it is configured with): asked through
 * the server's default ComfyUI from then on, so the request and the cache key are the address
 * the server accepts.
 */
const refusedPageAddresses = new Set<string>();

export type ComfyInventoryRead =
  | {
      state: 'ok';
      models: ComfyUiModelLists;
      /** The page's saved address the server refused; the server's default answered instead. */
      refusedAddress?: string;
    }
  | {
      /** `offline`: ComfyUI did not answer the server; `error`: the request itself failed. */
      state: 'offline' | 'error';
      detail?: string;
      refusedAddress?: string;
    };

/**
 * ComfyUI's inventory for a decision a page shows (is this engine installed?), with why it is
 * missing when it is. Through the shared cache and its shared requests. `fresh`: past the page's
 * cache (the server's own check still applies); `forceServer`: past the server's cache too. A
 * request already under way is joined instead of sending another. The page's saved
 * address is used while the server accepts it; once refused, the server's default ComfyUI.
 */
export async function readComfyInventory(input?: {
  fresh?: boolean;
  /** Past the server's cache too (a full read of ComfyUI's inventory). Implies `fresh`. */
  forceServer?: boolean;
}): Promise<ComfyInventoryRead> {
  const pageUrl = resolveSelectedWorkflowRuntime()?.apiUrl?.trim().replace(/\/+$/, '') || '';
  const refused = pageUrl && refusedPageAddresses.has(pageUrl) ? pageUrl : undefined;
  const key = refused ? '' : pageUrl;
  const forceServer = input?.forceServer === true;
  const result = await readInventoryKey(key, forceServer || input?.fresh === true, forceServer);
  if (result.status === 'refused' && key) {
    refusedPageAddresses.add(key);
    return readComfyInventory(input);
  }
  const withRefused = refused ? { refusedAddress: refused } : {};
  if (result.status === 'ok') {
    return { state: 'ok', models: result.payload.models, ...withRefused };
  }
  return {
    state: result.status === 'offline' ? 'offline' : 'error',
    ...(result.detail ? { detail: result.detail } : {}),
    ...withRefused,
  };
}

async function readInventoryKey(
  key: string,
  fresh: boolean,
  forceServer: boolean
): Promise<ObjectInfoResult> {
  if (!fresh) {
    const cached = readCacheEntry(key);
    if (cached) return { status: 'ok', payload: cached };
  }
  return sharedObjectInfoRequest(key, forceServer);
}

/** Tests only: forget the refused page addresses. */
export function resetRefusedComfyAddressesForTests(): void {
  refusedPageAddresses.clear();
}

export async function fetchComfyObjectInfoModelsCached(input?: {
  comfyUrl?: string;
  forceRefresh?: boolean;
}): Promise<ComfyUiModelLists | null> {
  const payload = await fetchComfyObjectInfoCached(input);
  return payload?.models ?? null;
}

export async function fetchComfyObjectInfoNodeTypesCached(input?: {
  comfyUrl?: string;
}): Promise<Set<string> | null> {
  const comfyUrl =
    input?.comfyUrl?.trim() || resolveSelectedWorkflowRuntime()?.apiUrl?.trim() || '';
  const cached = readCachedComfyObjectInfo(comfyUrl);
  if (cached && cached.nodeTypes.size) {
    return cached.nodeTypes;
  }

  const payload = await fetchComfyObjectInfoCached({ comfyUrl });
  return payload?.nodeTypes ?? null;
}

export function patchCachedComfyLoraList(loras: string[], comfyUrl?: string): void {
  const resolved = resolveCacheUrl(comfyUrl);
  if (!memoryCache) {
    return;
  }
  if (resolved && memoryCache.comfyUrl !== resolved && memoryCache.comfyUrl !== 'default') {
    return;
  }
  memoryCache = {
    ...memoryCache,
    fetchedAt: Date.now(),
    models: {
      ...memoryCache.models,
      loras: [...new Set(loras.map(name => name.trim()).filter(Boolean))],
    },
  };
}

export async function fetchComfyLoraInventory(input?: {
  comfyUrl?: string;
  forceRefresh?: boolean;
}): Promise<string[] | null> {
  const files = await fetchComfyLoraInventoryFiles(input);
  return files ? files.map(file => file.name) : null;
}

export type ComfyLoraInventoryFile = {
  name: string;
  pathIndex: number;
};

export async function fetchComfyLoraInventoryFiles(input?: {
  comfyUrl?: string;
  forceRefresh?: boolean;
}): Promise<ComfyLoraInventoryFile[] | null> {
  const comfyUrl =
    input?.comfyUrl?.trim() || resolveSelectedWorkflowRuntime()?.apiUrl?.trim() || '';
  const params = new URLSearchParams({ folder: 'loras' });
  if (comfyUrl) {
    params.set('comfyUrl', comfyUrl);
  }
  try {
    const response = await fetch(`/api/comfyui/models?${params.toString()}`);
    if (response.ok) {
      const data = (await response.json()) as {
        files?: string[];
        models?: Array<{ name?: string; pathIndex?: number }>;
      };
      const fromModels = Array.isArray(data.models)
        ? data.models
            .map(file => ({
              name: file.name?.trim() ?? '',
              pathIndex: typeof file.pathIndex === 'number' ? file.pathIndex : 0,
            }))
            .filter(file => file.name)
        : [];
      const fromFiles = Array.isArray(data.files)
        ? data.files.map(name => ({ name: name.trim(), pathIndex: 0 })).filter(file => file.name)
        : [];
      const files = fromModels.length > 0 ? fromModels : fromFiles;
      if (files.length > 0) {
        patchCachedComfyLoraList(
          files.map(file => file.name),
          comfyUrl
        );
        return files;
      }
    }
  } catch {
    // fall through to object_info
  }

  const models = await fetchComfyObjectInfoModelsCached({
    comfyUrl: comfyUrl || undefined,
    forceRefresh: input?.forceRefresh,
  });
  const loras = models?.loras ?? null;
  return loras ? loras.map(name => ({ name, pathIndex: 0 })) : null;
}

export function comfyLoraPreviewSrc(filename: string, pathIndex = 0, comfyUrl?: string): string {
  const params = new URLSearchParams({
    folder: 'loras',
    filename,
    pathIndex: String(pathIndex),
  });
  if (comfyUrl?.trim()) {
    params.set('comfyUrl', comfyUrl.trim());
  }
  return `/api/comfyui/model-preview?${params.toString()}`;
}

export async function fetchLoraTriggerPhrase(filename: string, comfyUrl?: string): Promise<string> {
  const trimmed = filename.trim();
  if (!trimmed) {
    return '';
  }
  const params = new URLSearchParams({
    folder: 'loras',
    filename: trimmed,
  });
  if (comfyUrl?.trim()) {
    params.set('comfyUrl', comfyUrl.trim());
  }
  try {
    const response = await fetch(`/api/comfyui/view-metadata?${params.toString()}`);
    if (!response.ok) {
      return '';
    }
    const data = (await response.json()) as { triggerPhrase?: string };
    return typeof data.triggerPhrase === 'string' ? data.triggerPhrase.trim() : '';
  } catch {
    return '';
  }
}

export function clearComfyObjectInfoCache(): void {
  memoryCache = null;
}
