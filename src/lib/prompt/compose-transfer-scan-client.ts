import { sharedLlmRequestBody } from '../llm/request-options';
import type { SharedToolSettings } from '../settings/cache';
import { prepareVisionScanImagePayload } from '../vision/scan-still';
import { resolveLocalImageFile } from '../vision/still-scan-client';
import type { ComposePictureFacts, ComposeTransferScanPart } from './compose-picture-words';
import type { ComposeTransferRecipe } from './compose-transfer-scan-shared';

export type ComposeTransferScanSlot = {
  index: number;
  file: File | null;
  previewUrl: string | null | undefined;
};

/** What each picture showed, by its preview address (a new one for every picture put in a slot). */
export type ComposePicturesRead = Map<string, ComposePictureFacts>;

/**
 * Names for the filled slots. Without `instruction`: the recipe's own instruction. With it: those
 * words, completed. Pictures in `read` are not sent again; what this call reads is added to it.
 */
export async function scanComposeTransferWithVision(options: {
  slots: ComposeTransferScanSlot[];
  recipe?: ComposeTransferRecipe;
  instruction?: string;
  extraHints?: string;
  read?: ComposePicturesRead;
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
}): Promise<{ prompt: string; unnamed: number[] }> {
  const filled = options.slots.filter(slot => slot.file || slot.previewUrl).slice(0, 4);
  if (filled.length < 2) {
    throw new Error('Add Image 1 and at least one donor image before scanning a transfer.');
  }
  const read = options.read;
  const known = filled.flatMap(slot => {
    const facts = read?.get(slot.previewUrl ?? '');
    return facts ? [{ index: slot.index, facts }] : [];
  });
  const images = await Promise.all(
    filled
      .filter(slot => !known.some(entry => entry.index === slot.index))
      .map(async slot => {
        const file = await resolveLocalImageFile(
          slot.file,
          slot.previewUrl,
          `compose-image-${slot.index}.png`
        );
        const payload = await prepareVisionScanImagePayload(file);
        return { image: payload.image, mimeType: payload.mimeType, index: slot.index };
      })
  );

  const response = await fetch('/api/compose/transfer-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      images,
      known,
      recipe: options.recipe,
      instruction: options.instruction,
      extraHints: options.extraHints,
      ...(options.shared ? sharedLlmRequestBody(options.shared) : {}),
    }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    prompt?: string;
    parts?: ComposeTransferScanPart[];
    unnamed?: number[];
    error?: string;
  };
  if (!response.ok || !data.prompt?.trim()) {
    throw new Error(data.error ?? 'Transfer scan failed.');
  }
  for (const part of data.parts ?? []) {
    const url = filled.find(slot => slot.index === part.index)?.previewUrl;
    if (url) read?.set(url, part.facts);
  }
  return { prompt: data.prompt.trim(), unnamed: data.unnamed ?? [] };
}
