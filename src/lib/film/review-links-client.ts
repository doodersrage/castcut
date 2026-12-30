import type { FilmReview } from './review-store';

const PATH = '/api/film/review';
const signedOut = (response: Response | null) => response?.status === 401;

/** A film's review links; `failed`: they couldn't be read, so nothing is known about them. */
export async function loadFilmReviews(
  entryId: string
): Promise<{ reviews: FilmReview[] } | { failed: string }> {
  const response = await fetch(`${PATH}?entryId=${encodeURIComponent(entryId)}`, {
    credentials: 'same-origin',
  }).catch(() => null);
  const json = response?.ok
    ? ((await response.json().catch(() => null)) as { reviews?: FilmReview[] } | null)
    : null;
  if (Array.isArray(json?.reviews)) return { reviews: json.reviews };
  return {
    failed: signedOut(response)
      ? 'Couldn’t check this film’s links: you are signed out. Sign in, then check again.'
      : 'Couldn’t check this film’s links.',
  };
}

/** Stops a link. Null: the server confirmed it. Else what to say; the link may still be on. */
export async function stopFilmReview(token: string): Promise<string | null> {
  const response = await fetch(`${PATH}?token=${encodeURIComponent(token)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  }).catch(() => null);
  const json = response?.ok
    ? ((await response.json().catch(() => null)) as { ok?: boolean } | null)
    : null;
  if (json?.ok === true) return null;
  return signedOut(response)
    ? 'The link is still on. Sign in, then stop it again.'
    : 'The link is still on. Try again.';
}
