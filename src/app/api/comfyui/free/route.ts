import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { comfyQueueWideAllowed } from '@/lib/comfyui/file-access-server';
import { freeIdleComfyUiAt } from '@/lib/comfyui/free-server';

export const runtime = 'nodejs';

/**
 * Unload ComfyUI's models. They are everyone's, so: the same people as the whole-queue actions
 * (comfyQueueWideAllowed), and only while nothing is running or waiting.
 */
export async function POST(request: Request) {
  if (!comfyQueueWideAllowed(request)) {
    return apiError("Only an administrator can free ComfyUI's memory.", 403);
  }
  let body: { comfyUrl?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  const runtime = stripEmptyComfyUiRuntime({ apiUrl: body.comfyUrl });
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(runtime);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }

  const outcome = await freeIdleComfyUiAt(baseUrl);
  if (outcome === 'busy') {
    return apiError(
      "ComfyUI has jobs running or waiting, so its memory wasn't freed. Try again when its queue is empty.",
      409
    );
  }
  if (outcome === 'unreadable') {
    return apiError("ComfyUI's queue could not be read, so its memory wasn't freed.", 502);
  }
  if (outcome === 'failed') return apiError('ComfyUI free failed.', 502);
  return apiJson({ ok: true });
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/comfyui/free');
}
