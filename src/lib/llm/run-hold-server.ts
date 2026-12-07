/**
 * Server-only: a run's hold on the LLM (run-hold.ts) taken and given back. While held, the LLM
 * requests ask for the long run ttl; when the last run ends — done, paused, cancelled or failed
 * — the model is unloaded at once (LM Studio's unload API, Ollama's keep_alive 0:
 * vram-free-server.ts), once no LLM request is in flight, and requests go back to the normal
 * idle ttl. A server that crashes mid-run never unloads it here: the run ttl (finite) does.
 */

import { getLlmInflightCount } from './backpressure';
import { llmIdleTtlBody } from './client';
import { localLlmEndpoint } from './local';
import { endLlmRunHold, holdLlmForRun, llmHeldForRun, takeRunLlmUrls } from './run-hold';
import { freeLocalLlmVram, type FreeLlmVramResult } from './vram-free-server';

export type RunLlmReleaseDeps = {
  inflight?: () => number;
  free?: (baseUrl: string) => Promise<FreeLlmVramResult>;
  wait?: (ms: number) => Promise<void>;
  /** How long to wait for the requests in flight to finish before unloading anyway. */
  maxWaitMs?: number;
  env?: Record<string, string | undefined>;
};

const POLL_MS = 1_000;
const MAX_WAIT_MS = 60_000;

/** What the release did, per LLM server: unloaded, or why not. */
export type RunLlmRelease = Array<{ baseUrl: string; freed: string[]; skipped?: string }>;

/**
 * Unload what the runs kept loaded: every same-machine LLM server asked with the run ttl, unless
 * a run started again meanwhile. Waits a second, then (up to a minute) for requests in flight. The
 * built-in LLM is left alone (it stops itself when idle), as is a server whose idle ttl is off
 * (LLM_IDLE_TTL_SECONDS=0: kept loaded by choice). Never throws.
 */
export async function releaseLlmAfterRuns(deps: RunLlmReleaseDeps = {}): Promise<RunLlmRelease> {
  const inflight = deps.inflight ?? getLlmInflightCount;
  const wait = deps.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const maxWait = deps.maxWaitMs ?? MAX_WAIT_MS;
  // A moment first (a run paused and resumed at once keeps it), then the requests in flight.
  await wait(POLL_MS);
  for (let waited = 0; inflight() > 0 && waited < maxWait; waited += POLL_MS) await wait(POLL_MS);
  // A run started meanwhile: it keeps the model (its URLs are noted again on its next request).
  if (llmHeldForRun()) return [];
  const builtIn = localLlmEndpoint()?.baseUrl;
  const out: RunLlmRelease = [];
  for (const baseUrl of takeRunLlmUrls()) {
    if (baseUrl === builtIn) continue;
    if (llmIdleTtlBody(baseUrl, deps.env, false).ttl === undefined) continue;
    try {
      const result = await (deps.free ?? freeLocalLlmVram)(baseUrl);
      out.push({ baseUrl, ...result });
    } catch (error) {
      out.push({
        baseUrl,
        freed: [],
        skipped: error instanceof Error ? error.message : 'unload failed',
      });
    }
  }
  return out;
}

/**
 * Hold the LLM for a run until the returned `end` is called (once; again is a no-op). The last
 * run to end releases it (releaseLlmAfterRuns, in the background).
 */
export function startRunLlmHold(
  key: string,
  deps: RunLlmReleaseDeps & { onReleased?: (release: RunLlmRelease) => void } = {}
): () => void {
  holdLlmForRun(key);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (!endLlmRunHold(key)) return;
    void releaseLlmAfterRuns(deps).then(
      release => {
        deps.onReleased?.(release);
        const freed = release.flatMap(entry => entry.freed);
        if (freed.length) console.info(`[llm] runs ended — unloaded ${freed.join(', ')}`);
      },
      () => undefined
    );
  };
}
