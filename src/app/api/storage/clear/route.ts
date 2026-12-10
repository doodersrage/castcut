import { apiError, apiJson } from '@/lib/api/response';
import { cutRenderQueue } from '@/lib/film/cut-render-queue-server';
import {
  normalizeCacheIds,
  storageClearAllowed,
  STORAGE_CACHE_IDS,
} from '@/lib/storage/cache-clear';
import { previewCacheClear } from '@/lib/storage/cache-clear-server';
import {
  currentStorageClearJob,
  defaultCacheClearDeps,
  startStorageClear,
} from '@/lib/storage/cache-clear-job-server';
import { storageViewerOf } from '@/lib/storage/usage-viewer-server';

export const runtime = 'nodejs';
export const maxDuration = 300;

/**
 * Settings → Storage → Clear caches (storage/cache-clear.ts: only caches the app makes again).
 * The caches are the whole install's: the local user with sign-in off, an admin with it on —
 * decided from the session, never from the body.
 *
 * GET → { job, canClear }: the clear going on or the last one.
 * POST { action: 'preview', caches? } → { caches }: what a clear would remove now, and what would
 *   stay. Removes nothing.
 * POST { action: 'clear', caches } → { job }: starts the clear as a server job (one at a time); it
 *   picks again when it runs.
 */
function deps() {
  const queue = cutRenderQueue();
  return defaultCacheClearDeps({
    pastWeek: () => queue.pastWeek(),
    clearPastWeek: () => queue.clearPastWeek(),
  });
}

export async function GET(request: Request) {
  const viewer = storageViewerOf(request);
  if (!viewer) return apiError('Sign in required.', 401);
  const canClear = storageClearAllowed(viewer);
  return apiJson({ job: canClear ? currentStorageClearJob() : null, canClear });
}

export async function POST(request: Request) {
  const viewer = storageViewerOf(request);
  if (!viewer) return apiError('Sign in required.', 401);
  if (!storageClearAllowed(viewer)) {
    return apiError('Only an admin can clear the install’s caches.', 403);
  }
  let body: { action?: unknown; caches?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  if (body.action === 'preview') {
    const ids = body.caches === undefined ? [...STORAGE_CACHE_IDS] : normalizeCacheIds(body.caches);
    return apiJson({ caches: await previewCacheClear(ids, deps()) });
  }
  if (body.action === 'clear') {
    const ids = normalizeCacheIds(body.caches);
    if (ids.length === 0) return apiError('Name the caches to clear.', 400);
    return apiJson({ job: startStorageClear(ids, deps()) });
  }
  return apiError('Unknown action.', 400);
}
