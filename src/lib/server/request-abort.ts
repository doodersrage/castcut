/**
 * The page request a route is answering, for the work deep inside it (issue #142). When the page
 * closes or navigates away mid-request, a route wrapped with `stopsWithPage`
 * (request-abort-server.ts) aborts its LLM calls instead of holding an LLM slot for a reply
 * nobody reads; two such calls held both slots (LLM_MAX_INFLIGHT, default 2) and the next request
 * got 429 "LLM is busy".
 *
 * No Node imports here: the LLM client and the generators read this, and some of them are
 * bundled for the browser too. The store itself is set up by request-abort-server.ts, on
 * globalThis so every route bundle sees the same one.
 */

export const REQUEST_ABORT_STORE_KEY = '__castcutRequestAbortStore';

type SignalStore = { getStore(): AbortSignal | undefined };

/** The abort signal of the page request this code runs for (only inside `stopsWithPage`). */
export function requestAbortSignal(): AbortSignal | undefined {
  const store = (globalThis as Record<string, unknown>)[REQUEST_ABORT_STORE_KEY] as
    SignalStore | undefined;
  return store?.getStore();
}

/** The page that asked has gone (closed, navigated away, or cancelled its fetch). */
export function requestGone(): boolean {
  return requestAbortSignal()?.aborted === true;
}

/** `signal` joined with the page request's: aborts when either does. */
export function withRequestSignal(signal?: AbortSignal): AbortSignal | undefined {
  const request = requestAbortSignal();
  if (!request || request === signal) return signal ?? request;
  return signal ? AbortSignal.any([signal, request]) : request;
}
