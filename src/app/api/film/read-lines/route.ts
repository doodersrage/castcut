/**
 * Lines read aloud, kept on the server under Cut's browser-cache keys (sqlite/read-lines.ts).
 * - `POST { keys: string[] }` → `{ lines: { key: value } }`: the kept ones, missing keys left out
 * - `PUT { lines: { key: value } }` → `{ kept }`: keep these as the newest
 * Without server storage, nothing is found and nothing is kept (`{ lines: {} }`, `{ kept: 0 }`).
 */
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { keepServerLines, readServerLines } from '@/lib/sqlite/read-lines';

export const runtime = 'nodejs';

/** Keys asked or lines kept in one request (a 342-line episode asks a few of each line). */
const KEYS_MAX = 5000;
const BODY_MAX = 8 * 1024 * 1024;

function ownerOf(request: Request): { owner: string | null } | Response {
  if (!isAuthEnabled()) return { owner: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { owner: user.id };
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await request.text().catch(() => '');
  if (text.length > BODY_MAX) return apiError('Too many lines in one request.', 413);
  try {
    const body = JSON.parse(text || '{}') as unknown;
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : apiError('Invalid JSON body.', 400);
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
}

export async function POST(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const body = await bodyOf(request);
  if (body instanceof Response) return body;
  if (!Array.isArray(body.keys)) return apiError('keys must be a list.', 400);
  const keys = body.keys.slice(0, KEYS_MAX).filter((key): key is string => typeof key === 'string');
  return apiJson({ lines: readServerLines(who.owner, keys) });
}

export async function PUT(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const body = await bodyOf(request);
  if (body instanceof Response) return body;
  const raw = body.lines;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return apiError('lines must be an object.', 400);
  }
  const lines = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .slice(0, KEYS_MAX)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  );
  return apiJson({ kept: keepServerLines(who.owner, lines) });
}

export function GET() {
  return apiMethodNotAllowed(['POST', 'PUT'], '/api/film/read-lines');
}
