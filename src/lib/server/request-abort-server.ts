import { AsyncLocalStorage } from 'node:async_hooks';
import { REQUEST_ABORT_STORE_KEY } from './request-abort';

/**
 * Route handlers that stop when the page goes (issue #142). `stopsWithPage(handler)` runs the
 * handler with its request's abort signal in reach of the work it calls: the LLM client
 * (chatCompletion, chatCompletionStream, visionCompletion) joins that signal to its own, so an
 * abandoned request's LLM call is cancelled and its slot freed at once. Only the one reply's work
 * stops; nothing the route has already saved is undone (each wrapped route is checked for that).
 * Any background work started inside a wrapped route (a job that outlives the reply) must be
 * started with `detachedFromPage`, or the page's abort stops it too.
 *
 * An abort is not an error: nothing is logged (apiError/apiErrorFrom and the generators'
 * fallback warnings stay quiet once the page is gone), and the answer, which nobody reads, is an
 * empty 499 (nginx's "client closed request"), never the 500 or 502 the route made of the abort.
 */

const store = ((globalThis as Record<string, unknown>)[REQUEST_ABORT_STORE_KEY] ??=
  new AsyncLocalStorage<AbortSignal>()) as AsyncLocalStorage<AbortSignal>;

/** nginx's "client closed request": nobody is there to read it. */
const PAGE_GONE_STATUS = 499;

const pageGone = () => new Response(null, { status: PAGE_GONE_STATUS });

export function stopsWithPage<Rest extends unknown[], R extends Response>(
  handler: (request: Request, ...rest: Rest) => Promise<R>
): (request: Request, ...rest: Rest) => Promise<R | Response> {
  return (request, ...rest) => {
    const signal = request.signal;
    return store.run(signal, async () => {
      try {
        const response = await handler(request, ...rest);
        // A route that caught the abort answers its own error (a 500 or 502): nobody reads it,
        // and it was not a failure.
        return signal.aborted ? pageGone() : response;
      } catch (error) {
        if (signal.aborted) return pageGone();
        throw error;
      }
    });
  };
}

/**
 * Runs `fn` outside the page request: work it starts that outlives the reply (a background job)
 * is not cancelled when the page goes.
 */
export function detachedFromPage<T>(fn: () => T): T {
  return store.exit(fn);
}
