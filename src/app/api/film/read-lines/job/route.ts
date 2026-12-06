/**
 * Cut's lines read by the server (line-read-job-server.ts), so a page closed halfway loses none.
 * - `POST { label, lines: [{ key, secsKey?, input: <what /api/film/narration takes> }] }` → `{ job }`
 * - `GET ?id=` → `{ job }`: how far it is, and each line's read as kept (`read`)
 */
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  getLineReadJob,
  lineReadJobOwner,
  linesToReadFrom,
  startLineReadJob,
} from '@/lib/film/line-read-job-server';

export const runtime = 'nodejs';

const BODY_MAX = 8 * 1024 * 1024;

function ownerOf(request: Request): { owner: string | null } | Response {
  if (!isAuthEnabled()) return { owner: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { owner: user.id };
}

export async function POST(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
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
    owner: who.owner,
  });
  return apiJson({ job });
}

export async function GET(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const id = new URL(request.url).searchParams.get('id')?.trim();
  if (!id) return apiError('id is required.', 400);
  const owner = lineReadJobOwner(id);
  if (owner === undefined || (owner !== null && owner !== who.owner)) {
    return apiError('No such job.', 404);
  }
  return apiJson({ job: getLineReadJob(id) });
}
