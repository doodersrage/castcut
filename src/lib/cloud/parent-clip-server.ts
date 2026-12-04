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
  const { fetchFilmShotBytes } = await import('@/lib/video/shot-fetch');
  const fetched = await fetchFilmShotBytes({ url, requestOrigin, userId: userId ?? null });
  return { bytes: fetched.buffer, contentType: fetched.contentType };
}
