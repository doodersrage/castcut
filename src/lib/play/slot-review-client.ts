import { sharedLlmRequestBody } from '../llm/request-options';
import { lastRenderBackendStatus } from '../engine/render-backend-status';
import type { SlotQualityReport, SlotReviewContext } from './slot-quality';
import type { SharedToolSettings } from '../settings/cache';
import {
  parseVisionScanApiResponse,
  prepareVisionScanImagePayload,
  resolveStillFileForVisionScan,
} from '../vision/scan-still';

/** Review one landed Day still through `/api/play-slot-review`. Rejects on any failure. */
export async function reviewDaySlotStill(options: {
  imageUrl: string;
  /**
   * The still on its own, when `imageUrl` is an identity pair: the outfit's second look
   * describes what she wears from it (on the pair it can't tell her from the reference).
   */
  outfitImageUrl?: string;
  context?: SlotReviewContext;
  shared?: Pick<
    SharedToolSettings,
    | 'sessionLlmTemperature'
    | 'sessionAllowTemplateFallback'
    | 'sessionLlmModel'
    | 'sessionLlmVisionModel'
    | 'sessionLlmEnabled'
    | 'sessionLlmProvider'
    | 'sessionLlmApiKey'
  >;
}): Promise<SlotQualityReport> {
  // The LLM is known to be down: don't send a still it can't read (the caller turns the check off).
  if (lastRenderBackendStatus().llmOk === false) {
    throw new Error('the LLM is offline');
  }
  // `imageUrl` may be a plain still or a side-by-side identity pair built on the client; both
  // are just an image to the endpoint, and `context.referencePair` tells the reviewer which.
  const still = await resolveStillFileForVisionScan({
    file: null,
    urls: [options.imageUrl],
    fallbackName: 'day-still.png',
  });
  const { image, mimeType } = await prepareVisionScanImagePayload(still);
  const alone =
    options.outfitImageUrl && options.context?.referencePair && options.context.outfit?.trim()
      ? await resolveStillFileForVisionScan({
          file: null,
          urls: [options.outfitImageUrl],
          fallbackName: 'day-still.png',
        })
          .then(file => prepareVisionScanImagePayload(file))
          .catch(() => null)
      : null;
  const response = await fetch('/api/play-slot-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      image,
      mimeType,
      beat: options.context?.beat,
      setting: options.context?.setting,
      outfit: options.context?.outfit,
      expectedPeople: options.context?.expectedPeople,
      referencePair: options.context?.referencePair === true,
      ...(alone ? { outfitImage: alone.image, outfitMimeType: alone.mimeType } : {}),
      ...(options.shared ? sharedLlmRequestBody(options.shared) : {}),
    }),
  });
  const data = await parseVisionScanApiResponse<Partial<SlotQualityReport> & { error?: string }>(
    response
  );
  if (!response.ok || typeof data.faceIntegrity !== 'number') {
    throw new Error(data.error ?? 'Still review failed.');
  }
  return data as SlotQualityReport;
}
