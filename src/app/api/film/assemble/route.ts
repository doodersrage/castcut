import fs from 'node:fs/promises';
import { refuseUntracedWaitingShots } from '@/lib/adult/untraced-egress-server';
import { NextResponse } from 'next/server';
import { resolvePromptDataDir } from '@/lib/prompt/data-paths';
import { apiError, apiJson, apiMethodNotAllowed, apiOptions } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { jobViewerOf, jobVisibleTo } from '@/lib/auth/job-owner-server';
import {
  filmAssembleJobAdultRefs,
  filmAssembleJobOwner,
  getFilmAssembleJob,
  readFilmAssembleOutput,
  readFilmAssembleStems,
  startFilmAssembleJob,
} from '@/lib/video/assemble-jobs';
import { isServerFilmEncodeAvailable } from '@/lib/video/server-encode';
import { parseFilmAssembleRequest } from '@/lib/video/assemble-request';
import { tooManyHeardEffectsMessage } from '@/lib/video/cut-sound';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';
import { refuseHeldFilmDownload, refuseHeldFilmFor } from '@/lib/gallery/adult-held-server';

export const runtime = 'nodejs';
export const maxDuration = 300;

function requireUser(request: Request): Response | null {
  if (!isAuthEnabled()) {
    return null;
  }
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return apiError('Authentication required.', 401);
  }
  return null;
}

/** The local user (sign-in off), or an enabled administrator. */
function mayReadFreeSpace(request: Request): boolean {
  if (!isAuthEnabled()) return true;
  const user = resolveRequestUser(request);
  return Boolean(user?.enabled && user.role === 'admin');
}

export async function OPTIONS() {
  return apiOptions('GET, POST, OPTIONS');
}

export async function GET(request: Request) {
  const denied = requireUser(request);
  if (denied) return denied;

  const url = new URL(request.url);
  const jobId = url.searchParams.get('jobId')?.trim();
  if (jobId) {
    // The asker's own film (an admin: any); anyone else's reads as not found.
    const viewer = jobViewerOf(request);
    if (viewer instanceof Response) return viewer;
    const owner = filmAssembleJobOwner(jobId);
    const job =
      owner !== undefined && jobVisibleTo(owner, viewer) ? getFilmAssembleJob(jobId) : null;
    if (!job) {
      return apiError('Film job not found.', 404);
    }
    const download = url.searchParams.get('download');
    // Read before it is asked about: nothing waits between the answer and the sending.
    const film =
      download === '1' && job.status === 'completed' ? await readFilmAssembleOutput(jobId) : null;
    if (download === 'stems' || download === '1') {
      // Checked again as it leaves, for its owner, whoever asks (an admin too): a held shot holds
      // the film; one with nothing recorded to check (made by an earlier version) doesn't leave.
      const held = await refuseHeldFilmDownload(owner, filmAssembleJobAdultRefs(jobId));
      if (held) return held;
    }
    if (download === 'stems') {
      const zip = readFilmAssembleStems(jobId);
      if (!zip) return apiError('No stems for that film.', 404);
      return new NextResponse(new Uint8Array(zip), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': String(zip.byteLength),
          'Content-Disposition': `attachment; filename="stems-${jobId.slice(0, 8)}.zip"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }
    if (download === '1') {
      if (job.status !== 'completed') {
        return apiError('Film is not ready.', 409, { job });
      }
      if (!film) {
        return apiError('Film output missing.', 404);
      }
      return new NextResponse(new Uint8Array(film), {
        status: 200,
        headers: {
          'Content-Type': job.mimeType || 'video/mp4',
          'Content-Length': String(film.byteLength),
          'Content-Disposition': `attachment; filename="film-${jobId.slice(0, 8)}.${job.extension || 'mp4'}"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }
    return apiJson({ ok: true, job });
  }

  const available = await isServerFilmEncodeAvailable();
  // Room for the film where it's written (M4 F6 preflight); null when it can't be read. The
  // server's free disk space is the administrator's to see (the local user with sign-in off):
  // anyone else gets null, which the preflight reads as "couldn't check".
  const freeBytes = mayReadFreeSpace(request)
    ? await fs
        .statfs(resolvePromptDataDir())
        .then(stats => Number(stats.bavail) * Number(stats.bsize))
        .catch(() => null)
    : null;
  return apiJson({ ok: true, available, encoder: available ? 'ffmpeg' : null, freeBytes });
}

export async function POST(request: Request) {
  const denied = requireUser(request);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }

  const input = parseFilmAssembleRequest(body, {
    requestOrigin: new URL(request.url).origin,
    userId: isAuthEnabled() ? (resolveRequestUser(request)?.id ?? null) : null,
  });
  if (!input) {
    return apiError('Include at least one shot with url and kind.', 400);
  }
  const tooManySounds = tooManyHeardEffectsMessage(input.sound);
  if (tooManySounds) return apiError(tooManySounds, 400);
  // A shot, logo or music this account may not have is not there (file-read-server.ts): refused
  // before the encode starts. The encode reads each again as this account.
  const unreadable = await refuseUnreadableComfyUrls(comfyReaderOf(request), [
    ...input.shots.flatMap(shot => [shot.url, shot.pipUrl, shot.narrationUrl]),
    input.audioBedUrl,
    input.logo?.url,
  ]);
  if (unreadable) return unreadable;
  // One no one could be traced to waits for its picture check first (untraced-egress-server.ts):
  // asked before the held list, so the refusal says why.
  const waiting = await refuseUntracedWaitingShots(
    [...input.shots, { pipUrl: input.logo?.url }],
    { userId: input.userId, requestOrigin: new URL(request.url).origin },
    'film',
    { forOwner: true, everyShot: true }
  );
  if (waiting) return waiting;
  // A shot the adult check hasn't passed never goes into a film (adult-held-server.ts).
  const held = await refuseHeldFilmFor(input.userId, input, 'film', true);
  if (held) return held;

  try {
    const job = await startFilmAssembleJob(input);
    return apiJson({ ok: true, job }, { status: 202 });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Could not start film encode.', 503);
  }
}

export function PUT() {
  return apiMethodNotAllowed(['GET', 'POST'], '/api/film/assemble');
}
