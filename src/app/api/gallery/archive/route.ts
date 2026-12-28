import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  cleanupStaleGalleryArchiveJobs,
  createGalleryArchiveJob,
  findResumableGalleryArchiveJob,
  runGalleryArchiveJob,
  type GalleryArchiveEntryDescriptor,
} from '@/lib/gallery/archive-job';
import { archivePictureUrls } from '@/lib/gallery/archive-job-client';
import { adultHeldIndexFor, zipLeftOutNames, zipTakeTitle } from '@/lib/gallery/adult-held-server';
import {
  adultHeldLeftOutMessage,
  adultLegacyFilmCount,
  adultLegacyFilmNote,
  adultParentLookup,
  adultEntryMayLeave,
  adultRegisterUnreadableMessage,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { heldForPictureCheckOnly } from '@/lib/adult/untraced-waiting';

export const runtime = 'nodejs';
export const maxDuration = 300;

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

/** What a take is asked about by, and named as in a message. */
const zipTakeOf = (entry: GalleryArchiveEntryDescriptor) => ({
  entryId: entry.id,
  promptId: entry.promptId,
  urls: archivePictureUrls(entry.images),
  title: zipTakeTitle(entry.prompt),
});

/** Takes with no job id: they can't go in the ZIP, so they stay. */
function noJobIdMessage(count: number): string {
  if (count <= 0) return '';
  return count === 1
    ? '1 take kept in the Gallery: the app has no record of the job that made it, so it can’t go in the ZIP.'
    : `${count} takes kept in the Gallery: the app has no record of the jobs that made them, so they can’t go in the ZIP.`;
}

export async function POST(request: Request) {
  const ownerId = resolveArchiveOwnerId(request);
  if (!ownerId) {
    return apiError('Sign in required.', 401);
  }

  let body: { entries?: GalleryArchiveEntryDescriptor[]; downloadName?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }

  const entries = Array.isArray(body.entries) ? body.entries : [];
  if (entries.length === 0) {
    return apiError('entries array is required.', 400);
  }
  if (entries.length > 20_000) {
    return apiError('Too many entries (max 20000).', 400);
  }

  const normalized: GalleryArchiveEntryDescriptor[] = [];
  const noJobId: string[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const promptId = typeof raw.promptId === 'string' ? raw.promptId.trim() : '';
    if (!id || !promptId) {
      if (id) noJobId.push(id);
      continue;
    }
    normalized.push({
      ...raw,
      id,
      promptId,
      comfyUrl: typeof raw.comfyUrl === 'string' ? raw.comfyUrl : '',
      status: raw.status ?? 'completed',
      images: Array.isArray(raw.images) ? raw.images : [],
    });
  }

  // A take the adult check hasn't passed (its own mark, a source's, or the server's list) is
  // left out of the ZIP — and so never purged for having been archived (adult-check.ts).
  const heldIndex = adultHeldIndexFor(ownerId);
  // The list can't be read: no ZIP (and so nothing purged) until it can — said, not emptied.
  if (heldIndex.unreadable) {
    return apiError(adultRegisterUnreadableMessage('ZIP'), 503, { adultRegisterUnreadable: true });
  }
  const parentOf = adultParentLookup(normalized);
  // One held only for the picture check goes on to the job, which asks for that check again, leaves
  // it out and says so (archive-job.ts).
  const mayGo = (ref: AdultMediaRef) =>
    !heldIndex.held(ref) || heldForPictureCheckOnly(heldIndex, ref);
  const leaving = normalized.filter(
    entry =>
      adultEntryMayLeave(entry, parentOf) &&
      mayGo({ entryId: entry.id, promptId: entry.promptId }) &&
      archivePictureUrls(entry.images).every(url => mayGo({ url }))
  );
  const leftOut = normalized.length - leaving.length;
  // Films the server can't check from their clips: said apart, with how many.
  const staying = new Set(leaving);
  const leftOutRefs = normalized
    .filter(entry => !staying.has(entry))
    .map(entry => ({ entryId: entry.id, promptId: entry.promptId }));
  const legacyFilms = adultLegacyFilmCount(heldIndex, leftOutRefs);
  const leftOutMessage = [
    leftOut > 0 ? adultHeldLeftOutMessage(leftOut) : '',
    await zipLeftOutNames(
      ownerId,
      normalized.filter(entry => !staying.has(entry)).map(zipTakeOf),
      'adult'
    ),
    adultLegacyFilmNote(heldIndex, leftOutRefs),
    noJobIdMessage(noJobId.length),
  ]
    .filter(Boolean)
    .join(' ');
  normalized.splice(0, normalized.length, ...leaving);

  if (normalized.length === 0) {
    return leftOut > 0
      ? apiError(leftOutMessage, 409, {
          adultHeldLeftOut: leftOut,
          ...(legacyFilms ? { adultLegacyFilms: legacyFilms } : {}),
        })
      : apiError(leftOutMessage || 'No valid entries to archive.', 400);
  }

  cleanupStaleGalleryArchiveJobs();
  const job = createGalleryArchiveJob({
    ownerId,
    total: normalized.length,
    downloadName: body.downloadName,
    purgeEntryIds: normalized.map(entry => entry.id),
    leftOut: {
      ids: [...leftOutRefs.map(ref => ref.entryId), ...noJobId],
      message: leftOutMessage,
    },
    // Kept so its download is checked again (a take withheld since holds the ZIP).
    adultRefs: {
      entries: normalized.map(zipTakeOf),
    },
  });

  // Fire-and-forget — client polls GET /api/gallery/archive/[id].
  void runGalleryArchiveJob(job.id, normalized);

  return apiJson({
    jobId: job.id,
    status: job.status,
    total: job.total,
    ...(leftOut > 0 ? { adultHeldLeftOut: leftOut } : {}),
    ...(leftOutMessage ? { message: leftOutMessage } : {}),
    ...(legacyFilms ? { adultLegacyFilms: legacyFilms } : {}),
  });
}

export async function GET(request: Request) {
  const ownerId = resolveArchiveOwnerId(request);
  if (!ownerId) {
    return apiError('Sign in required.', 401);
  }
  const job = findResumableGalleryArchiveJob(ownerId);
  if (!job) {
    return apiJson({ pending: null });
  }
  return apiJson({
    pending: {
      jobId: job.id,
      status: job.status,
      phase: job.phase,
      imageCount: job.imageCount,
      downloadName: job.downloadName,
      purgeIds: job.purgeEntryIds ?? [],
      message: job.message,
      updatedAt: job.updatedAt,
    },
  });
}
