import { captionGalleryImage, VisionModelUnavailableError } from '@/lib/gallery/vision-review';
import { parseLlmRequestOptions, type LlmRequestBody } from '@/lib/llm/request-options';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { llmForPictures } from '@/lib/adult/held-picture-llm-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

async function handlePost(request: Request) {
  let optional = false;
  try {
    const body = (await request.json()) as {
      imageDataUrl?: string;
      prompt?: string;
      optional?: boolean;
    } & LlmRequestBody;
    optional = body.optional === true;
    if (!body.imageDataUrl?.trim()) {
      return apiError('imageDataUrl is required.', 400);
    }
    const caption = await captionGalleryImage({
      imageDataUrl: body.imageDataUrl.trim(),
      prompt: body.prompt,
      // A picture held for the adult check: the server's own LLM only (held-picture-llm-server.ts).
      llm: llmForPictures(parseLlmRequestOptions(body), [body.imageDataUrl]),
    });
    return apiJson({ caption });
  } catch (error) {
    if (error instanceof VisionModelUnavailableError) {
      return optional ? apiJson({ unavailable: error.message }) : apiError(error.message, 400);
    }
    return apiError(error instanceof Error ? error.message : 'Caption failed.', 500);
  }
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/gallery/caption');
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
