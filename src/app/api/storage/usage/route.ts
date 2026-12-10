import { apiError, apiJson } from '@/lib/api/response';
import { storageGroupsFor } from '@/lib/film/storage-usage-server';
import { storageUsageView } from '@/lib/storage/usage';
import {
  currentStorageScanJob,
  readLastStorageScan,
  startStorageScan,
} from '@/lib/storage/usage-job-server';
import { storageViewerOf } from '@/lib/storage/usage-viewer-server';

export const runtime = 'nodejs';

/**
 * Settings → Storage (read only; nothing is deleted here).
 * GET → { job, usage }: the last scan as the asker may see it (storage/usage.ts), and the scan
 *   going on, if any. Never scans.
 * POST { action: 'scan' } → { job }: starts a scan on the server (one at a time), which carries
 *   on when the page closes.
 * Whose files count is decided from the request's session or token, never from the body.
 */
export async function GET(request: Request) {
  const viewer = storageViewerOf(request);
  if (!viewer) return apiError('Sign in required.', 401);
  const scan = await readLastStorageScan();
  return apiJson({
    job: currentStorageScanJob(),
    usage: scan ? storageUsageView(scan, viewer) : null,
  });
}

export async function POST(request: Request) {
  const viewer = storageViewerOf(request);
  if (!viewer) return apiError('Sign in required.', 401);
  let body: { action?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  if (body.action !== 'scan') return apiError('Unknown action.', 400);
  return apiJson({ job: startStorageScan({ attribute: storageGroupsFor }) });
}
