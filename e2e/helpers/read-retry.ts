import type { APIRequestContext, APIResponse } from '@playwright/test';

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
 * `E2E_READ_RETRY=off` turns the retry off (to measure how often resets happen).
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

/** GET through the request context, sent again once on a connection reset. */
export function apiGet(
  request: APIRequestContext,
  url: string,
  options?: ReadOptions
): Promise<APIResponse> {
  return sendReadWithOneRetry('GET', url, () => request.get(url, options));
}

/** HEAD through the request context, sent again once on a connection reset. */
export function apiHead(
  request: APIRequestContext,
  url: string,
  options?: ReadOptions
): Promise<APIResponse> {
  return sendReadWithOneRetry('HEAD', url, () => request.head(url, options));
}
