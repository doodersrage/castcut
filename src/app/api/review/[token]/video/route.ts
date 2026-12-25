import { REVIEW_WITHHELD_MESSAGE, untracedReviewRefusal } from '@/lib/adult/untraced-egress-server';
import { NextResponse } from 'next/server';
import { adultHeldFilmRefusal } from '@/lib/gallery/adult-held-server';
import { apiError } from '@/lib/api/response';
import { contentTypeForViewBytes } from '@/lib/comfyui/outputs';
import { liveFilmReview } from '@/lib/film/review-store';
import { readGalleryOriginalFile } from '@/lib/gallery/media-store';
import { parseRangeHeader } from '@/lib/server/http-range';

export const runtime = 'nodejs';

/** Public: the one film a live review link was made for (Range for seeking). */
export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const review = liveFilmReview(token);
  if (!review) return apiError('This review link has expired or was stopped.', 404);
  // A shot no one could be traced to waits for its picture check before the film plays here.
  const waiting = await untracedReviewRefusal(review.ownerId, review.entryId);
  if (waiting) {
    // The film couldn't be read (503): said as it is — the link may play again. A shot of it is
    // withheld (410): said as that.
    if (waiting.status === 503 || waiting.status === 410) return waiting;
    return apiError(
      'This film can’t be shared yet: a shot in it is waiting for the picture check.',
      409
    );
  }
  // Withheld since the link was made (a shot of it, or the film): the link stops playing it —
  // its cut's shots read now, so a shot held after the film was cut stops it too.
  const refused = await adultHeldFilmRefusal(review.ownerId, review.entryId, 'review link');
  if (refused) {
    // The adult check record can't be read (503): said as it is — the link may play again.
    if (refused.status === 503) return refused;
    return apiError(REVIEW_WITHHELD_MESSAGE, 410);
  }
  const file = readGalleryOriginalFile({ userId: review.ownerId, entryId: review.entryId });
  if (!file) return apiError('The film is no longer on the server.', 404);
  const contentType = contentTypeForViewBytes(
    file.filename ?? 'film.mp4',
    file.contentType,
    file.buffer
  );
  const size = file.buffer.byteLength;
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  };
  const range = parseRangeHeader(request.headers.get('range'), size);
  if (range) {
    const chunk = file.buffer.subarray(range.start, range.end + 1);
    return new NextResponse(new Uint8Array(chunk), {
      status: 206,
      headers: {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': String(chunk.byteLength),
      },
    });
  }
  return new NextResponse(new Uint8Array(file.buffer), { status: 200, headers });
}
