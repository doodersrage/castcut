import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { RelightUnavailableError } from '@/lib/edit/relight-server';
import { renderSketch } from '@/lib/edit/sketch-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';
import { isComfyFileRefused } from '@/lib/comfyui/file-read-server';
import { fetchFilmShotBytes } from '@/lib/video/shot-fetch';

export const runtime = 'nodejs';
export const maxDuration = 320;

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/still/sketch');
}

/** POST multipart { image (PNG), words, overStill ('true'), comfyUrl? } → { url }. */
async function handlePost(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return apiError('Expected a multipart form with the drawing.', 400);
  }
  const image = form.get('image');
  if (!(image instanceof Blob) || image.size === 0) return apiError('image is required.', 400);
  if (image.size > MAX_IMAGE_BYTES) return apiError('That drawing is too large.', 413);
  const words =
    typeof form.get('words') === 'string' ? String(form.get('words')).slice(0, 300) : '';
  const comfyUrl = form.get('comfyUrl');
  // The still drawn over: read as this user may have it (someone else's or a withheld one is not
  // found), so the result can be linked to it.
  const stillUrl =
    typeof form.get('stillUrl') === 'string'
      ? String(form.get('stillUrl')).trim().slice(0, 4000)
      : '';
  let source: Parameters<typeof renderSketch>[0]['source'];
  if (stillUrl) {
    try {
      const read = await fetchFilmShotBytes({
        url: stillUrl,
        userId: user?.id ?? null,
        requestOrigin: new URL(request.url).origin,
      });
      source = {
        ...{ url: stillUrl, bytes: new Uint8Array(read.buffer), readFrom: read.readFrom },
        owner: user?.id ?? null,
      };
    } catch (error) {
      if (isComfyFileRefused(error)) return apiError('Not found.', 404);
      // Read for its link only (an engine's address, gone from ComfyUI): drawn over unlinked,
      // and the result is then picture-checked itself before it leaves (tool-output-check.ts).
      source = undefined;
    }
  }
  try {
    const url = await renderSketch({
      ...(source ? { source } : {}),
      image: new Uint8Array(await image.arrayBuffer()),
      words,
      overStill: form.get('overStill') === 'true',
      comfyUrl:
        typeof comfyUrl === 'string' ? comfyUrl.trim().slice(0, 300) || undefined : undefined,
      signal: request.signal,
    });
    return apiJson({ url });
  } catch (error) {
    if (error instanceof RelightUnavailableError) return apiError(error.message, 409);
    return apiError(error instanceof Error ? error.message : 'Sketch failed.', 502);
  }
}

export const POST = stopsWithPage(handlePost);
