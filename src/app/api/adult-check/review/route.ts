import { apiError, apiJson } from '@/lib/api/response';
import {
  adultReviewRequester,
  heldReviewItems,
  releaseHeldReviewItem,
} from '@/lib/adult/adult-review-server';
import { normalizeRecordSha256 } from '@/lib/adult/adult-check-record';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

/**
 * The administrator's "Held for you to review" list (adult-review-server.ts).
 * GET → the administrator: `{ items }` (HeldReviewItem — never the picture; its preview is
 *   /api/adult-check/review/picture?id=…). Anyone else: 403 (they see their own counts in
 *   Settings — GET /api/adult-check/record?summary=1).
 * POST { action: 'release', id, source? } → the administrator: released — who and when, tied to
 *   that content (sha256); every hold about it that only waited for the check comes off.
 */
export async function GET(request: Request) {
  const who = adultReviewRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  if (!who.admin) return apiError('Only the administrator can see held pictures.', 403);
  return apiJson({ items: heldReviewItems() });
}

export async function POST(request: Request) {
  const who = adultReviewRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!who.admin) return apiError('Only the administrator can release held pictures.', 403);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  const body = (await request.json().catch(() => ({}))) as {
    action?: unknown;
    id?: unknown;
    source?: unknown;
  };
  const id = normalizeRecordSha256(body.id);
  if (!id) return apiError('A held picture id is required.', 400);
  if (body.action !== 'release') return apiError('Unknown action.', 400);
  const source = body.source === 'explicit' ? 'explicit' : 'server-check';
  const released = releaseHeldReviewItem(source, id, who.by);
  if (!released) return apiError('No held picture with that id.', 404);
  return apiJson({ ok: true, released });
}
