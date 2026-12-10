/**
 * Episodes ready to cut (cut-ready-server.ts): a run done with "cut when done", its lines read
 * ahead by the server; the app frame offers "Cut it now".
 * - `GET` → `{ marks }`: the asker's episodes ready to cut, newest first
 * - `GET ?runId=` → `{ mark }`: one run's (its What it did), or null
 * - `POST { castId, scriptId? }` → `{ cleared }`: Cut kept the film, the mark goes
 */
import { apiError, apiJson } from '@/lib/api/response';
import { jobViewerOf } from '@/lib/auth/job-owner-server';
import { clearCutReady, getCutReadyMark, listCutReadyMarks } from '@/lib/film/cut-ready-server';

export const runtime = 'nodejs';

const id = (value: unknown): string =>
  typeof value === 'string' && value.trim().length <= 200 ? value.trim() : '';

export async function GET(request: Request) {
  // The asker's own marks; one made with sign-in off (no owner) is an admin's.
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
  const runId = id(new URL(request.url).searchParams.get('runId'));
  if (runId) return apiJson({ mark: getCutReadyMark(viewer, runId) });
  return apiJson({ marks: listCutReadyMarks(viewer) });
}

export async function POST(request: Request) {
  // The asker's own marks; one made with sign-in off (no owner) is an admin's.
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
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
    cleared: clearCutReady(viewer, { castId, ...(scriptId ? { scriptId } : {}) }),
  });
}
