/**
 * Server-only: unload the models a same-machine LLM server holds on the GPU, so a ComfyUI job
 * that ran out of memory can retry at the same quality. A 24 GB card fits a Qwen render or the
 * LM Studio vision model comfortably — not always both.
 *
 * Only loopback LLM hosts (they share this machine's GPU with ComfyUI). LM Studio unloads via its
 * REST API; Ollama via keep_alive 0. Both reload on the next request (LM Studio JIT loading,
 * Ollama on demand), so the only cost is that reload.
 */

import { getLlmConfig } from './client';
import { LOCAL_LLM_ALIAS, localLlmEndpoint, localLlmHooks } from './local';

export type FreeLlmVramResult = {
  /** Model / instance ids that were unloaded. */
  freed: string[];
  /** Why nothing was done (remote host, nothing loaded, unknown server). */
  skipped?: string;
};

const TIMEOUT_MS = 8_000;

export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  return response.ok ? response.json() : null;
}

async function postJson(url: string, body: unknown): Promise<boolean> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response.ok;
}

/** A model loaded on a same-machine LLM server: its instance id (Ollama: its name) and key. */
export type LoadedLlmModel = { id: string; key?: string };

/** LM Studio `GET /api/v1/models` → loaded instances, each with its model's key. */
export function lmStudioLoadedInstances(payload: unknown): LoadedLlmModel[] {
  const models = (payload as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  return models.flatMap(model => {
    const record = model as { key?: unknown; loaded_instances?: unknown };
    const key = typeof record.key === 'string' && record.key.trim() ? record.key : undefined;
    const instances = record.loaded_instances;
    return Array.isArray(instances)
      ? instances
          .map(instance => (instance as { id?: unknown }).id)
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map(id => (key ? { id, key } : { id }))
      : [];
  });
}

/** LM Studio `GET /api/v1/models` → loaded instance ids. */
export function lmStudioLoadedInstanceIds(payload: unknown): string[] {
  return lmStudioLoadedInstances(payload).map(instance => instance.id);
}

/**
 * LM Studio `GET /api/v1/models` → the context length the model is loaded with (its first loaded
 * instance), or null when it isn't loaded / the server isn't LM Studio. A model loaded at 2,048
 * tokens cut the Story writer's answer off mid-scene (2026-10-15).
 */
export function lmStudioLoadedContextLength(payload: unknown, model: string): number | null {
  const models = (payload as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  const want = model.trim().toLowerCase();
  for (const entry of models) {
    const record = entry as { key?: unknown; loaded_instances?: unknown };
    const instances = Array.isArray(record.loaded_instances) ? record.loaded_instances : [];
    for (const instance of instances) {
      const item = instance as { id?: unknown; config?: { context_length?: unknown } };
      const names = [record.key, item.id].map(value => String(value ?? '').toLowerCase());
      const length = Number(item.config?.context_length);
      if ((!want || names.includes(want)) && Number.isFinite(length) && length > 0) return length;
    }
  }
  return null;
}

/** The loaded context length of a same-machine LM Studio model, or null (quick, never throws). */
export async function localLlmContextLength(
  model: string,
  baseUrl = getLlmConfig().baseUrl
): Promise<number | null> {
  if (!isLoopbackUrl(baseUrl)) return null;
  try {
    const origin = new URL(baseUrl).origin;
    if (isLocalLlm(baseUrl)) {
      // llama.cpp's server reports the context it was started with.
      const response = await fetch(`${origin}/props`, { signal: AbortSignal.timeout(1_500) });
      const props = response.ok
        ? ((await response.json()) as { default_generation_settings?: { n_ctx?: number } })
        : null;
      return props?.default_generation_settings?.n_ctx ?? null;
    }
    const response = await fetch(`${origin}/api/v1/models`, { signal: AbortSignal.timeout(1_500) });
    return response.ok ? lmStudioLoadedContextLength(await response.json(), model) : null;
  } catch {
    return null;
  }
}

/** Ollama `GET /api/ps` → loaded model names. */
export function ollamaLoadedModelNames(payload: unknown): string[] {
  const models = (payload as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  return models
    .map(
      model =>
        (model as { name?: unknown; model?: unknown }).name ?? (model as { model?: unknown }).model
    )
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
}

function isLocalLlm(baseUrl: string): boolean {
  return baseUrl.replace(/\/$/, '') === localLlmEndpoint()?.baseUrl;
}

/**
 * What a same-machine LM Studio or Ollama has loaded now, or null when it can't be told (a server
 * elsewhere, the built-in LLM, another kind of server, no answer). Never throws.
 */
export async function loadedLocalLlmModels(baseUrl: string): Promise<LoadedLlmModel[] | null> {
  if (!isLoopbackUrl(baseUrl) || isLocalLlm(baseUrl)) return null;
  try {
    const origin = new URL(baseUrl).origin;
    const lmStudio = await getJson(`${origin}/api/v1/models`).catch(() => null);
    if (lmStudio && (lmStudio as { models?: unknown }).models) {
      return lmStudioLoadedInstances(lmStudio);
    }
    const ollama = await getJson(`${origin}/api/ps`).catch(() => null);
    if (ollama && (ollama as { models?: unknown }).models) {
      return ollamaLoadedModelNames(ollama).map(id => ({ id }));
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Unload what a same-machine LLM server has loaded — every model, or (with `only`) just those it
 * picks: the end of a run unloads only the models the run loaded (run-hold-server.ts).
 */
export async function freeLocalLlmVram(
  baseUrl = getLlmConfig().baseUrl,
  only?: (model: LoadedLlmModel) => boolean
): Promise<FreeLlmVramResult> {
  if (!isLoopbackUrl(baseUrl)) {
    return { freed: [], skipped: 'LLM server is not on this machine' };
  }
  if (isLocalLlm(baseUrl)) {
    // The built-in LLM: stopping it frees all of its memory; the next call starts it again.
    return (await localLlmHooks()?.stop())
      ? { freed: [LOCAL_LLM_ALIAS] }
      : { freed: [], skipped: 'the built-in LLM was not running' };
  }
  const origin = new URL(baseUrl).origin;
  try {
    const lmStudio = await getJson(`${origin}/api/v1/models`).catch(() => null);
    const lmIds = lmStudioLoadedInstances(lmStudio)
      .filter(model => !only || only(model))
      .map(model => model.id);
    if (lmStudio && (lmStudio as { models?: unknown }).models) {
      const freed: string[] = [];
      for (const id of lmIds) {
        if (
          await postJson(`${origin}/api/v1/models/unload`, { instance_id: id }).catch(() => false)
        ) {
          freed.push(id);
        }
      }
      return freed.length ? { freed } : { freed, skipped: 'no LM Studio model loaded' };
    }
    const ollama = await getJson(`${origin}/api/ps`).catch(() => null);
    if (ollama && (ollama as { models?: unknown }).models) {
      const freed: string[] = [];
      for (const name of ollamaLoadedModelNames(ollama).filter(id => !only || only({ id }))) {
        if (
          await postJson(`${origin}/api/generate`, { model: name, keep_alive: 0 }).catch(
            () => false
          )
        ) {
          freed.push(name);
        }
      }
      return freed.length ? { freed } : { freed, skipped: 'no Ollama model loaded' };
    }
    return { freed: [], skipped: 'LLM server has no unload API (not LM Studio or Ollama)' };
  } catch (error) {
    return { freed: [], skipped: error instanceof Error ? error.message : 'unload failed' };
  }
}
