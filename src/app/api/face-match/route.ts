import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { FaceMatchNoFaceError, measureFaceMatchInComfy } from '@/lib/face/match-server';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/face-match');
}

/**
 * Face-recognition similarity between a reference image and a finished still (ComfyUI
 * FaceAnalysis). `available: false` + reason when the node pack is missing.
 */
async function handlePost(request: Request) {
  let body: { referenceUrl?: string; imageUrl?: string; comfyUrl?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('JSON body is required.', 400);
  }
  const referenceUrl = body.referenceUrl?.trim();
  const imageUrl = body.imageUrl?.trim();
  if (!referenceUrl || !imageUrl) {
    return apiError('referenceUrl and imageUrl are required.', 400);
  }
  // A picture this account may not have is not there (file-read-server.ts): nothing is run.
  const unreadable = await refuseUnreadableComfyUrls(
    comfyReaderOf(request),
    [referenceUrl, imageUrl],
    {
      anyFilename: true,
    }
  );
  if (unreadable) return unreadable;
  try {
    return apiJson(
      await measureFaceMatchInComfy({
        referenceUrl,
        imageUrl,
        comfyUrl: body.comfyUrl,
        signal: request.signal,
      })
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Face match failed.';
    // No detectable face (node error on the reference, sentinel distance on the still) —
    // the client treats 422 as "skip".
    const status =
      error instanceof FaceMatchNoFaceError
        ? 422
        : /not allowed|Invalid URL|allowlist/i.test(message)
          ? 400
          : /failed in ComfyUI/i.test(message)
            ? 422
            : 502;
    return apiError(message, status);
  }
}

export const POST = stopsWithPage(handlePost);
