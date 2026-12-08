import { apiError, apiMethodNotAllowed } from '@/lib/api/response';

export const runtime = 'nodejs';

/**
 * Prompt recipes (lint → fix → compact → queue) are written for the browser: each step fetches a
 * relative /api URL and the queue step uses the page's ComfyUI client, so none of them can run
 * here. Until there is a server-side recipe path, refuse plainly instead of failing part-way
 * (issue #134).
 */
const RECIPES_NOT_ON_SERVER =
  'Prompt recipes are not available on the server yet. Run the steps from the page (Lint, Fix, Compact, Queue) instead.';

export async function POST() {
  return apiError(RECIPES_NOT_ON_SERVER, 501);
}

export async function OPTIONS() {
  return apiMethodNotAllowed(['POST'], '/api/recipes/run');
}
