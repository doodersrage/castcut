import 'server-only';

import {
  refreshPictureCheckReady,
  withPictureCheckState,
} from '@/lib/adult/picture-check-ready-server';

/** Why a parent clip sent inline (a data: URL) is refused for a cloud engine. */
export const PARENT_CLIP_DATA_REFUSAL =
  "A parent clip sent as data can't go to a cloud engine: pick the clip from the Gallery or use its address.";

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
  // A parent clip is one of this app's clips or an engine's, read by its address: bytes a request
  // sends inline can't be checked against what the app holds back.
  if (/^data:/i.test(url.trim())) {
    throw new Error(PARENT_CLIP_DATA_REFUSAL);
  }
  await assertParentClipNotHeld(url, userId);
  const { fetchFilmShotBytes } = await import('@/lib/video/shot-fetch');
  try {
    // Leaving the app: a clip no one could be traced to waits for its picture check.
    const fetched = await fetchFilmShotBytes({
      url,
      requestOrigin,
      userId: userId ?? null,
      leaving: true,
    });
    return { bytes: fetched.buffer, contentType: fetched.contentType };
  } catch (error) {
    await refreshPictureCheckReady();
    throw parentClipWaitingError(error, await waitsForServerCheckOf(url, userId)) ?? error;
  }
}

/**
 * The clip waits once for the server's own picture check (a kept copy of a take, a job's output,
 * an old page pass), not as a file the app couldn't trace. Never throws (no).
 */
async function waitsForServerCheckOf(url: string, userId?: string | null): Promise<boolean> {
  try {
    const [{ adultHeldIndexFor }, { waitsForServerCheck }] = await Promise.all([
      import('@/lib/gallery/adult-held-server'),
      import('@/lib/adult/untraced-waiting'),
    ]);
    return waitsForServerCheck(adultHeldIndexFor(userId ?? null), { url });
  } catch {
    return false;
  }
}

/** Why a parent clip waits: the app couldn't tell where it came from, and its picture check hasn't passed. */
export const PARENT_CLIP_WAITING =
  "This clip can't go to a cloud engine yet: it is waiting for the picture check (the app couldn’t tell where it came from). It can go once the check passes.";

/** Why a parent clip waits once for the server's own picture check (a take's, a job's output). */
export const PARENT_CLIP_SERVER_WAITING =
  "This clip can't go to a cloud engine yet: 1 picture is waiting for the server’s picture check. It can go once the check passes.";

/**
 * A read refused because the clip waits for its picture check, as an Error saying so; else null.
 * `server`: it waits for the server's own check, said as that.
 */
export function parentClipWaitingError(error: unknown, server = false): Error | null {
  return error instanceof Error &&
    error.name === 'ComfyFileRefused' &&
    (error as { reason?: string }).reason === 'waiting'
    ? new Error(withPictureCheckState(server ? PARENT_CLIP_SERVER_WAITING : PARENT_CLIP_WAITING))
    : null;
}

/**
 * A clip the adult check hasn't passed (or one made from such a take) never goes to a cloud
 * engine (adult-held-server.ts): for an extend that sends the clip's bytes (readParentClip) and
 * for one that names the engine's own clip (Luma's extend). Throws with the reason.
 */
export async function assertParentClipNotHeld(url: string, userId?: string | null): Promise<void> {
  const { adultHeldIndexForSource } = await import('@/lib/gallery/adult-held-server');
  // Every account's list: what the clip was made from can be on another's.
  const heldIndex = await adultHeldIndexForSource(userId, [{ url }]);
  if (heldIndex.unreadable) {
    const { adultRegisterUnreadableMessage } = await import('@/lib/gallery/adult-check');
    throw new Error(adultRegisterUnreadableMessage('clip'));
  }
  if (heldIndex.unread) {
    const { adultUnreadShotMessage } = await import('@/lib/gallery/adult-check');
    throw new Error(adultUnreadShotMessage('clip', 'picture'));
  }
  if (heldIndex.held({ url })) {
    throw new Error(
      "This clip can't go to a cloud engine: the adult check hasn't passed it, or the picture it was made from."
    );
  }
}
