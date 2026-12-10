/**
 * Cut's lines read by the server (line-read-job-server.ts), so a page closed halfway loses none.
 * - `POST { label, lines: [{ key, secsKey?, input: <what /api/film/narration takes> }] }` → `{ job }`
 * - `GET ?id=` → `{ job }`: how far it is, and each line's read as kept (`read`)
 */
import { apiError, apiJson } from '@/lib/api/response';
import { jobViewerOf, jobVisibleTo } from '@/lib/auth/job-owner-server';
import {
  getLineReadJob,
  lineReadJobOwner,
  linesToReadFrom,
  startLineReadJob,
} from '@/lib/film/line-read-job-server';

export const runtime = 'nodejs';

const BODY_MAX = 8 * 1024 * 1024;

export async function POST(request: Request) {
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
  const text = await request.text().catch(() => '');
  if (text.length > BODY_MAX) return apiError('Too many lines in one request.', 413);
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text || '{}') as unknown;
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const lines = linesToReadFrom(body.lines);
  if (!lines.length) return apiError('No lines to read.', 400);
  const job = startLineReadJob({
    lines,
    label: typeof body.label === 'string' ? body.label : '',
    owner: viewer.userId,
  });
  return apiJson({ job });
}

export async function GET(request: Request) {
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
  const id = new URL(request.url).searchParams.get('id')?.trim();
  if (!id) return apiError('id is required.', 400);
  // The asker's own job (an admin: any; with sign-in off: any); else not found.
  const owner = lineReadJobOwner(id);
  if (owner === undefined || !jobVisibleTo(owner, viewer)) return apiError('No such job.', 404);
  return apiJson({ job: getLineReadJob(id) });
}
