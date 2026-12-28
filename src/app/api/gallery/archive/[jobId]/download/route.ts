import crypto from 'node:crypto';
import fs from 'node:fs';
import { NextResponse } from 'next/server';
import { apiError, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  getGalleryArchiveZipPath,
  isValidGalleryArchiveJobId,
  keepGalleryArchiveForLater,
  markGalleryArchiveDownloaded,
  markGalleryArchiveRefused,
  noteGalleryArchiveDownload,
  readGalleryArchiveJob,
} from '@/lib/gallery/archive-job';
import { refuseHeldZipDownload } from '@/lib/gallery/adult-held-server';

export const runtime = 'nodejs';
export const maxDuration = 300;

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

const CHUNK_BYTES = 256 * 1024;
/** How often a download in progress is noted on the job (the page waits 120 s for news). */
const NOTE_EVERY_MS = 5_000;

/**
 * The ZIP, read only as fast as it is taken. The job is marked downloaded once the last byte has
 * been taken; a download cancelled or failed before that is noted as stopped and the job stays as
 * it was, so it can be downloaded again.
 */
function zipStream(input: {
  jobId: string;
  downloadId: string;
  zipPath: string;
  size: number;
}): ReadableStream<Uint8Array> {
  let file: fs.promises.FileHandle | null = null;
  let sent = 0;
  let notedAt = 0;
  let over = false;

  const end = async (state: 'done' | 'stopped') => {
    if (over) return;
    over = true;
    await file?.close().catch(() => undefined);
    noteGalleryArchiveDownload(input.jobId, input.downloadId, { state, sent });
    if (state === 'done') markGalleryArchiveDownloaded(input.jobId);
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          file ??= await fs.promises.open(input.zipPath, 'r');
          if (over) {
            // Cancelled while it opened.
            await file.close();
            return;
          }
          const chunk = new Uint8Array(CHUNK_BYTES);
          const { bytesRead } = await file.read(chunk, 0, CHUNK_BYTES, sent);
          if (over) return;
          if (bytesRead === 0) {
            if (sent !== input.size) throw new Error('The ZIP ended early.');
            await end('done');
            controller.close();
            return;
          }
          sent += bytesRead;
          controller.enqueue(chunk.subarray(0, bytesRead));
          if (Date.now() - notedAt >= NOTE_EVERY_MS) {
            notedAt = Date.now();
            noteGalleryArchiveDownload(input.jobId, input.downloadId, { state: 'sending', sent });
          }
        } catch (error) {
          await end('stopped');
          throw error;
        }
      },
      cancel: () => end('stopped'),
    },
    // Nothing read ahead: the end is reached only when everything before it was taken.
    { highWaterMark: 0 }
  );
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
  if (!job || job.ownerId !== ownerId) {
    return apiError('Archive job not found.', 404);
  }

  const zipPath = getGalleryArchiveZipPath(jobId);
  if (!zipPath) {
    if (job.status === 'error') {
      return apiError(job.error || 'Archive failed.', 409);
    }
    return apiError('Archive not ready yet.', 409);
  }

  // Checked again as it leaves: a held take holds it; a ZIP made by an earlier version (nothing
  // kept to check) doesn't leave.
  const held = await refuseHeldZipDownload(job.ownerId, job.adultRefs);
  // The page's own id for this download, so it can tell it from an earlier one.
  const asked = new URL(request.url).searchParams.get('download') ?? '';
  if (held) {
    const body = (await held
      .clone()
      .json()
      .catch(() => null)) as { error?: string; zipKept?: boolean } | null;
    const message = body?.error || 'This ZIP can’t leave the app.';
    // Held: this ZIP is done with (make it again), unless it couldn't be made again. Unreadable
    // (503): it may read on a later try.
    if (held.status === 409 && !body?.zipKept) {
      markGalleryArchiveRefused(jobId, message);
      return held;
    }
    if (held.status === 409) keepGalleryArchiveForLater(jobId);
    // The page waits for news of this download: told why there is none.
    if (isValidGalleryArchiveJobId(asked)) {
      noteGalleryArchiveDownload(jobId, asked, { state: 'stopped', sent: 0, message });
    }
    return held;
  }

  const stat = fs.statSync(zipPath);
  const downloadId = isValidGalleryArchiveJobId(asked) ? asked : crypto.randomUUID();
  const filename = `${job.downloadName || `gallery-archive-${jobId}`}.zip`;

  return new NextResponse(zipStream({ jobId, downloadId, zipPath, size: stat.size }), {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(stat.size),
      'Content-Disposition': `attachment; filename="${filename.replace(/"/g, '')}"`,
      'Cache-Control': 'no-store',
    },
  });
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/gallery/archive/[jobId]/download');
}
