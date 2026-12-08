import { apiError } from '@/lib/api/response';
import { adultReviewRequester, heldReviewPreviewRef } from '@/lib/adult/adult-review-server';
import { normalizeRecordSha256 } from '@/lib/adult/adult-check-record';
import { readPictureRef } from '@/lib/adult/picture-ref-server';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

/**
 * The administrator's preview of a picture on the "Held for you to review" list: read as its
 * owner would (it is held, not withheld), and sent only when its bytes still hash to the listed
 * content — a file that now carries other bytes under the name is not this item.
 */
export async function GET(request: Request) {
  const who = adultReviewRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!who.admin) return apiError('Only the administrator can see held pictures.', 403);
  if (!isServerStorageEnabled()) return apiError('Server storage is off.', 409);
  const id = normalizeRecordSha256(new URL(request.url).searchParams.get('id'));
  if (!id) return apiError('A held picture id is required.', 400);
  const item = heldReviewPreviewRef(id);
  if (!item) return apiError('Not found.', 404);
  const ownerId = item.owner.startsWith('user:') ? item.owner.slice(5) : null;
  const file = await readPictureRef(item.ref, ownerId);
  if (!file.ok || file.sha256 !== id) return apiError('Not found.', 404);
  const head = file.bytes.subarray(0, 12).toString('latin1');
  const type = head.startsWith('\x89PNG')
    ? 'image/png'
    : head.startsWith('\xff\xd8')
      ? 'image/jpeg'
      : head.slice(8, 12) === 'WEBP'
        ? 'image/webp'
        : 'application/octet-stream';
  return new Response(new Uint8Array(file.bytes), {
    headers: { 'Content-Type': type, 'Cache-Control': 'private, no-store' },
  });
}
