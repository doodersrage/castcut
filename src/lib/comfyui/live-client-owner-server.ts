/**
 * Whose a ComfyUI live id (the `clientId` a job is queued with) is. ComfyUI sends a job's progress,
 * latent previews and finished pictures to the socket opened with its clientId, and
 * /api/comfyui/live (live-bridge.ts) opens that socket for whoever names the id. With sign-in on,
 * an id is its first user's: the account that first opens its live stream or queues a job with
 * it. Anyone else naming it is refused: the stream as not found, a queue as forbidden.
 *
 * The ids the server queues its own work under (castcut-run-watch, castcut-fix-area, the utility
 * graphs' castcut-<label>, srv<…>) carry every account's jobs: no signed-in user may open their
 * stream. Sign-in off (one local user) and the operator's token: every id, as before.
 *
 * Kept in memory only (never saved): after a restart an id is its next user's. The page makes a
 * new random id per tab (websocket.ts createComfyUiClientId), so an id in use is not guessable.
 */

import type { ComfyRequester } from './file-access-server';

/** Ids the server's own work uses (one id, many accounts' jobs). */
const SERVER_CLIENT_ID = /^(?:castcut(?:$|[-_])|srv[0-9a-f])/i;

const MAX_CLAIMS = 20_000;
const claims = new Map<string, string>();

export function isServerLiveClientId(clientId: string): boolean {
  return SERVER_CLIENT_ID.test(clientId.trim());
}

/**
 * May `requester` use this live id (open its stream, queue a job with it)? A user's first use
 * claims it. Null requester (sign-in on, no one): no. Never throws.
 */
export function claimLiveClientId(clientId: string, requester: ComfyRequester | null): boolean {
  const id = clientId.trim();
  if (!id) return false;
  if (!requester) return false;
  if (requester.kind !== 'user') return true;
  if (isServerLiveClientId(id)) return false;
  const owner = claims.get(id);
  if (owner !== undefined && owner !== requester.id) return false;
  // Most recently used last, so the oldest is let go first.
  claims.delete(id);
  claims.set(id, requester.id);
  while (claims.size > MAX_CLAIMS) claims.delete(claims.keys().next().value!);
  return true;
}

/** Test hook. */
export function resetLiveClientClaims(): void {
  claims.clear();
}
