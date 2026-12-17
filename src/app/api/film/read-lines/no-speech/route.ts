/**
 * How many clips Tight lines keeps as "no speech", for Cut's read-only count (speech-recheck
 * review, 2026-12-17; #514 review): `GET` → `{ available, noSpeech, rows, cap }` — this owner's
 * (and, as POST /api/film/read-lines reads them, no one's) `line-span-v4` rows kept as "none",
 * and the owner's rows against the cap. Counts only: no addresses. Nothing is written. Server
 * storage off: `available: false`; a database error: 500 (never a silent zero).
 */
import { apiError, apiJson } from '@/lib/api/response';
import { readLinesOwnerOf } from '@/lib/auth/request-owner';
import { SERVER_READ_LINES_MAX, serverNoSpeechCount } from '@/lib/sqlite/read-lines';

export const runtime = 'nodejs';

export function GET(request: Request) {
  const who = readLinesOwnerOf(request);
  if (who instanceof Response) return who;
  try {
    return apiJson({ ...serverNoSpeechCount(who.owner), cap: SERVER_READ_LINES_MAX });
  } catch (error) {
    console.warn('Could not count the kept lines:', error);
    return apiError('Could not count the remembered lines.', 500);
  }
}
