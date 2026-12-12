import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { countDuoStillInComfy } from '@/lib/checks/duo-still-check-server';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/duo-still-check');
}

/**
 * Count faces, hands, bodies and limbs on a two-person intimate still (duo-still-check.ts).
 * Returns `available: false` with a reason when ComfyUI lacks a node or model, so the Two takes
 * ordering can switch itself off.
 */
async function handlePost(request: Request) {
  let body: { imageUrl?: string; comfyUrl?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('JSON body is required.', 400);
  }
  const imageUrl = body.imageUrl?.trim();
  if (!imageUrl) {
    return apiError('imageUrl is required.', 400);
  }
  // A picture this account may not have is not there (file-read-server.ts): nothing is run.
  const unreadable = await refuseUnreadableComfyUrls(comfyReaderOf(request), [imageUrl], {
    anyFilename: true,
  });
  if (unreadable) return unreadable;
  try {
    const result = await countDuoStillInComfy({
      imageUrl,
      comfyUrl: body.comfyUrl,
      signal: request.signal,
    });
    return apiJson(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Duo still check failed.';
    const status = /not allowed|Invalid URL|allowlist/i.test(message) ? 400 : 502;
    return apiError(message, status);
  }
}

export const POST = stopsWithPage(handlePost);
