import { apiError } from '@/lib/api/response';
import { stopsWithPage } from '@/lib/server/request-abort-server';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { scriptEpisodeStep } from '@/lib/day/script-episode-server';

export const runtime = 'nodejs';

/**
 * POST — writing an episode (Part 19 G3, episode-writer.ts), one LLM call a step:
 * - `{ step: 'outline', premise, lead, cast[], minutes, scenes?, tone? }` → `{ outline }` (scenes:
 *   a short's count, over the minutes)
 * - `{ step: 'scene', outline, index, lead, cast[], before?, tone? }` → `{ text }` (Fountain)
 */
async function handlePost(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  return scriptEpisodeStep(body);
}

export const POST = stopsWithPage(handlePost);
