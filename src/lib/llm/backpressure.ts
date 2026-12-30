/**
 * Lightweight in-flight counter guarding concurrent LLM calls. Keeps a single
 * slow/overloaded Ollama instance from queuing up unbounded concurrent
 * requests — once `LLM_MAX_INFLIGHT` slots are taken, new callers get a
 * `LlmBusyError` immediately instead of piling up behind the model.
 */

const DEFAULT_MAX_INFLIGHT = 2;

let inFlight = 0;

/**
 * The calls in flight in the whole process: Next can load this module more than once (route
 * bundles, instrumentation), and each copy counts its own slots above. Read by background work
 * that waits for the LLM (isLlmBusyInProcess); the slots themselves stay per copy.
 */
const processCount = globalThis as { __castcutLlmInFlight?: number };
const countInProcess = (by: number) => {
  processCount.__castcutLlmInFlight = Math.max(0, (processCount.__castcutLlmInFlight ?? 0) + by);
};

export class LlmBusyError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds = 2) {
    super('The LLM is busy handling other requests. Please retry shortly.');
    this.name = 'LlmBusyError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function getLlmMaxInflight(): number {
  const raw = Number(process.env.LLM_MAX_INFLIGHT);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_INFLIGHT;
}

export function getLlmInflightCount(): number {
  return inFlight;
}

export function isLlmBusy(): boolean {
  return inFlight >= getLlmMaxInflight();
}

/** Are at least a full set of slots taken across the process, whichever copy took them? */
export function isLlmBusyInProcess(): boolean {
  return (processCount.__castcutLlmInFlight ?? 0) >= getLlmMaxInflight();
}

/** Is any call going in the process, whichever copy started it? */
export const isLlmInUse = (): boolean => (processCount.__castcutLlmInFlight ?? 0) > 0;

/** Test-only helper to reset module state between test files. */
export function resetLlmInflightForTests(): void {
  countInProcess(-inFlight);
  inFlight = 0;
}

/**
 * Reserves a concurrency slot, throwing `LlmBusyError` when saturated.
 * Returns a release function that must be called exactly once (idempotent).
 */
export function acquireLlmSlot(): () => void {
  if (isLlmBusy()) {
    throw new LlmBusyError();
  }

  inFlight += 1;
  countInProcess(1);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    if (inFlight > 0) countInProcess(-1);
    inFlight = Math.max(0, inFlight - 1);
  };
}

/**
 * How long the writing and planning steps (the writer's steps, shot plans, line delivery and line
 * suggestions) wait for a free slot before falling back as busy. Before 2026-12-06 they failed at
 * once whenever two other LLM requests were running, and fell back to the rules.
 */
export const LLM_STEP_SLOT_WAIT_MS = 90_000;

/** How often a waiting caller looks for a free slot. */
const SLOT_POLL_MS = 250;

/**
 * Reserves a slot, waiting up to `maxWaitMs` for one to free up before throwing
 * `LlmBusyError`. For work that has no useful answer without the model — Story's scene and still
 * writers fell back to their built-in cards whenever a still's checks held both slots
 * (2026-10-05: several rolls in a row on a two-slot server).
 */
export async function acquireLlmSlotWaiting(
  maxWaitMs: number,
  /** Stops the wait (the page that asked went away): rejects with its reason, no slot taken. */
  signal?: AbortSignal
): Promise<() => void> {
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  for (;;) {
    signal?.throwIfAborted();
    if (!isLlmBusy() || Date.now() >= deadline) {
      return acquireLlmSlot();
    }
    await new Promise(resolve => setTimeout(resolve, SLOT_POLL_MS));
  }
}

export async function withLlmSlot<T>(
  fn: () => Promise<T>,
  options?: { waitMs?: number; signal?: AbortSignal }
): Promise<T> {
  options?.signal?.throwIfAborted();
  const release = options?.waitMs
    ? await acquireLlmSlotWaiting(options.waitMs, options.signal)
    : acquireLlmSlot();
  try {
    return await fn();
  } finally {
    release();
  }
}
