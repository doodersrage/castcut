'use client';

/**
 * Widescreen film (2026-10-14): Day stills are 3:4 portrait, so a 16:9 cut letterboxed every shot.
 * One Edit 2511 pass pads the still to 16:9 with white and fills the sides by continuing the scene
 * — the person and everything already in the picture stay as they are. Live on four Day stills
 * (bedroom, night market, terrace, window): 4 of 4 continued the place believably, her size and
 * pose unchanged, no white left.
 */

import { waitForGalleryPromptIds } from '../best-of-n/vision-queue';
import { resolveCastPlatePrepareModelFetched, snapshotPlate } from '../cast/plate-prepare';
import { galleryEntryPrimaryViewUrl } from '../gallery/comfyui-gallery';
import type { FittingPlate } from '../fitting/room';
import type { SendComfyUiOptions } from '@/hooks/prompt-result/comfy-ui-types';
import {
  FILM_WIDE_CANVAS,
  FILM_WIDEN_NEGATIVE,
  FILM_WIDEN_PROMPT,
  WIDE_ENOUGH_ASPECT,
} from './widen';

/** Kept here for the page's callers; the server imports them from widen.ts. */
export { FILM_WIDE_CANVAS, FILM_WIDEN_NEGATIVE, FILM_WIDEN_PROMPT, WIDE_ENOUGH_ASPECT };

type SendComfyUi = (
  prompt: string,
  sport?: null,
  historyId?: undefined,
  options?: SendComfyUiOptions
) => Promise<string | undefined | void>;

/** Width over height of a picture by its URL (the browser loads it); null when it won't load. */
export function imageAspect(url: string): Promise<number | null> {
  return new Promise(resolve => {
    if (typeof Image === 'undefined' || !url) {
      resolve(null);
      return;
    }
    const image = new Image();
    image.onload = () =>
      resolve(image.naturalHeight > 0 ? image.naturalWidth / image.naturalHeight : null);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/** A still shot 16:9 to begin with (wideStills): a widescreen cut takes it as it is. */
export async function stillIsWide(url: string): Promise<boolean> {
  const aspect = await imageAspect(url);
  return aspect !== null && aspect >= WIDE_ENOUGH_ASPECT;
}

/** The still widened to 16:9 (a ComfyUI view URL), or null when the pass did not finish. */
export async function widenStillForFilm(input: {
  imageUrl: string;
  sendComfyUi: SendComfyUi;
  model?: string;
  characterId?: string;
}): Promise<string | null> {
  const before = await snapshotPlate(
    { imageUrl: input.imageUrl, filename: '' } as FittingPlate,
    input.model
  );
  const promptId = await input.sendComfyUi(FILM_WIDEN_PROMPT, null, undefined, {
    inputImageFilename: before.filename,
    inputImageUrl: before.imageUrl,
    identityLock: false,
    queueModel: await resolveCastPlatePrepareModelFetched(input.model),
    queueTool: 'fitting',
    turboEditStrength: 'balanced',
    castPlateReference: true,
    figurePixelSize: { ...FILM_WIDE_CANVAS },
    explicitNegative: FILM_WIDEN_NEGATIVE,
    queueHints: '',
    ...(input.characterId ? { characterId: input.characterId } : {}),
    sourceImageUrl: before.imageUrl,
  });
  const id = typeof promptId === 'string' ? promptId.trim() : '';
  if (!id) return null;
  const [entry] = await waitForGalleryPromptIds([id], { timeoutMs: 4 * 60_000, pollMs: 2_500 });
  return (entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '') || null;
}
