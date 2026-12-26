import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import {
  uploadComfyInputContent,
  type UploadedFile,
} from '@/lib/comfyui/comfy-input-upload-server';
import { parseEngineUploadRequest } from '@/lib/engine/upload-parse';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { comfyReaderOf } from '@/lib/comfyui/file-read-server';
import {
  isMaskOriginalRefused,
  type MaskOriginalRefused,
} from '@/lib/comfyui/mask-original-server';
import { ADULT_REGISTER_UNREADABLE } from '@/lib/gallery/adult-check';
import {
  linkNamedSources,
  namedSourceOf,
  namedSourceRefusal,
  type NamedSource,
} from '@/lib/adult/named-source-server';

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

    // A mask names its own source (its original, judged below).
    const sources: Exclude<NamedSource, { kind: 'refused' }>[] = [];
    if (incoming.kind !== 'mask') {
      for (const url of [incoming.sourceUrl, ...(incoming.moreSourceUrls ?? [])]) {
        const source = await namedSourceOf(request, url);
        if (source.kind === 'refused') return namedSourceRefusal(source.why);
        sources.push(source);
      }
    }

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
        // Saved data points at these (clothing, Cast plates): the app keeps its own copy.
        keepCopy: true,
        // A mask's original is copied by ComfyUI: judged for this reader first.
        maskOriginalReader: comfyReaderOf(request),
        madeFrom: {
          link: (file: UploadedFile) => {
            if (!linkNamedSources(sources, file)) throw new SourceNotTied();
          },
        },
      });
    } catch (error) {
      if (error instanceof SourceNotTied) return namedSourceRefusal('unchecked');
      if (isMaskOriginalRefused(error)) return maskOriginalRefusal(error);
      if (typeof (error as { status?: unknown }).status === 'number') {
        return apiError((error as Error).message, 502);
      }
      throw error;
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

/** What an upload was made from could not be recorded: it was not sent. */
class SourceNotTied extends Error {}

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
