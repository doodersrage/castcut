import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { llmForPictures } from '@/lib/adult/held-picture-llm-server';
import { parseLlmRequestOptions, type LlmRequestBody } from '@/lib/llm/request-options';
import {
  normalizeComposePictureFacts,
  type ComposeTransferScanPart,
} from '@/lib/prompt/compose-picture-words';
import {
  runComposeTransferScan,
  type ComposeTransferScanImage,
} from '@/lib/prompt/compose-transfer-scan';
import { normalizeComposeTransferRecipe } from '@/lib/prompt/compose-transfer-scan-shared';
import { LlmBusyError } from '@/lib/llm/client';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

const isSlot = (index: unknown): index is number =>
  typeof index === 'number' && Number.isInteger(index) && index >= 1 && index <= 4;

async function handlePost(request: Request) {
  try {
    const body = (await request.json()) as LlmRequestBody & {
      images?: ComposeTransferScanImage[];
      known?: Array<{ index?: unknown; facts?: unknown }>;
      recipe?: string;
      instruction?: string;
      extraHints?: string;
    };

    const images = (body.images ?? [])
      .filter(entry => entry?.image?.trim())
      .map((entry, order) => ({
        image: entry.image.trim(),
        mimeType: entry.mimeType,
        index: isSlot(entry.index) ? entry.index : order + 1,
      }));
    const known = (Array.isArray(body.known) ? body.known : []).flatMap(
      (entry): ComposeTransferScanPart[] => {
        const facts = normalizeComposePictureFacts(entry?.facts);
        return facts && isSlot(entry.index) ? [{ index: entry.index, facts }] : [];
      }
    );

    if (images.length + known.length < 2) {
      return apiError('At least two images are required for a transfer scan.', 400);
    }
    if (images.length > 4 || known.length > 4) {
      return apiError('At most 4 reference images are supported.', 400);
    }
    if (images.some(entry => entry.image.length > 12_000_000)) {
      return apiError('Image payload is too large.', 400);
    }

    const recipe = normalizeComposeTransferRecipe(body.recipe);
    const result = await runComposeTransferScan({
      images,
      known,
      recipe,
      instruction: typeof body.instruction === 'string' ? body.instruction.slice(0, 8000) : '',
      extra: typeof body.extraHints === 'string' ? body.extraHints.slice(0, 2000) : '',
      // Which LLM may see these pictures: the same rule as /api/vision-scan.
      llm: llmForPictures(
        parseLlmRequestOptions(body),
        images.map(entry => entry.image)
      ),
    });

    return apiJson({ ...result, recipe });
  } catch (error) {
    if (error instanceof LlmBusyError) {
      return apiError(error.message, 503);
    }
    return apiError(error instanceof Error ? error.message : 'Compose transfer scan failed.', 400);
  }
}

export function OPTIONS() {
  return apiMethodNotAllowed(['POST'], '/api/compose/transfer-scan');
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
