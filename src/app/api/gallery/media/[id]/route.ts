import { NextResponse } from 'next/server';
import { apiError, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { contentTypeForViewBytes, isHtmlVideoContentType } from '@/lib/comfyui/outputs';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import {
  adultFileChecksActive,
  adultFileVerdict,
  sha256Hex,
} from '@/lib/gallery/adult-seal-server';
import { parseRangeHeader } from '@/lib/server/http-range';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { galleryEntryIdAdultMarks } from '@/lib/sqlite/gallery';
import { pictureCacheControl } from '@/lib/media/picture-cache-control';

export const runtime = 'nodejs';

function resolveMediaUserId(request: Request): string | null {
  if (!isAuthEnabled()) {
    return null;
  }
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return null;
  }
  return user.id;
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isServerStorageEnabled()) {
    return apiError('Server storage is disabled.', 404);
  }
  const userId = resolveMediaUserId(request);
  if (isAuthEnabled() && !userId) {
    return apiError('Sign in required.', 401);
  }
  const { id } = await context.params;
  const searchParams = new URL(request.url).searchParams;
  const variant = searchParams.get('variant')?.trim() || 'thumb';
  const rawIndex = Number(searchParams.get('index'));
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
  try {
    // The adult check (2026-12-06): a withheld take's kept copies — its own mark or one it
    // inherits, by entry or by content — go to nobody; a held one (pending, a legacy
    // 'unchecked') only to its owner (adult-seal-server.ts adultFileVerdict).
    const rowMarks = galleryEntryIdAdultMarks(userId?.trim() || '', id);
    const verdictFor = (sha256: string | null) =>
      // The kept copy is read from the requester's own folder: theirs (ownedBy).
      adultFileVerdict(userId, { entryId: id, sha256, ownedBy: userId }, rowMarks);
    const entryVerdict = verdictFor(null);
    if (entryVerdict.verdict === 'refuse') {
      return apiError('Not found.', 404);
    }
    const contentVerdict = (buffer: Uint8Array) =>
      adultFileChecksActive() ? verdictFor(sha256Hex(buffer)) : entryVerdict;
    // Sign-in on, or a copy the adult check marked (its owner's only): no browser keeps it
    // (picture-cache-control.ts). Sign-in off and unmarked: kept a day, as before.
    const perAccount = isAuthEnabled();
    const cacheControlFor = (verdict: { marked: boolean }) =>
      pictureCacheControl({
        perAccount,
        marked: entryVerdict.marked || verdict.marked,
        shared: 'private, max-age=86400, stale-while-revalidate=604800',
      });
    if (variant === 'original') {
      const original = readGalleryMediaVariant({ userId, entryId: id, index, variant });
      const originalVerdict = original ? contentVerdict(original.buffer) : null;
      if (!original || !originalVerdict || originalVerdict.verdict === 'refuse') {
        return apiError('Original not found.', 404);
      }
      const filename = original.filename?.replace(/[\r\n"]+/g, '') || 'original';
      const contentType = contentTypeForViewBytes(filename, original.contentType, original.buffer);
      const size = original.buffer.byteLength;
      const baseHeaders: Record<string, string> = {
        'Content-Type': contentType,
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': cacheControlFor(originalVerdict),
      };

      // `<video>` needs Accept-Ranges advertised (and Range honored) to
      // seek/scrub — the live ComfyUI proxy already supports this; durable
      // originals need the same so playback doesn't regress once a video
      // is persisted locally.
      if (isHtmlVideoContentType(contentType) || contentType.startsWith('audio/')) {
        baseHeaders['Accept-Ranges'] = 'bytes';
        const range = parseRangeHeader(request.headers.get('range'), size);
        if (range) {
          const chunk = original.buffer.subarray(range.start, range.end + 1);
          return new NextResponse(new Uint8Array(chunk), {
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
              'Content-Length': String(chunk.byteLength),
            },
          });
        }
      }

      return new NextResponse(new Uint8Array(original.buffer), {
        status: 200,
        headers: baseHeaders,
      });
    }
    const file = readGalleryMediaVariant({ userId, entryId: id, index, variant: 'thumb' });
    const thumbVerdict = file ? contentVerdict(file.buffer) : null;
    if (!file || !thumbVerdict || thumbVerdict.verdict === 'refuse') {
      return apiError('Durable thumb not found.', 404);
    }
    return new NextResponse(new Uint8Array(file.buffer), {
      status: 200,
      headers: {
        'Content-Type': file.contentType,
        'Cache-Control': cacheControlFor(thumbVerdict),
      },
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid gallery id.', 400);
  }
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/gallery/media/[id]');
}
