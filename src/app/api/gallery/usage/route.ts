// The film's places first: without them the lookup would answer "not used" for a kept take.
import { galleryUsageForUser, galleryUseRecordsForUser } from '@/lib/play/gallery-usage-server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { isAuthEnabled } from '@/lib/auth/store';
import { galleryUsageComplete } from '@/lib/gallery/usage-server';
import { resolveStorageUser } from '@/lib/storage/storage-user';

export const runtime = 'nodejs';

/** The sources every answer must have run (gallery/usage-server.ts galleryUsageComplete). */
const EXPECTED_SOURCES = ['films', 'cast-plates', 'play'] as const;

/**
 * Where Gallery files are used (Gallery brief item 3). Read only, for the signed-in account (its
 * id from the session, never the request), scoped as /api/storage keeps the data.
 *
 * GET → { available: true, complete, sources, failed, records } — the place records; the
 *       Gallery matches them against its own list (entries still only in this browser too).
 * GET ?counts=1 → { available: true, complete, counts, serverOnly: true } — used / unused /
 *       per-kind counts over the server's Gallery rows (the Storage page).
 * Either → { available: false, reason } when the saved work can't be read.
 */
export async function GET(request: Request) {
  let userId: string | null = null;
  if (isAuthEnabled()) {
    userId = resolveStorageUser(request);
    if (!userId) return apiError('Sign in required.', 401);
  }
  const countsOnly = new URL(request.url).searchParams.get('counts') === '1';
  if (countsOnly) {
    const result = galleryUsageForUser(userId);
    if (!result.available) return apiJson(result);
    return apiJson({
      available: true,
      complete: galleryUsageComplete(result, EXPECTED_SOURCES),
      sources: result.sources,
      failed: result.failed,
      counts: result.counts,
      // Entries still only in a browser aren't on the server, so they aren't counted.
      serverOnly: true,
    });
  }
  const result = galleryUseRecordsForUser(userId);
  if (!result.available) return apiJson(result);
  return apiJson({
    available: true,
    complete: galleryUsageComplete(result, EXPECTED_SOURCES),
    sources: result.sources,
    failed: result.failed,
    records: result.records,
  });
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/gallery/usage');
}
