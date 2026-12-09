import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { honoursTargetedInterrupt, readComfyVersion } from '@/lib/comfyui/targeted-interrupt';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: { comfyUrl?: string; promptId?: string } = {};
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

  const promptId = body.promptId?.trim();
  const interruptUrl = `${baseUrl.replace(/\/+$/, '')}/interrupt`;

  // One prompt by its id: only on a ComfyUI that honours `prompt_id` (v0.3.57+). An older or
  // unknown one would stop whatever is running, so nothing is sent, and the reply says so.
  if (promptId) {
    const version = await readComfyVersion(baseUrl);
    if (!honoursTargetedInterrupt(version)) {
      console.info(
        `[comfyui] ${promptId} not interrupted: this ComfyUI (${version ?? 'version unknown'}) ` +
          'would stop whatever is running on /interrupt, not only this prompt.'
      );
      return apiJson({ ok: true, leftRunning: true });
    }
  }

  try {
    const response = await fetch(interruptUrl, {
      method: 'POST',
      ...(promptId
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt_id: promptId }),
          }
        : {}),
    });
    if (!response.ok) {
      return apiError(`ComfyUI interrupt failed: HTTP ${response.status}`, 502);
    }
    return apiJson({ ok: true });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'ComfyUI interrupt failed.', 502);
  }
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/comfyui/interrupt');
}
