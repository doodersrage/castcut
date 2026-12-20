import { apiError, apiErrorFrom, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { reviewGalleryImage, VisionModelUnavailableError } from '@/lib/gallery/vision-review';
import { LLM_FALLBACK_REASON_TEXT, llmFailureReason } from '@/lib/llm/fallback-tally';
import { parseLlmRequestOptions, type LlmRequestBody } from '@/lib/llm/request-options';
import { llmForPictures } from '@/lib/adult/held-picture-llm-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';
export const maxDuration = 120;

const OPTIONAL_UNAVAILABLE_REASONS = new Set(['novision', 'off', 'unreachable', 'gpu']);

function optionalUnavailableReason(error: unknown): string | null {
  const reason = llmFailureReason(error);
  if (OPTIONAL_UNAVAILABLE_REASONS.has(reason)) {
    return LLM_FALLBACK_REASON_TEXT[reason];
  }
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  if (/\b(401|403)\b|refused|no model loaded|not loaded/i.test(text)) {
    return 'the LLM refused the request';
  }
  return null;
}

async function handlePost(request: Request) {
  let body: { imageDataUrl?: string; prompt?: string; optional?: boolean } & LlmRequestBody;
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  if (!body.imageDataUrl?.trim() || !body.prompt?.trim()) {
    return apiError('imageDataUrl and prompt are required.', 400);
  }
  try {
    const review = await reviewGalleryImage({
      imageDataUrl: body.imageDataUrl,
      prompt: body.prompt,
      // A picture held for the adult check: the server's own LLM only (held-picture-llm-server.ts).
      llm: llmForPictures(parseLlmRequestOptions(body), [body.imageDataUrl]),
    });
    return apiJson(review);
  } catch (error) {
    if (error instanceof VisionModelUnavailableError) {
      // Auto-tagging asks after every still: no vision model is a skip, not an error.
      return body.optional ? apiJson({ unavailable: error.message }) : apiError(error.message, 400);
    }
    if (body.optional) {
      const unavailable = optionalUnavailableReason(error);
      if (unavailable) return apiJson({ unavailable });
    }
    return apiErrorFrom(error, 500, { service: 'llm', fallback: 'Vision review failed.' });
  }
}

export async function OPTIONS() {
  return apiMethodNotAllowed(['POST'], '/api/gallery/vision-review');
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
