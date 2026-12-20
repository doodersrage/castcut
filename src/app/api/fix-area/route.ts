import { apiError, apiJson } from '@/lib/api/response';
import { cancelFixAreaJobs, queueFixAreaInComfy, readFixAreaJob } from '@/lib/edit/fix-area-server';
import { comfyJobFilterFor } from '@/lib/comfyui/file-access-server';
import {
  comfyReaderOf,
  isComfyFileRefused,
  refuseUnreadableComfyUrls,
} from '@/lib/comfyui/file-read-server';
import { isComfyGraphFileRefused } from '@/lib/comfyui/graph-file-access-server';
import { claimLiveClientId } from '@/lib/comfyui/live-client-owner-server';

export const runtime = 'nodejs';

/** Where one fix candidate is: `?promptId=…` (`&comfyUrl=…`). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const promptId = url.searchParams.get('promptId')?.trim();
  if (!promptId) return apiError('promptId is required.', 400);
  // Its owner's (an administrator: any), as /api/comfyui/status answers it.
  if (!comfyJobFilterFor(request)(promptId)) return apiError('Not found.', 404);
  try {
    return apiJson(
      await readFixAreaJob({
        promptId,
        comfyUrl: url.searchParams.get('comfyUrl')?.trim() || undefined,
      })
    );
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Fix status failed.', 502);
  }
}

/**
 * "Fix an area" (fix-area.ts): queue the masked candidates for a still, or `cancel` ones that
 * have not started. `available: false` + reason when the still can't be fixed this way.
 */
export async function POST(request: Request) {
  let body: {
    imageUrl?: string;
    graphUrl?: string;
    workflow?: unknown;
    mask?: string;
    text?: string;
    reference?: unknown;
    denoise?: unknown;
    seeds?: unknown;
    candidates?: unknown;
    comfyUrl?: string;
    clientId?: string;
    cancel?: unknown;
    mode?: unknown;
    faceUrl?: unknown;
    feather?: unknown;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('JSON body is required.', 400);
  }
  const comfyUrl = body.comfyUrl?.trim() || undefined;
  if (Array.isArray(body.cancel)) {
    // Only the caller's own jobs are cancelled (as /api/comfyui/cancel); others are left alone.
    const mine = comfyJobFilterFor(request);
    await cancelFixAreaJobs({
      promptIds: body.cancel.filter((id): id is string => typeof id === 'string' && mine(id)),
      comfyUrl,
    });
    return apiJson({ cancelled: true });
  }
  const imageUrl = body.imageUrl?.trim();
  if (!imageUrl || typeof body.mask !== 'string' || !body.mask) {
    return apiError('imageUrl and mask are required.', 400);
  }
  if (body.mask.length > 12_000_000) return apiError('The mask is too large.', 413);
  const reader = comfyReaderOf(request);
  // A live id is its first account's, as on /api/comfyui (live-client-owner-server.ts): another
  // account's would send these jobs' previews to that account's stream; the server's own ids are
  // no account's. With no id the fix uses the server's own (FIX_AREA_CLIENT_ID).
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  if (clientId && !claimLiveClientId(clientId, reader)) {
    return apiError('That live preview id belongs to another session.', 403);
  }
  // A still, graph or face picture this account may not have is not there (file-read-server.ts):
  // nothing is read or queued from it.
  const unreadable = await refuseUnreadableComfyUrls(
    reader,
    [imageUrl, body.graphUrl, typeof body.faceUrl === 'string' ? body.faceUrl : undefined],
    { anyFilename: true }
  );
  if (unreadable) return unreadable;
  try {
    return apiJson(
      await queueFixAreaInComfy({
        imageUrl,
        graphUrl: body.graphUrl?.trim() || undefined,
        workflow: body.workflow,
        mask: body.mask,
        text: typeof body.text === 'string' ? body.text : undefined,
        reference: body.reference,
        denoise: body.denoise,
        seeds: Array.isArray(body.seeds)
          ? body.seeds.filter((seed): seed is number => typeof seed === 'number')
          : undefined,
        candidates: typeof body.candidates === 'number' ? body.candidates : undefined,
        comfyUrl,
        clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
        mode: body.mode,
        faceUrl:
          typeof body.faceUrl === 'string' && body.faceUrl.trim() ? body.faceUrl.trim() : undefined,
        feather: body.feather,
        fileReader: reader,
      })
    );
  } catch (error) {
    // A file its graph loads that this account may not open is not there (as on /api/comfyui).
    if (isComfyGraphFileRefused(error)) return apiError('Not found.', 404);
    // The still or face picture refused for this account (someone else's, or withheld).
    if (isComfyFileRefused(error)) return apiError('Not found.', 404);
    const message = error instanceof Error ? error.message : 'Fix an area failed.';
    const status = /not allowed|Invalid URL|allowlist/i.test(message) ? 400 : 502;
    return apiError(message, status);
  }
}
