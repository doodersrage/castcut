/**
 * GET /api/jobs → { jobs: JobSummary[] }: the server's long jobs, summed up for the app frame's
 * one job status (App-wide item 2; play/job-status-server.ts). Sign-in on: your own jobs, or
 * every job for an administrator (with whose it is); sign-in off: every job.
 *
 * A summary is a fixed shape — kind, state, progress, started, a fixed label — and never carries
 * a prompt, script text, file name, URL, picture or raw error. ETag / If-None-Match: 304 when
 * nothing changed, so the frame's poller costs next to nothing.
 */
import { apiError } from '@/lib/api/response';
import {
  etagMatches,
  gatherJobSources,
  jobStatusBody,
  jobStatusViewerOf,
} from '@/lib/play/job-status-server';

export const runtime = 'nodejs';

const HEADERS = {
  'Cache-Control': 'private, no-cache',
  Vary: 'Cookie, Authorization, X-Prompt-Api-Token',
} as const;

export async function GET(request: Request) {
  const viewer = jobStatusViewerOf(request);
  if (viewer instanceof Response) return viewer;
  let built: { body: string; etag: string };
  try {
    built = jobStatusBody(await gatherJobSources(), viewer);
  } catch (error) {
    // The cause is logged, never sent (it could name a file).
    console.error('[jobs] could not gather the jobs:', error);
    return apiError('Could not read the jobs.', 500);
  }
  if (etagMatches(request.headers.get('if-none-match'), built.etag)) {
    return new Response(null, { status: 304, headers: { ...HEADERS, ETag: built.etag } });
  }
  return new Response(built.body, {
    status: 200,
    headers: { ...HEADERS, ETag: built.etag, 'Content-Type': 'application/json' },
  });
}
