import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { reviewPlaySlotStill } from '@/lib/play/slot-review-server';
import { normalizeImageDataUrl } from '@/lib/specialized/image-prompt-generator';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/play-slot-review');
}

async function handlePost(request: Request) {
  try {
    const body = (await request.json().catch(error => {
      if (error instanceof SyntaxError) {
        throw new Error('Upload was too large or incomplete. Try again with a smaller still.');
      }
      throw error;
    })) as {
      image?: string;
      mimeType?: string;
      beat?: string;
      setting?: string;
      outfit?: string;
      expectedPeople?: number | 'any';
      referencePair?: boolean;
      /** The still alone, with an identity pair: for the outfit's second look. */
      outfitImage?: string;
      outfitMimeType?: string;
      llmTemperature?: number;
      allowTemplateFallback?: boolean;
      llmModel?: string;
      llmVisionModel?: string;
      llmEnabled?: boolean;
      llmProvider?: string;
      llmApiKey?: string;
    };
    if (!body.image?.trim()) {
      return apiError('Image data is required.', 400);
    }
    if (body.image.length > 12_000_000) {
      return apiError('Image payload is too large.', 400);
    }
    const outfitImage =
      body.outfitImage?.trim() && body.outfitImage.length <= 12_000_000
        ? normalizeImageDataUrl(body.outfitImage.trim(), body.outfitMimeType)
        : undefined;
    const report = await reviewPlaySlotStill({
      imageDataUrl: normalizeImageDataUrl(body.image.trim(), body.mimeType),
      ...(outfitImage ? { outfitImageDataUrl: outfitImage } : {}),
      context: {
        beat: body.beat?.trim() || undefined,
        setting: body.setting?.trim() || undefined,
        outfit: body.outfit?.trim() || undefined,
        expectedPeople: body.expectedPeople === 2 ? 2 : body.expectedPeople === 'any' ? 'any' : 1,
        referencePair: body.referencePair === true,
      },
      llm: parseLlmRequestOptions(body),
    });
    return apiJson(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Still review failed.';
    const status =
      /required|must be|too large|not set|needs a (hosted )?vision|no vision model|vision model under|unknown/i.test(
        message
      )
        ? 400
        : 500;
    return apiError(message, status);
  }
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
