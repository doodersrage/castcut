import 'server-only';

/**
 * A parent clip for a cloud engine's extend (Grok, Runway), read as the page that asked can read
 * it: an app path (a kept clip, /api/gallery/media/…; ComfyUI's view) from the store or ComfyUI
 * as that user (shot-fetch.ts), never over HTTP to this app with no session — with sign-in on, that
 * was refused (sign-in audit, 2026-12-04). Other addresses must be public, as for any shot.
 */
export async function readParentClip(
  url: string,
  requestOrigin?: string,
  userId?: string | null
): Promise<{ bytes: Buffer; contentType?: string }> {
  // A clip the adult check hasn't passed (or one made from such a take) never goes to a cloud
  // engine (adult-held-server.ts).
  const { adultHeldIndexFor } = await import('@/lib/gallery/adult-held-server');
  if (adultHeldIndexFor(userId).held({ url })) {
    throw new Error(
      "This clip can't go to a cloud engine: the adult check hasn't passed it, or the picture it was made from."
    );
  }
  const { fetchFilmShotBytes } = await import('@/lib/video/shot-fetch');
  const fetched = await fetchFilmShotBytes({ url, requestOrigin, userId: userId ?? null });
  return { bytes: fetched.buffer, contentType: fetched.contentType };
}
