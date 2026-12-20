import { appRelativePath } from '@/lib/server/url-safety';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { parseLlmRequestOptions, type LlmRequestBody } from '@/lib/llm/request-options';
import { serverPictureIo } from '@/lib/media/picture-io-server';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';
import { checkNotRun } from '@/lib/gallery/play-checks';
import { askSameRoom } from '@/lib/still/room-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/room-check');
}

/**
 * Same room? A take beside its scene's reference (still/room.ts; advisory). → { verdict }, or
 * { verdict: null, unchecked, detail? } when it couldn't look.
 */
async function handlePost(request: Request) {
  const body = (await request.json().catch(() => null)) as
    ({ imageUrl?: unknown; referenceUrl?: unknown } & LlmRequestBody) | null;
  const imageUrl = appRelativePath(body?.imageUrl);
  const referenceUrl = appRelativePath(body?.referenceUrl);
  if (!imageUrl || !referenceUrl)
    return apiError('Two of the app’s own picture paths are needed.', 400);
  // A ComfyUI file this account may not have is not there (file-read-server.ts).
  const unreadable = await refuseUnreadableComfyUrls(comfyReaderOf(request), [
    imageUrl,
    referenceUrl,
  ]);
  if (unreadable) return unreadable;
  const outcome = await askSameRoom({
    io: serverPictureIo({
      appOrigin: new URL(request.url).origin,
      // Kept pictures read as the caller's (the server's own fetch of them has no session).
      userId: isAuthEnabled() ? (resolveRequestUser(request)?.id ?? null) : null,
    }),
    referenceUrl,
    imageUrl,
    llm: parseLlmRequestOptions(body ?? {}),
  });
  // No verdict when it couldn't look: why instead (never read as the same room).
  return checkNotRun(outcome)
    ? apiJson({
        verdict: null,
        unchecked: outcome.unchecked,
        ...(outcome.detail ? { detail: outcome.detail } : {}),
      })
    : apiJson({ verdict: outcome });
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
