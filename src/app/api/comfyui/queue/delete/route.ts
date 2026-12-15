import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { buildComfyQueueDeletePayload } from '@/lib/comfyui/queue-control';
import { comfyJobFilterFor, comfyQueueWideAllowed } from '@/lib/comfyui/file-access-server';

export const runtime = 'nodejs';

type QueueDeleteRequestBody = {
  comfyUrl?: string;
  promptId?: string;
  clear?: boolean;
};

export async function POST(request: Request) {
  let body: QueueDeleteRequestBody = {};
  try {
    body = (await request.json()) as QueueDeleteRequestBody;
  } catch {
    body = {};
  }

  const promptId = body.promptId?.trim();
  if (!promptId && !body.clear) {
    return apiError('promptId (or clear) is required.', 400);
  }
  // Clearing the queue takes every account's pending jobs: an administrator's (or the operator's)
  // call. One job: its owner's (an administrator: any), as /api/comfyui/history shows it.
  if (body.clear && !comfyQueueWideAllowed(request)) {
    return apiError('Only an administrator can clear the whole queue.', 403);
  }
  if (promptId && !comfyJobFilterFor(request)(promptId)) return apiError('Not found.', 404);

  const runtime = stripEmptyComfyUiRuntime({ apiUrl: body.comfyUrl });
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl(runtime);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }

  const payload = buildComfyQueueDeletePayload({ promptId, clear: body.clear });

  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      return apiError(`ComfyUI queue delete failed: HTTP ${response.status}`, 502);
    }
    return apiJson({ ok: true });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'ComfyUI queue delete failed.', 502);
  }
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/comfyui/queue/delete');
}
