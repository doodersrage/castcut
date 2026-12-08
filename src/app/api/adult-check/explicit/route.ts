import { apiError, apiJson } from '@/lib/api/response';
import { findUserById } from '@/lib/auth/store';
import { explicitRequester } from '@/lib/adult/explicit-admin-server';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import {
  deleteExplicitHeld,
  explicitDecisionsForOwner,
  explicitHeldWaiting,
  explicitOwnerUserId,
  releaseExplicitHeld,
} from '@/lib/sqlite/adult-explicit';
import { normalizeAdultSha256 } from '@/lib/gallery/adult-check';

export const runtime = 'nodejs';

/**
 * Pictures held as explicit (adult content off — adult/explicit-check.ts).
 * GET → the administrator: `{ items }` waiting for a decision (never the picture; its preview is
 *   /api/adult-check/explicit/picture?id=…). Anyone else: 403.
 * GET ?mine=1 → `{ decisions }`: what the administrator decided about this user's own pictures
 *   (their Gallery applies it: a release shows the picture again, a delete removes it).
 * POST { action: 'release' | 'delete', id } → the administrator only.
 * 409 `{ storage: false }` when server storage is off (the page's own marks are all there is).
 */
export async function GET(request: Request) {
  const who = explicitRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  const url = new URL(request.url);
  if (url.searchParams.get('mine') === '1') {
    return apiJson({ decisions: explicitDecisionsForOwner(who.scope) });
  }
  if (!who.admin) return apiError('Only the administrator can see held pictures.', 403);
  const items = explicitHeldWaiting().map(item => {
    const ownerId = explicitOwnerUserId(item.o);
    const owner = ownerId ? findUserById(ownerId) : null;
    return {
      id: item.h,
      kind: item.kind,
      ...(item.p ? { promptId: item.p } : {}),
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.age ? { age: item.age } : {}),
      at: item.at,
      owner: ownerId ? (owner?.username ?? ownerId) : null,
      preview: item.ref ? `/api/adult-check/explicit/picture?id=${item.h}` : null,
    };
  });
  return apiJson({ items });
}

export async function POST(request: Request) {
  const who = explicitRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!who.admin)
    return apiError('Only the administrator can release or delete held pictures.', 403);
  if (!isServerStorageEnabled()) return apiJson({ storage: false }, { status: 409 });
  let body: { action?: unknown; id?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const id = normalizeAdultSha256(body.id);
  if (!id) return apiError('A held picture id is required.', 400);
  if (body.action === 'release') {
    const item = releaseExplicitHeld(id, who.by);
    if (!item) return apiError('No held picture with that id.', 404);
    return apiJson({ ok: true, released: item.released });
  }
  if (body.action === 'delete') {
    const item = deleteExplicitHeld(id, who.by);
    if (!item) return apiError('No held picture with that id.', 404);
    return apiJson({ ok: true, deleted: item.deleted });
  }
  return apiError('Unknown action.', 400);
}
