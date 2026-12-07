/**
 * Tests that run a real model fetched from Hugging Face (isolate-subject-server.test.ts): when the
 * download can't be had for a network reason — the Hub's 429, a 5xx, a reset, no DNS, a timeout —
 * the test is skipped with the reason shown, not failed (2026-12-07, the user: CI went red on a
 * 429). Any other error (a 404 for a wrong pin, a bad file, a code bug) is still a failure.
 *
 * Pure — no imports beyond node:test's types.
 */

import type { TestContext } from 'node:test';

/** Socket and DNS codes that mean the network, not the model or the code. */
const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);

/** HTTP statuses that say "not now": rate limited, request timeout, the server's trouble. */
function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * transformers.js: `Error (429) occurred while trying to load file: "…".`, or a mapped text for
 * 408 / 500 / 502 / 503 / 504 (its hub/constants.js). Our own fetches: `… (HTTP 503)`.
 */
const STATUS_PATTERNS: Array<[RegExp, (match: RegExpExecArray) => number]> = [
  [/\bError \((\d{3})\) occurred while trying to load file\b/, m => Number(m[1])],
  [/\bHTTP (\d{3})\b/, m => Number(m[1])],
  [/^Request timeout error occurred while trying to load file/, () => 408],
  [/^Internal server error error occurred while trying to load file/, () => 500],
  [/^Bad gateway error occurred while trying to load file/, () => 502],
  [/^Service unavailable error occurred while trying to load file/, () => 503],
  [/^Gateway timeout error occurred while trying to load file/, () => 504],
];

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

/**
 * Why a model download failed for a network reason, or null when the error is anything else.
 * Walks `cause` (undici's `fetch failed` keeps the socket error there) and AggregateErrors.
 */
export function modelDownloadUnavailableReason(error: unknown, depth = 0): string | null {
  if (depth > 6 || error === null || typeof error !== 'object') return null;
  const err = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
  const message = typeof err.message === 'string' ? err.message : '';
  const name = typeof err.name === 'string' ? err.name : '';
  const code = typeof err.code === 'string' ? err.code : '';

  for (const [pattern, statusOf] of STATUS_PATTERNS) {
    const match = pattern.exec(message);
    if (match) {
      return retryableStatus(statusOf(match)) ? oneLine(message) : null;
    }
  }
  if (NETWORK_CODES.has(code)) return oneLine(`${code}${message ? `: ${message}` : ''}`);
  if (name === 'TimeoutError' || name === 'AbortError') {
    return oneLine(`${name}${message ? `: ${message}` : ''}`);
  }
  const inner =
    modelDownloadUnavailableReason(err.cause, depth + 1) ??
    (error instanceof AggregateError
      ? (error.errors.map(e => modelDownloadUnavailableReason(e, depth + 1)).find(Boolean) ?? null)
      : null);
  if (inner) return message ? oneLine(`${message} (${inner})`) : inner;
  // undici's own text when the cause carries no code we know.
  if (name === 'TypeError' && message === 'fetch failed') return 'fetch failed';
  return null;
}

/**
 * In a test: when `error` is a network failure of the model download, skip the test with the
 * reason (`model download unavailable: …`) and return true — the caller then returns. Otherwise
 * false, and the caller asserts as usual (the error still fails the test).
 */
export function skipIfModelDownloadUnavailable(
  t: Pick<TestContext, 'skip'>,
  error: unknown
): boolean {
  const reason = modelDownloadUnavailableReason(error);
  if (!reason) return false;
  t.skip(`model download unavailable: ${reason}`);
  return true;
}
