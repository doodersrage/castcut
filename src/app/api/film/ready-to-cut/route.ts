/**
 * Episodes ready to cut (cut-ready-server.ts): a run done with "cut when done", its lines read
 * ahead by the server; the app frame offers "Cut it now".
 * - `GET` → `{ marks }`: this owner's episodes ready to cut, newest first
 * - `GET ?runId=` → `{ mark }`: one run's (its What it did), or null
 * - `POST { castId, scriptId? }` → `{ cleared }`: Cut kept the film, the mark goes
 */
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { clearCutReady, getCutReadyMark, listCutReadyMarks } from '@/lib/film/cut-ready-server';

export const runtime = 'nodejs';

function ownerOf(request: Request): { owner: string | null } | Response {
  if (!isAuthEnabled()) return { owner: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { owner: user.id };
}

const id = (value: unknown): string =>
  typeof value === 'string' && value.trim().length <= 200 ? value.trim() : '';

export async function GET(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const runId = id(new URL(request.url).searchParams.get('runId'));
  if (runId) return apiJson({ mark: getCutReadyMark(who.owner, runId) });
  return apiJson({ marks: listCutReadyMarks(who.owner) });
}

export async function POST(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const castId = id(body.castId);
  if (!castId) return apiError('castId is required.', 400);
  const scriptId = id(body.scriptId);
  return apiJson({
    cleared: clearCutReady(who.owner, { castId, ...(scriptId ? { scriptId } : {}) }),
  });
}
