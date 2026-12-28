import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { isValidGalleryArchiveJobId, readGalleryArchiveJob } from '@/lib/gallery/archive-job';

export const runtime = 'nodejs';
export const maxDuration = 60;

type RouteContext = { params: Promise<{ jobId: string }> };

function resolveArchiveOwnerId(request: Request): string | null {
  if (!isAuthEnabled()) {
    return '_global';
  }
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return null;
  }
  return user.id;
}

export async function GET(request: Request, context: RouteContext) {
  const ownerId = resolveArchiveOwnerId(request);
  if (!ownerId) {
    return apiError('Sign in required.', 401);
  }

  const { jobId: rawId } = await context.params;
  const jobId = rawId?.trim() ?? '';
  if (!isValidGalleryArchiveJobId(jobId)) {
    return apiError('Invalid job id.', 400);
  }

  const job = readGalleryArchiveJob(jobId);
  if (!job) {
    return apiError('Archive job not found.', 404);
  }
  if (job.ownerId !== ownerId) {
    return apiError('Archive job not found.', 404);
  }

  // The page following one download asks for that alone (the lists below can be long).
  const downloadId = new URL(request.url).searchParams.get('download');
  if (downloadId !== null) {
    const download = isValidGalleryArchiveJobId(downloadId)
      ? job.downloads?.[downloadId]
      : undefined;
    return apiJson({
      jobId: job.id,
      status: job.status,
      message: job.message,
      error: job.error ?? null,
      download: download
        ? {
            state: download.state,
            sent: download.sent,
            ...(download.message ? { message: download.message } : {}),
          }
        : null,
    });
  }

  const purgeIds = job.purgeEntryIds ?? [];
  const purgeSet = new Set(purgeIds);

  return apiJson({
    jobId: job.id,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    processed: job.processed,
    total: job.total,
    imageCount: job.imageCount,
    message: job.message,
    error: job.error ?? null,
    downloadName: job.downloadName,
    // Once the ZIP is made: the takes that are all in it (the page removes no others), with the
    // pictures each had when it was made, and the ones that aren't, with how many and why.
    ...(job.status === 'ready' || job.status === 'downloaded'
      ? {
          ...(job.purgeChecked
            ? {
                purgeIds,
                purgePictures: Object.fromEntries(
                  (job.adultRefs?.entries ?? [])
                    .filter(entry => purgeSet.has(entry.entryId))
                    .map(entry => [entry.entryId, entry.urls])
                ),
              }
            : {}),
          ...(job.leftOut
            ? { leftOutIds: job.leftOut.ids, leftOutMessage: job.leftOut.message }
            : {}),
        }
      : {}),
  });
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/gallery/archive/[jobId]');
}
