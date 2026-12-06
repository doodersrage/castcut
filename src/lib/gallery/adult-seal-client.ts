/**
 * The page's seal round (adult-seal.ts), run with the Gallery's adult re-check: the server's seal
 * results applied to this Gallery, then up to 25 marks with no content hash sealed through
 * /api/adult-check/seal — so every mark (a fresh one, or one from before 2026-12-06 that only the
 * page has in full, like a withheld take the server keeps as a stub) gets the hash of its picture.
 * A take whose file changed since its mark becomes pending and goes through the re-check.
 */

import { applyAdultSeals, adultSealDue, type AdultSealResult } from './adult-seal';
import { loadComfyGallery, saveComfyGallery, type ComfyGalleryEntry } from './comfyui-gallery';

const ROUND_MAX = 25;

function applyToGallery(results: Record<string, AdultSealResult>): number {
  if (!Object.keys(results).length) return 0;
  const gallery = loadComfyGallery();
  const next = applyAdultSeals(gallery, results);
  if (next === gallery) return 0;
  saveComfyGallery(next as ComfyGalleryEntry[]);
  return next.filter((entry, index) => entry !== gallery[index]).length;
}

/** One round; `tried` keeps the ids already sent this session (a missing file is not re-sent). */
export async function runAdultSealRound(
  tried: Set<string>,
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
  const due = loadComfyGallery()
    .filter(entry => adultSealDue(entry) && !tried.has(entry.id))
    .slice(0, ROUND_MAX);
  if (!due.length) return applied;
  due.forEach(entry => tried.add(entry.id));
  try {
    const response = await fetchImpl('/api/adult-check/seal', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: due.map(entry => ({
          id: entry.id,
          status: entry.status,
          completedAt: entry.completedAt,
          comfyUrl: entry.comfyUrl,
          adultCheck: entry.adultCheck,
          images: entry.images?.slice(0, 1),
        })),
      }),
    });
    if (response.ok) {
      const data = (await response.json()) as { results?: Record<string, AdultSealResult> };
      applied += applyToGallery(data.results ?? {});
    }
  } catch {
    // next round
  }
  return applied;
}
