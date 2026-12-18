import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import { sceneForShotDraft, writeShotDraft } from '@/lib/day/script-shots-server';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/script-shots');
}

async function handlePost(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const scene = sceneForShotDraft(body.scene);
    if (!scene) return apiError('Send the script scene to draft.', 400);
    if (!scene.elements.length) return apiError('This scene has no action or lines to draft.', 400);
    // An adult script's shots only where the server allows adult content (as the writer).
    const adult = body.adult === true;
    if (adult && !isNsfwGeneratorEnabledServer()) {
      return apiError('Adult writing is off on this server (its adult content setting).', 403);
    }
    const shots = await writeShotDraft(scene, parseLlmRequestOptions(body), { adult });
    return apiJson({ shots });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The LLM draft failed.';
    return apiError(message, /needs the LLM/i.test(message) ? 400 : 500);
  }
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
