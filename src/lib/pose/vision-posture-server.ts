/**
 * Server: the vision model's posture read of a photo in ComfyUI's input (vision-posture.ts), for
 * "From a photo". Null whenever it cannot answer — no vision model set up, the LLM switched off,
 * the reply unreadable, the call failing — and the words then come from the joints alone, as
 * before.
 */

import { llmForPictures } from '@/lib/adult/held-picture-llm-server';
import { resolveVisionModel } from '@/lib/vision/model-auto';
import { visionCompletion } from '../llm/client';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  type LlmRequestOptions,
} from '../llm/request-options';
import { comfyBaseUrl, parseComfyViewRef } from '../comfyui/comfy-utility-graph-server';
import { readComfyFileFor, type ComfyReader } from '../comfyui/file-read-server';
import {
  parseVisionPosture,
  VISION_POSTURE_PROMPT,
  VISION_POSTURE_SYSTEM_PROMPT,
  type PhotoPosture,
} from './vision-posture';
import { requestGone } from '@/lib/server/request-abort';

export async function readVisionPosture(input: {
  imageUrl: string;
  comfyUrl?: string;
  llm?: LlmRequestOptions;
  fetchImpl?: typeof fetch;
  /** Who asks: the photo is read as /api/comfyui/view gives it to them (file-read-server.ts). */
  reader: ComfyReader;
}): Promise<PhotoPosture | null> {
  try {
    // A photo held for the adult check: the server's own LLM only (held-picture-llm-server.ts).
    const llm = llmForPictures(input.llm, [input.imageUrl]);
    if (!resolveRequestLlmEnabled(llm)) return null;
    const ref = parseComfyViewRef(input.imageUrl);
    if (!ref) return null;
    const model = await resolveVisionModel(llm);
    if (!model) return null;
    const file = {
      filename: ref.filename,
      subfolder: ref.subfolder ?? '',
      type: ref.type || 'input',
    };
    const view = new URLSearchParams(file);
    const base = comfyBaseUrl(input.comfyUrl);
    // Refused (someone else's, or held): no read, as when the photo can't be fetched.
    const read = await readComfyFileFor(input.reader, file, { comfyUrl: base }, async () => {
      const response = await (input.fetchImpl ?? fetch)(`${base}/view?${view.toString()}`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return null;
      return {
        bytes: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers.get('content-type'),
      };
    });
    if (!read) return null;
    const type = read.contentType || 'image/png';
    const bytes = read.bytes;
    const reply = await visionCompletion({
      systemPrompt: VISION_POSTURE_SYSTEM_PROMPT,
      textPrompt: VISION_POSTURE_PROMPT,
      imageDataUrl: `data:${type};base64,${bytes.toString('base64')}`,
      maxTokens: 140,
      temperature: 0,
      model,
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'pose-photo-posture' },
    });
    return parseVisionPosture(reply);
  } catch (error) {
    if (!requestGone())
      console.warn(
        '[pose] vision posture read failed:',
        error instanceof Error ? error.message : error
      );
    return null;
  }
}
