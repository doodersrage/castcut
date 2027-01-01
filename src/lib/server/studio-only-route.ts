/**
 * Server-only: routes only Prompt Studio's pages use (ControlNet, Logo, Image → Prompt, Background,
 * Pet, Fantasy). The files stay here, because Prompt Studio wraps them (scripts/core-sync-routes.mjs);
 * Castcut answers that the address isn't there, before the request is read.
 */
import { apiError } from '../api/response';
import { APP_HAS_PLAY } from '../app/profile';

export function studioOnlyRoute(
  handler: (request: Request) => Promise<Response>
): (request: Request) => Promise<Response> {
  if (!APP_HAS_PLAY) return handler;
  return async () => apiError('This tool is in Prompt Studio, not in Castcut.', 404);
}
