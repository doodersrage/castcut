/**
 * Keep the LLM loaded while a run is going (the user's decision, 2026-12-06). Between a run's
 * checks a same-machine LLM unloaded after LLM_IDLE_TTL_SECONDS (10 s) idle and loaded again for
 * the next check; while any run is going, every LLM request this server makes asks for
 * {@link LLM_RUN_TTL_SECONDS} instead (llmIdleTtlBody), so the model stays loaded from one check to
 * the next. When the last run ends (done, paused, cancelled or failed), run-hold-server.ts unloads
 * the models the run loaded — never one already loaded when it started (by hand, or by another
 * app) — and requests go back to the normal ttl.
 *
 * Measured (9 jobs × 3 tries, with and without, LLM ~7 GB, ComfyUI peaking at ~24 GB either way,
 * no out-of-memory): about 10 s more per H3 reference clip, a few seconds per LTX clip, stills
 * unaffected — ComfyUI has less room beside a loaded model.
 *
 * Process-wide: the holds are kept on globalThis, so every route bundle sees the same ones. A
 * crash or restart forgets them, and the model then unloads after the run ttl idle — the ttl is
 * always finite, never "keep loaded".
 */

/** The ttl (seconds) a run's LLM requests ask for: longer than any gap between a run's checks. */
export const LLM_RUN_TTL_SECONDS = 3600;

type RunHoldState = {
  /** The runs going (their keys). */
  holds: Set<string>;
  /**
   * The LLM servers asked with the run ttl while held, and the models asked for on each: what the
   * release may unload (only those, and only if the run loaded them: run-hold-server.ts).
   */
  urls: Map<string, Set<string>>;
};

const STATE_KEY = Symbol.for('castcut.llmRunHold');

function state(): RunHoldState {
  const record = globalThis as typeof globalThis & { [STATE_KEY]?: RunHoldState };
  record[STATE_KEY] ??= { holds: new Set(), urls: new Map() };
  return record[STATE_KEY];
}

/** A run is going: hold the LLM for it until its hold is ended. */
export function holdLlmForRun(key: string): void {
  state().holds.add(key);
}

/** The run ended. True when no run holds the LLM any more (the caller releases it then). */
export function endLlmRunHold(key: string): boolean {
  state().holds.delete(key);
  return state().holds.size === 0;
}

/** Whether any run is going (its LLM requests then ask for the run ttl). */
export function llmHeldForRun(): boolean {
  return state().holds.size > 0;
}

/** An LLM server asked with the run ttl, and the model asked for (released when the last run ends). */
export function noteRunLlmUrl(baseUrl: string, model?: string): void {
  const url = baseUrl.replace(/\/+$/, '');
  const models = state().urls.get(url) ?? new Set<string>();
  const name = model?.trim();
  if (name) models.add(name);
  state().urls.set(url, models);
}

/** The LLM servers asked with the run ttl since the last release; forgotten once taken. */
export function takeRunLlmUrls(): string[] {
  return takeRunLlmModels().map(entry => entry.baseUrl);
}

/** The LLM servers asked with the run ttl so far, with their models — kept (a run still going). */
export function peekRunLlmModels(): Array<{ baseUrl: string; models: string[] }> {
  return [...state().urls].map(([baseUrl, models]) => ({ baseUrl, models: [...models] }));
}

/** The LLM servers asked with the run ttl since the last release, with the models asked for on each. */
export function takeRunLlmModels(): Array<{ baseUrl: string; models: string[] }> {
  const out = [...state().urls].map(([baseUrl, models]) => ({ baseUrl, models: [...models] }));
  state().urls.clear();
  return out;
}

/** Test-only: no holds, no servers. */
export function resetLlmRunHoldsForTests(): void {
  state().holds.clear();
  state().urls.clear();
}
