/**
 * The LLM a run's checks ask (settings-parity audit B7). A run keeps no key (run-bundle-client.ts
 * sharedWithoutSecrets), so a hosted provider picked in Settings → LLM (OpenRouter, Groq) could
 * not be asked: every check was filed unchecked. Its checks ask the server's own LLM instead
 * (serverOwnLlmOptions: no provider, address, key or model name from the page), and What it did
 * says so once. With the server picked, nothing changes. Read when the options are read: nothing
 * stored is rewritten, so a run resumed from an older bundle reads the same.
 *
 * Not used by the adult check: a take held for it reads on the server's LLM already
 * (`serverLlmOnly`, held-picture-llm-server.ts), unchanged.
 */
import { LLM_PUBLIC_PROVIDERS, normalizeSessionLlmProvider } from '@/lib/llm/providers';
import {
  parseLlmRequestOptions,
  resolveRequestLlmEnabled,
  serverOwnLlmOptions,
  sharedLlmRequestBody,
  type LlmRequestOptions,
} from '@/lib/llm/request-options';
import type { SharedToolSettings } from '@/lib/settings/cache';
import { resolveVisionModel } from '@/lib/vision/model-auto';

type RunLlmShared = Parameters<typeof sharedLlmRequestBody>[0];

/** The hosted provider the run's settings picked, or null when it is the server's own LLM. */
export function runHostedLlmProvider(
  shared: Pick<SharedToolSettings, 'sessionLlmProvider'> | null | undefined
): 'openrouter' | 'groq' | null {
  const provider = normalizeSessionLlmProvider(shared?.sessionLlmProvider);
  return provider === 'server' ? null : provider;
}

/** The options a run's check asks with: the page's as before, or the server's own LLM for a hosted provider. */
export function runCheckLlmOptions(shared: RunLlmShared | null | undefined): LlmRequestOptions {
  const options = parseLlmRequestOptions(shared ? sharedLlmRequestBody(shared) : {});
  return runHostedLlmProvider(shared) ? serverOwnLlmOptions(options) : options;
}

/** How What it did begins the line (found again by it). */
export const RUN_CHECK_LLM_NOTE_PREFIX = "Checks used the server's LLM";

/** What it did's one line for a run whose checks moved to the server's LLM; '' otherwise. */
export function runCheckLlmNote(
  shared: Pick<SharedToolSettings, 'sessionLlmProvider'> | null | undefined
): string {
  const provider = runHostedLlmProvider(shared);
  return provider
    ? `${RUN_CHECK_LLM_NOTE_PREFIX}, not ${LLM_PUBLIC_PROVIDERS[provider].label}.`
    : '';
}

/**
 * Why Start refuses a run, or null (B7). Only for a hosted provider, with checks on for the run
 * (the LLM not switched off for this browser), and only on what the server knows: its own LLM is
 * on and has a vision model (set, built in, or found in its list) — nothing the page sent counts.
 * A server LLM that goes down mid-run is as before: the take is filed unchecked, with why.
 */
export async function runCheckLlmRefusal(
  shared: RunLlmShared | null | undefined,
  read: { visionModel?: typeof resolveVisionModel } = {}
): Promise<string | null> {
  if (!runHostedLlmProvider(shared)) return null;
  const llm = runCheckLlmOptions(shared);
  if (llm.llmEnabled === false) return null;
  if (resolveRequestLlmEnabled(llm) && (await (read.visionModel ?? resolveVisionModel)(llm))) {
    return null;
  }
  return "This run's checks use the server's LLM, and it has no vision model ready. Set one up in Settings → LLM, or switch the LLM off there to run without checks.";
}
