import { REVIEW_WITHHELD_MESSAGE, untracedReviewRefusal } from '@/lib/adult/untraced-egress-server';
import { adultHeldFilmRefusal } from '@/lib/gallery/adult-held-server';
import { apiError, apiJson } from '@/lib/api/response';
import { addFilmReviewComment, liveFilmReview } from '@/lib/film/review-store';

export const runtime = 'nodejs';

/** Public: the film a review link plays, and its comments (no account needed). */
export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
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
  return apiJson({
    title: review.title,
    expiresAt: review.expiresAt,
    videoUrl: `/api/review/${encodeURIComponent(token)}/video`,
    comments: review.comments,
  });
}

/** Public: add a comment { name, text, timeSec }. */
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  let body: { name?: unknown; text?: unknown; timeSec?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const result = addFilmReviewComment(token, body);
  if (result === 'gone') return apiError('This review link has expired or was stopped.', 404);
  if (result === 'full') return apiError('This link has all the comments it can take.', 409);
  if (result === 'empty') return apiError('Write something first.', 400);
  return apiJson({ comment: result });
}
