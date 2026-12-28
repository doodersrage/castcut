/**
 * What a picture was before it was read for a tool, as the reader says (video/shot-fetch.ts
 * fetchFilmShotBytes, media/picture-io-server.ts readPictureOnServer). The adult check's answers are
 * kept by a picture's content as stored, so what is made from it is linked to that too.
 */
import { createHash } from 'node:crypto';
import { isServerStorageEnabled } from '../storage/server-storage';
import { keptMediaOf } from './kept-media-address';

export type ReadFrom = {
  /** The hash of its bytes as stored, when it was turned upright as it was read. */
  storedSha256?: string;
  /** The saved face picture: the addresses it was saved from. */
  savedFrom?: readonly string[];
};

/**
 * What the saved face picture was saved from, when `url` is that. Another may take its place as it
 * is read: asked before and after. Throws when that can't be read.
 */
export async function savedFaceFrom(
  url: string,
  userId: string | null | undefined
): Promise<string[]> {
  if (!keptMediaOf(url)?.identity || !isServerStorageEnabled()) return [];
  const { identityLockSavedFrom } = await import('./kept-copy-server');
  return identityLockSavedFrom(userId ?? null);
}

/** `stored`: its bytes as stored, when it was turned. Null: it was read as it is. */
export function readFromOf(
  stored: Uint8Array | null,
  savedFrom: readonly string[]
): ReadFrom | null {
  if (!stored && savedFrom.length === 0) return null;
  return {
    ...(stored ? { storedSha256: createHash('sha256').update(stored).digest('hex') } : {}),
    ...(savedFrom.length ? { savedFrom: [...new Set(savedFrom)] } : {}),
  };
}
