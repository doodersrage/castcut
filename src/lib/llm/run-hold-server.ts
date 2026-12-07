/**
 * Server-only: a run's hold on the LLM (run-hold.ts) taken and given back. While held, the LLM
 * requests ask for the long run ttl; when the last run ends — done, paused, cancelled or failed
 * — the models the runs loaded are unloaded (LM Studio's unload API by instance id, Ollama's
 * keep_alive 0 by name: vram-free-server.ts), once no LLM request is in flight, and requests go
 * back to the normal idle ttl. A server that crashes mid-run never unloads it here: the run ttl
 * (finite) does.
 *
 * Only what the runs loaded (the user's decision, 2026-12-07): a model already loaded when the
 * first run started — by hand, or by another app — is never unloaded, nor one the runs never asked
 * for. What was loaded is read when the first run starts; where that couldn't be read (no answer,
 * another kind of server), nothing on that server is unloaded and its own ttl releases the model.
 */

import { getLlmInflightCount } from './backpressure';
import { getLlmConfig, llmIdleTtlBody } from './client';
import { localLlmEndpoint } from './local';
import {
  endLlmRunHold,
  holdLlmForRun,
  llmHeldForRun,
  peekRunLlmModels,
  takeRunLlmModels,
} from './run-hold';
import {
  freeLocalLlmVram,
  loadedLocalLlmModels,
  type FreeLlmVramResult,
  type LoadedLlmModel,
} from './vram-free-server';

export type RunLlmReleaseDeps = {
  inflight?: () => number;
  free?: (baseUrl: string, only: (model: LoadedLlmModel) => boolean) => Promise<FreeLlmVramResult>;
  /** What a server has loaded now (null: can't tell). */
  loaded?: (baseUrl: string) => Promise<LoadedLlmModel[] | null>;
  /** The LLM servers to read before the first run asks them (default: the configured LLM's). */
  servers?: () => string[];
  wait?: (ms: number) => Promise<void>;
  /** How long to wait for the requests in flight to finish before unloading anyway. */
  maxWaitMs?: number;
  env?: Record<string, string | undefined>;
};

const POLL_MS = 1_000;
const MAX_WAIT_MS = 60_000;

/** What the release did, per LLM server: unloaded, or why not. */
export type RunLlmRelease = Array<{ baseUrl: string; freed: string[]; skipped?: string }>;

/** What each LLM server had loaded when the first run started (read in the background). */
const BEFORE_KEY = Symbol.for('castcut.llmRunHold.before');

function before(): Map<string, Promise<LoadedLlmModel[] | null>> {
  const record = globalThis as typeof globalThis & {
    [BEFORE_KEY]?: Map<string, Promise<LoadedLlmModel[] | null>>;
  };
  record[BEFORE_KEY] ??= new Map();
  return record[BEFORE_KEY];
}

const trimUrl = (url: string) => url.replace(/\/+$/, '');

/** Read what the LLM servers have loaded, before the first run's requests can load anything. */
function noteLoadedBeforeRuns(deps: RunLlmReleaseDeps): void {
  const servers = deps.servers ?? (() => [getLlmConfig().baseUrl]);
  const loaded = deps.loaded ?? loadedLocalLlmModels;
  for (const raw of servers()) {
    const url = trimUrl(raw);
    if (!url || before().has(url)) continue;
    before().set(
      url,
      loaded(url).catch(() => null)
    );
  }
}

/** Whether a loaded model is one of the models asked for (by key or instance id, `key:2` too). */
export function isAskedModel(model: LoadedLlmModel, asked: string[]): boolean {
  const names = [model.key, model.id, model.id.replace(/:\d+$/, '')]
    .filter((name): name is string => !!name)
    .map(name => name.toLowerCase());
  return asked.some(name => names.includes(name.trim().toLowerCase()));
}

/**
 * Unload what the runs loaded: on every same-machine LLM server asked with the run ttl, the models
 * the runs asked for that weren't loaded when the first run started — unless a run started again
 * meanwhile. Waits a second, then (up to a minute) for requests in flight. The built-in LLM is left
 * alone (it stops itself when idle), as is a server whose idle ttl is off (LLM_IDLE_TTL_SECONDS=0:
 * kept loaded by choice). Never throws.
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
  const snapshots = new Map(before());
  before().clear();
  for (const { baseUrl, models } of takeRunLlmModels()) {
    if (baseUrl === builtIn) continue;
    if (llmIdleTtlBody(baseUrl, deps.env, false).ttl === undefined) continue;
    const loadedBefore = await (snapshots.get(trimUrl(baseUrl)) ?? Promise.resolve(null));
    if (!loadedBefore) {
      out.push({
        baseUrl,
        freed: [],
        skipped: 'what was loaded before the run is not known — left to its own ttl',
      });
      continue;
    }
    if (!models.length) {
      out.push({ baseUrl, freed: [], skipped: 'no model named by the run' });
      continue;
    }
    const already = new Set(loadedBefore.map(model => model.id));
    const only = (model: LoadedLlmModel) => isAskedModel(model, models) && !already.has(model.id);
    try {
      const result = await (deps.free ?? freeLocalLlmVram)(baseUrl, only);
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
 * Hold the LLM for a run until the returned `end` is called (once; again is a no-op). The first
 * run reads what is loaded already; the last run to end releases what the runs loaded
 * (releaseLlmAfterRuns, in the background).
 */
export function startRunLlmHold(
  key: string,
  deps: RunLlmReleaseDeps & { onReleased?: (release: RunLlmRelease) => void } = {}
): () => void {
  if (!llmHeldForRun()) noteLoadedBeforeRuns(deps);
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

/** What the out-of-memory unload did: the models it unloaded, and the others still loaded. */
export type RunOomFree = { freed: string[]; alsoLoaded: string[] };

const modelName = (model: LoadedLlmModel) => model.key ?? model.id;

/**
 * ComfyUI ran out of memory on a run's take (run-oom.ts): unload the models the runs loaded — the
 * same rule as the end of a run, never one loaded by hand or by another app — and say which other
 * models are still loaded on those servers, so a retry that fails again can name them. The runs
 * keep their hold (the next check loads the model again). Never throws.
 */
export async function freeRunLoadedLlm(
  deps: Pick<RunLlmReleaseDeps, 'free' | 'loaded' | 'servers'> = {}
): Promise<RunOomFree> {
  const loaded = deps.loaded ?? loadedLocalLlmModels;
  const builtIn = localLlmEndpoint()?.baseUrl;
  const asked = new Map(peekRunLlmModels().map(entry => [trimUrl(entry.baseUrl), entry.models]));
  const urls = new Set([...asked.keys(), ...before().keys()]);
  const out: RunOomFree = { freed: [], alsoLoaded: [] };
  for (const url of urls) {
    try {
      const models = asked.get(url) ?? [];
      if (url === builtIn) {
        // The app's own LLM: stopping it frees all of it, and it is only ever the run's.
        if (models.length)
          out.freed.push(...(await (deps.free ?? freeLocalLlmVram)(url, () => true)).freed);
        continue;
      }
      const loadedBefore = await (before().get(url) ?? Promise.resolve(null));
      if (loadedBefore && models.length) {
        const already = new Set(loadedBefore.map(model => model.id));
        const result = await (deps.free ?? freeLocalLlmVram)(
          url,
          model => isAskedModel(model, models) && !already.has(model.id)
        );
        out.freed.push(...result.freed);
      }
      const now = (await loaded(url).catch(() => null)) ?? [];
      const freed = new Set(out.freed);
      out.alsoLoaded.push(...now.filter(model => !freed.has(model.id)).map(modelName));
    } catch {
      // Nothing unloaded on that server: the retry goes ahead as it is.
    }
  }
  out.alsoLoaded = [...new Set(out.alsoLoaded)];
  return out;
}

/** Test-only: forget what was loaded before the runs. */
export function resetLlmRunSnapshotsForTests(): void {
  before().clear();
}
