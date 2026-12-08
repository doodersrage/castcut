import { apiError } from '@/lib/api/response';
import { explicitRequester } from '@/lib/adult/explicit-admin-server';
import { readPictureRef } from '@/lib/adult/picture-ref-server';
import { normalizeAdultSha256 } from '@/lib/gallery/adult-check';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { explicitOwnerUserId, readExplicitHeld } from '@/lib/sqlite/adult-explicit';

export const runtime = 'nodejs';

function contentType(bytes: Buffer): string {
  const head = bytes.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8')) return 'image/jpeg';
  if (head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.slice(4, 8) === 'ftyp') return 'video/mp4';
  if (head.startsWith('\x1aE\xdf\xa3')) return 'video/webm';
  return 'application/octet-stream';
}

/**
 * The administrator's preview of a picture held as explicit: read from its app address as its
 * owner, and sent only while its bytes still hash to the held content (a new picture under the
 * name is not shown). Nobody else, and nothing decided (released or deleted), is served here.
 */
export async function GET(request: Request) {
  const who = explicitRequester(request);
  if (!who.ok) return apiError(who.error, who.status);
  if (!who.admin) return apiError('Only the administrator can see held pictures.', 403);
  if (!isServerStorageEnabled()) return apiError('Server storage is off.', 409);
  const id = normalizeAdultSha256(new URL(request.url).searchParams.get('id'));
  if (!id) return apiError('A held picture id is required.', 400);
  const item = readExplicitHeld().items[id];
  if (!item || item.released || item.deleted || !item.ref) return apiError('Not found.', 404);
  const ownerId = explicitOwnerUserId(item.o);
  const file = await readPictureRef(item.ref, ownerId || null, { heldSha256: item.h });
  if (!file.ok) {
    return apiError(
      file.error === 'refused'
        ? 'The file at that address is no longer the held picture.'
        : 'The picture could not be read.',
      file.error === 'unreadable' ? 503 : 404
    );
  }
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'Content-Type': contentType(file.bytes),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
