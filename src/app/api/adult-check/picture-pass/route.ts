/**
 * The background picture check (P3, adult/background-picture-check-server.ts) over what waits for
 * its first server verdict — read only while no server run renders and the LLM is free; the
 * classifier only, no vision model. The server starts it itself after start, in its own process
 * (instrumentation-node.ts). POST: start it if none is going.
 * GET: how far it has got (`{ state, checked, total, unread? }`). Idempotent.
 */
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  backgroundPictureCheckStatus,
  startBackgroundPictureCheckPass,
} from '@/lib/adult/background-picture-check-server';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

export async function POST() {
  if (!isServerStorageEnabled()) {
    return apiError('Server storage disabled. Set PROMPT_DATA_DIR.', 503);
  }
  return apiJson({ started: await startBackgroundPictureCheckPass() });
}

export function GET(request: Request) {
  if (isAuthEnabled() && !resolveRequestUser(request)?.enabled) {
    return apiError('Sign in required.', 401);
  }
  return apiJson(backgroundPictureCheckStatus());
}
