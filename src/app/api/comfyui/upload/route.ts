import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import { parseEngineUploadRequest } from '@/lib/engine/upload-parse';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { comfyReaderOf } from '@/lib/comfyui/file-read-server';
import {
  isMaskOriginalRefused,
  type MaskOriginalRefused,
} from '@/lib/comfyui/mask-original-server';
import { ADULT_REGISTER_UNREADABLE } from '@/lib/gallery/adult-check';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';

/**
 * The picture a page-made upload names as its source, read as this user may have it, for its link
 * (a Day crop or plate: adult/page-made-names.ts). A link only adds a hold — the upload gets its
 * own picture check either way (tool-output-check.ts) — so one that can't be read, or isn't this
 * user's, is left unlinked rather than refused.
 */
async function namedSourceOf(
  request: Request,
  sourceUrl: string | undefined
): Promise<{ url: string; bytes: Uint8Array; owner: string | null } | null> {
  const url = sourceUrl?.trim();
  if (!url || /^(?:blob|data):/i.test(url)) return null;
  try {
    const owner = isAuthEnabled() ? (resolveRequestUser(request)?.id ?? null) : null;
    const { fetchFilmShotBytes } = await import('@/lib/video/shot-fetch');
    const read = await fetchFilmShotBytes({
      url,
      userId: owner,
      requestOrigin: new URL(request.url).origin,
    });
    return { url, bytes: new Uint8Array(read.buffer), owner };
  } catch {
    return null;
  }
}

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/comfyui/upload');
}

export async function POST(request: Request) {
  try {
    const incoming = await parseEngineUploadRequest(request);
    const image = incoming.file;

    const runtime = stripEmptyComfyUiRuntime({
      apiUrl: incoming.comfyUrl,
    });

    let comfyUrl: string;
    try {
      comfyUrl = getComfyUiBaseUrl(runtime).replace(/\/+$/, '');
    } catch (error) {
      return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
    }

    const source =
      incoming.kind === 'mask' ? null : await namedSourceOf(request, incoming.sourceUrl);

    let uploaded;
    try {
      // Named by content: the same picture is not sent (or stored) twice.
      uploaded = await uploadComfyInputContent({
        baseUrl: comfyUrl,
        bytes: new Uint8Array(await image.arrayBuffer()),
        filename: image.name,
        mimeType: image.type,
        kind: incoming.kind,
        originalRef: incoming.originalRef,
        keepName: incoming.keepName,
        // Saved data points at these (clothing, Cast plates): the app keeps its own copy.
        keepCopy: true,
        // A mask's original is copied by ComfyUI: judged for this reader first.
        maskOriginalReader: comfyReaderOf(request),
      });
    } catch (error) {
      if (isMaskOriginalRefused(error)) return maskOriginalRefusal(error);
      if (typeof (error as { status?: unknown }).status === 'number') {
        return apiError((error as Error).message, 502);
      }
      throw error;
    }

    if (source) {
      const { linkToolOutput } = await import('@/lib/adult/tool-output-server');
      linkToolOutput(source.owner, { url: source.url, bytes: source.bytes }, [
        { filename: uploaded.name, subfolder: uploaded.subfolder, type: uploaded.type },
      ]);
    }

    return apiJson({
      name: uploaded.name,
      subfolder: uploaded.subfolder,
      type: uploaded.type,
      comfyUrl,
      reused: uploaded.reused,
      ...(uploaded.arrival ? { arrival: uploaded.arrival } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'ComfyUI upload failed.';
    const status = /required|must be|could not read|upload must|too large|25mb|invalid/i.test(
      message
    )
      ? 400
      : 502;
    return apiError(message, status);
  }
}

/** A mask's original that may not be copied: why, and that nothing was copied. */
function maskOriginalRefusal(error: MaskOriginalRefused): Response {
  switch (error.refusal) {
    case 'owner':
      return apiError('Not found.', 404);
    case 'invalid':
      return apiError('Invalid original picture.', 400);
    case 'unreadable':
      return apiError(
        `The mask can't be made right now: ${ADULT_REGISTER_UNREADABLE}. Nothing was copied.`,
        503
      );
    case 'waiting':
      return apiError(
        "This picture can't be used for a mask yet: it is waiting for the picture check. Nothing was copied.",
        409,
        { maskOriginal: 'waiting' }
      );
    default:
      return apiError(
        "This picture can't be used for a mask: the adult check hasn't passed it. Nothing was copied.",
        409,
        { maskOriginal: 'held' }
      );
  }
}
