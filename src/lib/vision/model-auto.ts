/**
 * Server-side vision model resolution: the request's own pick (Settings → LLM session vision
 * model), then LLM_VISION_MODEL, then a vision model found in the provider's model list.
 * A detected one is cached per provider for a few minutes; none found is never cached (it
 * withheld every adult still for minutes after one slow listing — the adult gate, 2026-12-06).
 */

import { resolveRequestVisionModel, type LlmRequestOptions } from '../llm/request-options';
import { listRemoteLlmModels } from '../llm/models';
import { normalizeSessionLlmProvider } from '../llm/providers';
import { pickVisionCapableModel } from './model-pick';
import { localLlmEndpoint } from '../llm/local';

const CACHE_MS = 5 * 60_000;
const LIST_TIMEOUT_MS = 4_000;
const cache = new Map<string, { at: number; model: string }>();

/** Vision model found in the provider's list (cached), or undefined. */
export async function detectVisionModel(llm?: LlmRequestOptions): Promise<string | undefined> {
  const provider = normalizeSessionLlmProvider(llm?.llmProvider);
  const key = `${provider}:${llm?.llmApiKey ? 'key' : 'env'}`;
  const hit = cache.get(key);
  if (hit?.model && Date.now() - hit.at < CACHE_MS) {
    return hit.model;
  }
  let model: string | undefined;
  try {
    const catalog = await Promise.race([
      listRemoteLlmModels({ provider, apiKey: llm?.llmApiKey }),
      new Promise<null>(resolve => setTimeout(() => resolve(null), LIST_TIMEOUT_MS)),
    ]);
    model = catalog && catalog.ok ? pickVisionCapableModel(catalog.entries) : undefined;
  } catch {
    model = undefined;
  }
  if (model) cache.set(key, { at: Date.now(), model });
  else cache.delete(key);
  return model;
}

/** The vision model a request should use, or undefined when none is set or detectable. */
export async function resolveVisionModel(llm?: LlmRequestOptions): Promise<string | undefined> {
  // The built-in LLM serves one model for text and images; a hosted provider picked in the
  // browser still uses its own list.
  const local =
    normalizeSessionLlmProvider(llm?.llmProvider) === 'server' ? localLlmEndpoint() : null;
  return (
    resolveRequestVisionModel(llm) ??
    local?.model ??
    (process.env.LLM_VISION_MODEL?.trim() || undefined) ??
    (await detectVisionModel(llm))
  );
}

/** The server's vision model, only as its settings name it (or the built-in one): none is looked for. */
export function namedVisionModel(): string | undefined {
  return localLlmEndpoint()?.model ?? (process.env.LLM_VISION_MODEL?.trim() || undefined);
}

/** Forget the detected vision model (a model was just downloaded; also used by tests). */
export function clearVisionModelCache(): void {
  cache.clear();
}

/** Tests only. */
export function clearVisionModelCacheForTests(): void {
  clearVisionModelCache();
}
