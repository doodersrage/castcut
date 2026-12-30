/**
 * The page's seal round (adult-seal.ts), run with the Gallery's adult re-check: the server's seal
 * results applied to this Gallery, then up to 25 marks with no content hash sealed through
 * /api/adult-check/seal — so every mark (a fresh one, or one from before 2026-12-06 that only the
 * page has in full, like a withheld take the server keeps as a stub) gets the hash of its picture.
 * A take whose file changed since its mark becomes pending and goes through the re-check.
 * A held take whose mark has its hash is asked about too: the server reads its pictures, to know
 * the hold by what they are, and the mark stays as it is.
 */

import {
  ADULT_SEAL_PICTURES_MAX,
  applyAdultSeals,
  adultSealDue,
  type AdultSealResult,
} from './adult-seal';
import { normalizeAdultSha256 } from './adult-check';
import { loadComfyGallery, saveComfyGallery, type ComfyGalleryEntry } from './comfyui-gallery';

const ROUND_MAX = 25;
/** How often a take is asked about again until the server is done with it. */
const ASK_AGAIN_MAX = 3;

function hasSeveralPictures(entry: ComfyGalleryEntry): boolean {
  const count = entry.images?.length ?? 0;
  return count > 1 && count <= ADULT_SEAL_PICTURES_MAX;
}

/** A finished, held take whose mark has its hash: the server reads its pictures. */
function readByServerDue(entry: ComfyGalleryEntry): boolean {
  const check = entry.adultCheck;
  return (
    entry.status === 'completed' &&
    check !== undefined &&
    check.state !== 'passed' &&
    normalizeAdultSha256(check.sha256) !== null &&
    (entry.images?.length === 1 || hasSeveralPictures(entry))
  );
}

function applyToGallery(results: Record<string, AdultSealResult>): number {
  if (!Object.keys(results).length) return 0;
  const gallery = loadComfyGallery();
  const next = applyAdultSeals(gallery, results);
  if (next === gallery) return 0;
  saveComfyGallery(next as ComfyGalleryEntry[]);
  return next.filter((entry, index) => entry !== gallery[index]).length;
}

/**
 * One round; `asked` counts what was sent this session (a missing file is not re-sent). A take of
 * several pictures, or one whose mark has its hash, is sent again while the server isn't done with
 * it: its hold may still be on its way there, or ComfyUI didn't answer.
 */
export async function runAdultSealRound(
  asked: Map<string, number>,
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  let applied = 0;
  try {
    const response = await fetchImpl('/api/adult-check/seal', { credentials: 'same-origin' });
    if (response.ok) {
      const data = (await response.json()) as { seals?: Record<string, AdultSealResult> };
      applied += applyToGallery(data.seals ?? {});
    }
  } catch {
    // next round
  }
  const gallery = loadComfyGallery();
  // The marks with no hash first. Counted apart: a mark can lose its hash to a later check.
  const due = [
    ...gallery
      .filter(adultSealDue)
      .map(entry => ({ entry, key: entry.id, again: hasSeveralPictures(entry) })),
    ...gallery
      .filter(readByServerDue)
      .map(entry => ({ entry, key: `further:${entry.id}`, again: true })),
  ]
    .filter(({ key }) => (asked.get(key) ?? 0) <= ASK_AGAIN_MAX)
    .slice(0, ROUND_MAX);
  if (!due.length) return applied;
  for (const { key, again } of due) asked.set(key, again ? (asked.get(key) ?? 0) + 1 : Infinity);
  try {
    const response = await fetchImpl('/api/adult-check/seal', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: due.map(({ entry }) => ({
          id: entry.id,
          status: entry.status,
          completedAt: entry.completedAt,
          comfyUrl: entry.comfyUrl,
          adultCheck: entry.adultCheck,
          images: entry.images?.slice(0, ADULT_SEAL_PICTURES_MAX),
        })),
      }),
    });
    if (response.ok) {
      const data = (await response.json()) as {
        results?: Record<string, AdultSealResult>;
        done?: string[];
      };
      const done = new Set(data.done);
      for (const { entry, key } of due) if (done.has(entry.id)) asked.set(key, Infinity);
      applied += applyToGallery(data.results ?? {});
    }
  } catch {
    // next round
  }
  return applied;
}
