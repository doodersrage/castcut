/**
 * Server-wide settings and runs (the scheduled batch's profile and schedule, a batch run, the
 * per-account maintenance run) change what the server does for everyone, so with sign-in on only
 * an administrator, or the operator's token (PROMPT_API_TOKEN, which the server's own timers
 * send), may use them. A signed-in account that isn't an administrator gets a 403, whatever
 * features it has; no account, a 401. With sign-in off, nothing is asked, as before.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { apiError } from '@/lib/api/response';
import { resolveRequestUser } from './access';
import { isAuthEnabled } from './store';

function sameSecret(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Is `provided` the operator's token (PROMPT_API_TOKEN)? In constant time: every server-side
 * comparison with the token goes through here, never `===`. False when either is empty.
 */
export function isOperatorToken(provided: string | null | undefined): boolean {
  const expected = process.env.PROMPT_API_TOKEN?.trim();
  const given = provided?.trim();
  if (!expected || !given) return false;
  return sameSecret(given, expected);
}

/** The request carries the operator's token (PROMPT_API_TOKEN), not a personal key. */
export function hasOperatorToken(request: Request): boolean {
  const authorization = request.headers.get('authorization');
  const provided =
    (authorization?.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : '') ||
    request.headers.get('x-prompt-api-token')?.trim() ||
    '';
  return isOperatorToken(provided);
}

/** Null when the asker may change server-wide settings; otherwise the response to send back. */
export function refuseUnlessServerAdmin(request: Request): Response | null {
  if (!isAuthEnabled()) return null;
  if (hasOperatorToken(request)) return null;
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Sign in required.', 401);
  if (user.role !== 'admin') {
    return apiError('Only an administrator can change server-wide settings.', 403);
  }
  return null;
}
