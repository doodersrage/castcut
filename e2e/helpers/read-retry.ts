import type { APIRequestContext, APIResponse, Route } from '@playwright/test';

/**
 * Test API reads that survive one dropped keep-alive connection (#75).
 *
 * Playwright (1.61.1) sends every API request in a worker through one keep-alive agent shared by
 * the whole process unless a proxy is set (node_modules/playwright-core/lib/coreBundle.js: the
 * agent is made once at line 8092, `new HttpHappyEyeballsAgent({ keepAlive: true })`, and used at
 * line 25523 when no proxy agent was made at line 25405). So every request context (page.request,
 * request.newContext()) draws from the same pool of connections. The test server (`next start`) closes a connection after about 6 s idle. A
 * request sent on a pooled connection at the moment the server closes it fails with
 * `read ECONNRESET` (the connection log caught it in CI: idle 6.07 s and 6.71 s, closed by the
 * server 3 ms before the request).
 *
 * The rule: a read (GET or HEAD) is sent again once, and only when the error is a connection
 * reset. A timeout, an HTTP error status or any other failure is never retried, and neither is a
 * second reset. A write (POST, PUT, PATCH, DELETE) is never retried: this module only sends reads.
 * Each retry prints one `[e2e-retry]` line; read-retry-reporter.ts counts them at the end of the
 * run ("e2e read retries: N"), so a rising count shows in CI.
 *
 * Writes (option A on #75): a write that follows a pause is preceded by one retried read
 * (`apiPost` and friends), so the write goes out on a connection that was just used. The server
 * only closes connections idle for about 6 s, and Playwright's agent hands out the most recently
 * used pooled connection first, so the write never meets a connection the server is closing. If
 * the read itself meets one, its retry goes out on another pooled connection or a new one, and
 * the write then reuses whichever connection that retry just used.
 * The read's answer (even a 401 before sign-in) is not looked at: only the connection matters.
 * The write itself is still sent exactly once and never retried.
 *
 * Reads a test passes through from a `page.route` handler (`route.fetch()`) go through the same
 * pool and meet the same reset (#75, one-main-action.spec.ts on `GET /api/health`). They go
 * through `routeFetchRead`: the same one retry for GET and HEAD, the same `[e2e-retry]` line and
 * count; any other method is sent once, never retried.
 *
 * `E2E_READ_RETRY=off` turns the retry and the read before a write off (to measure how often
 * resets happen).
 */

export const READ_METHODS = ['GET', 'HEAD'] as const;
export type ReadMethod = (typeof READ_METHODS)[number];

/** The prefix of the line each retry prints (read-retry-reporter.ts counts lines with it). */
export const RETRY_LOG_PREFIX = '[e2e-retry]';

/** A get/head call's options. `maxRetries` is left out: the retry is this module's. */
export type ReadOptions = Omit<NonNullable<Parameters<APIRequestContext['get']>[1]>, 'maxRetries'>;

/**
 * The reset's name when `error` is a dropped connection (`read ECONNRESET`, `socket hang up`),
 * else null. Only the error's first line is read: Playwright appends a call log to the message.
 */
export function connectionResetOf(error: unknown): 'ECONNRESET' | 'socket hang up' | null {
  if ((error as { code?: unknown } | null)?.code === 'ECONNRESET') return 'ECONNRESET';
  const message = error instanceof Error ? error.message : String(error);
  const first = message.split('\n', 1)[0] ?? '';
  if (/\bECONNRESET\b/.test(first)) return 'ECONNRESET';
  if (/\bsocket hang up\b/.test(first)) return 'socket hang up';
  return null;
}

/** False when E2E_READ_RETRY is off (0, false, off, no). */
export function readRetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|false|off|no)$/i.test(env.E2E_READ_RETRY?.trim() ?? '');
}

/** The path and query of a URL (no origin): what the retry line shows. */
function pathOf(url: string): string {
  try {
    const parsed = new URL(url, 'http://e2e.invalid');
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/**
 * Sends a read; on a connection reset, prints the retry line and sends it once more. Throws for
 * any method that is not GET or HEAD, before sending anything.
 */
export async function sendReadWithOneRetry<T>(
  method: ReadMethod,
  url: string,
  send: () => Promise<T>,
  options: { log?: (line: string) => void; enabled?: boolean } = {}
): Promise<T> {
  if (!(READ_METHODS as readonly string[]).includes(method)) {
    throw new Error(
      `${method} ${url}: only GET and HEAD go through the read retry; a write is never retried.`
    );
  }
  try {
    return await send();
  } catch (error) {
    const reset = connectionResetOf(error);
    if (!reset || !(options.enabled ?? readRetryEnabled())) throw error;
    (options.log ?? (line => console.log(line)))(
      `${RETRY_LOG_PREFIX} ${method} ${pathOf(url)} after ${reset}`
    );
    return await send();
  }
}

/**
 * When this process's last request through these helpers finished (ms since the epoch; 0 =
 * none yet). Process-wide, like Playwright's connection pool. Requests sent outside the helpers
 * don't update it, which only makes the read before a write happen more often, never less.
 */
let lastFinishedAt = 0;

/** Sends a request and notes when it finished (answered or failed). */
async function noted<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } finally {
    lastFinishedAt = Date.now();
  }
}

/**
 * How long without a request counts as a pause before a write. Well under the test server's idle
 * close (Node's 5 s keep-alive plus its 1 s buffer, so about 6 s; measured 5,999–6,251 ms).
 */
export const WRITE_PAUSE_MS = 2_000;

/** The read sent before a write after a pause: a static file, so no route or service check runs. */
export const WRITE_WARMUP_PATH = '/manifest.json';

export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type WriteMethod = (typeof WRITE_METHODS)[number];

/**
 * Sends a write once. If more than `pauseMs` passed since the last request finished, it first
 * sends `warmup` (a read, through the one-retry rule), so the write goes out on a connection
 * that was just used. The write is never sent twice: an error from it is thrown as it is.
 */
export async function sendWriteAfterFreshRead<T>(
  method: WriteMethod,
  url: string,
  send: () => Promise<T>,
  warmup: () => Promise<unknown>,
  options: {
    log?: (line: string) => void;
    enabled?: boolean;
    now?: () => number;
    lastFinishedAt?: () => number;
    pauseMs?: number;
  } = {}
): Promise<T> {
  if (!(WRITE_METHODS as readonly string[]).includes(method)) {
    throw new Error(`${method} ${url}: only writes go through sendWriteAfterFreshRead.`);
  }
  const enabled = options.enabled ?? readRetryEnabled();
  const now = (options.now ?? Date.now)();
  const last = (options.lastFinishedAt ?? (() => lastFinishedAt))();
  if (enabled && now - last > (options.pauseMs ?? WRITE_PAUSE_MS)) {
    await sendReadWithOneRetry('GET', WRITE_WARMUP_PATH, warmup, {
      log: options.log,
      enabled,
    });
  }
  return send();
}

/** GET through the request context, sent again once on a connection reset. */
export function apiGet(
  request: APIRequestContext,
  url: string,
  options?: ReadOptions
): Promise<APIResponse> {
  return sendReadWithOneRetry('GET', url, () => noted(() => request.get(url, options)));
}

/** HEAD through the request context, sent again once on a connection reset. */
export function apiHead(
  request: APIRequestContext,
  url: string,
  options?: ReadOptions
): Promise<APIResponse> {
  return sendReadWithOneRetry('HEAD', url, () => noted(() => request.head(url, options)));
}

/** A post/put/patch/delete call's options. `maxRetries` is left out: a write is never retried. */
export type WriteOptions = Omit<
  NonNullable<Parameters<APIRequestContext['post']>[1]>,
  'maxRetries'
>;

function apiWrite(
  method: WriteMethod,
  request: APIRequestContext,
  url: string,
  options?: WriteOptions
): Promise<APIResponse> {
  return sendWriteAfterFreshRead(
    method,
    url,
    () => noted(() => request.fetch(url, { ...options, method })),
    () => noted(() => request.get(WRITE_WARMUP_PATH))
  );
}

/** POST, sent once; after a pause, a retried read goes first, so it uses a just-checked connection. */
export function apiPost(
  request: APIRequestContext,
  url: string,
  options?: WriteOptions
): Promise<APIResponse> {
  return apiWrite('POST', request, url, options);
}

/** PUT, sent once; after a pause, a retried read goes first, so it uses a just-checked connection. */
export function apiPut(
  request: APIRequestContext,
  url: string,
  options?: WriteOptions
): Promise<APIResponse> {
  return apiWrite('PUT', request, url, options);
}

/** DELETE, sent once; after a pause, a retried read goes first, so it uses a just-checked connection. */
export function apiDelete(
  request: APIRequestContext,
  url: string,
  options?: WriteOptions
): Promise<APIResponse> {
  return apiWrite('DELETE', request, url, options);
}

/** A route.fetch call's options. `maxRetries` is left out: the retry is this module's. */
export type RouteFetchOptions = Omit<NonNullable<Parameters<Route['fetch']>[0]>, 'maxRetries'>;

/**
 * `route.fetch()` inside a `page.route` handler, for a read: a GET or HEAD (the request's own
 * method, or `options.method` when given) is sent again once on a connection reset, with the
 * same `[e2e-retry]` line. Any other method (a write) is sent exactly once, never retried.
 */
export function routeFetchRead(
  route: Pick<Route, 'fetch' | 'request'>,
  options?: RouteFetchOptions,
  retry: { log?: (line: string) => void; enabled?: boolean } = {}
): Promise<APIResponse> {
  const request = route.request();
  const method = (options?.method ?? request.method()).toUpperCase();
  const url = options?.url ?? request.url();
  const send = () => route.fetch(options);
  if (!(READ_METHODS as readonly string[]).includes(method)) return send();
  return sendReadWithOneRetry(method as ReadMethod, url, send, retry);
}
