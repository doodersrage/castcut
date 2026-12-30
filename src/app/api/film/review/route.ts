import { untracedFilmShareRefusal } from '@/lib/adult/untraced-egress-server';
import { startSharedFilmChecksAgain } from '@/lib/adult/waiting-check-again-server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  createFilmReview,
  listFilmReviews,
  REVIEW_DEFAULT_DAYS,
  revokeFilmReview,
  setFilmReviewCommentResolved,
} from '@/lib/film/review-store';
import { readGalleryOriginalFile } from '@/lib/gallery/media-store';
import { adultHeldFilmRefusal } from '@/lib/gallery/adult-held-server';

export const runtime = 'nodejs';

/** The owner (null with sign-in off), or a 401 response. */
function owner(request: Request): string | null | Response {
  if (!isAuthEnabled()) return null;
  const user = resolveRequestUser(request);
  return user?.enabled ? user.id : apiError('Sign in required.', 401);
}

/** The owner's review links for a film: GET ?entryId= */
export async function GET(request: Request) {
  const who = owner(request);
  if (who instanceof Response) return who;
  const entryId = new URL(request.url).searchParams.get('entryId')?.trim() || undefined;
  return apiJson({ reviews: listFilmReviews(who, entryId) });
}

/** Make a review link for one of the owner's cut films: { entryId, title, days }. */
export async function POST(request: Request) {
  const who = owner(request);
  if (who instanceof Response) return who;
  let body: { entryId?: unknown; title?: unknown; days?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const entryId = typeof body.entryId === 'string' ? body.entryId.trim() : '';
  if (!entryId) return apiError('entryId is required.', 400);
  // A film with a shot the adult check hasn't passed is never shared (adult-held-server.ts).
  const held = await adultHeldFilmRefusal(who, entryId, 'review link', { forOwner: true });
  // Refused only because something in it waits: the checks that are due start again.
  if (held) {
    void startSharedFilmChecksAgain(held, who, entryId);
    return held;
  }
  // A shot no one could be traced to waits for its picture check (untraced-egress-server.ts):
  // read only for a film the held list lets go.
  const waiting = await untracedFilmShareRefusal(who, entryId, 'review link', undefined, true);
  if (waiting) {
    void startSharedFilmChecksAgain(waiting, who, entryId);
    return waiting;
  }
  // Only a film this account has a kept copy of (the link plays that file).
  if (!readGalleryOriginalFile({ userId: who, entryId })) {
    return apiError('That film has no kept copy on the server to share.', 404);
  }
  const review = createFilmReview({
    entryId,
    ownerId: who,
    title: typeof body.title === 'string' ? body.title : 'A film',
    days: typeof body.days === 'number' ? body.days : REVIEW_DEFAULT_DAYS,
  });
  return apiJson({ review });
}

/** Stop a link: DELETE ?token= */
export async function DELETE(request: Request) {
  const who = owner(request);
  if (who instanceof Response) return who;
  const token = new URL(request.url).searchParams.get('token')?.trim() || '';
  return revokeFilmReview(token, who) ? apiJson({ ok: true }) : apiError('Link not found.', 404);
}

/** Tick a comment off in the Cut, or back on: PATCH { token, commentId, resolved }. */
export async function PATCH(request: Request) {
  const who = owner(request);
  if (who instanceof Response) return who;
  let body: { token?: unknown; commentId?: unknown; resolved?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const commentId = typeof body.commentId === 'string' ? body.commentId.trim() : '';
  if (!token || !commentId) return apiError('token and commentId are required.', 400);
  return setFilmReviewCommentResolved(token, commentId, who, body.resolved === true)
    ? apiJson({ ok: true })
    : apiError('Comment not found.', 404);
}

export function PUT() {
  return apiMethodNotAllowed(['GET', 'POST', 'DELETE', 'PATCH'], '/api/film/review');
}
