/**
 * The clips kept as "no speech" for Tight lines, for Cut's read-only count (speech-recheck
 * review, 2026-12-17): `GET` → `{ urls, rows, cap }` — this owner's (and, as POST
 * /api/film/read-lines reads them, no one's) `line-span-v4` addresses kept as "none", and the
 * owner's row count against the cap. Nothing is written. The page matches the addresses against
 * its cuts and shows counts only.
 */
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { SERVER_READ_LINES_MAX, serverNoSpeechClips } from '@/lib/sqlite/read-lines';

export const runtime = 'nodejs';

export function GET(request: Request) {
  // The owner rule of /api/film/read-lines: signed in when sign-in is on; else the shared rows.
  let owner: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled) return apiError('Authentication required.', 401);
    owner = user.id;
  }
  const { urls, rows } = serverNoSpeechClips(owner);
  return apiJson({ urls, rows, cap: SERVER_READ_LINES_MAX });
}
