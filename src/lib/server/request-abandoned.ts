/**
 * Requests the page abandoned (closed, reloaded, navigated away) mid-reply — issue #142.
 *
 * A route hands `request.signal` to the work it waits on (a ComfyUI graph, an LLM call), so that
 * work stops when nobody will read the reply. The error that stop throws is not a failure: the
 * route answers with `abandonedReply` — a quiet 499 nobody reads, logged as nothing — instead of
 * `apiError`, which logs every 5xx.
 *
 *   try { … await work({ …, signal: request.signal }) … }
 *   catch (error) { return abandonedReply(request) ?? apiError(…); }
 */

/**
 * Thrown by work stopped through its signal — the request's page went away, or a job was
 * cancelled (`name` is 'AbortError').
 */
export class RequestAbandonedError extends Error {
  constructor(what = 'The request') {
    super(`${what} was cancelled.`);
    this.name = 'AbortError';
  }
}

/** Throws RequestAbandonedError when `signal` has aborted. */
export function throwIfAbandoned(signal: AbortSignal | undefined, what?: string): void {
  if (signal?.aborted) throw new RequestAbandonedError(what);
}

/**
 * Rethrows RequestAbandonedError — for a catch that turns any other failure into "no answer"
 * (and would carry on to the next step for nobody).
 */
export function rethrowIfAbandoned(error: unknown): void {
  if (error instanceof RequestAbandonedError) throw error;
}

/** Whether `error` is work stopped by an abandoned request (or the request itself is gone). */
export function isAbandoned(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || error instanceof RequestAbandonedError;
}

/** Nobody reads this reply. Not logged; 499 is the status proxies use for "client closed". */
export const ABANDONED_STATUS = 499;

/**
 * The reply to a request its page abandoned — or null while the page is still there, so the
 * route answers its error as before. Decided by the request's own signal only: an error that
 * merely looks like an abort (a fetch timeout) is still reported to a page that waits.
 */
export function abandonedReply(request: Request): Response | null {
  if (!request.signal?.aborted) return null;
  return new Response(null, { status: ABANDONED_STATUS });
}
