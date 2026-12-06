import { apiError, apiJson } from '@/lib/api/response';
import { getLlmInflightCount } from '@/lib/llm/backpressure';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { askAdultAppearanceVision } from '@/lib/adult/adult-appearance-gate-server';
import { normalizeAnatomyAsk } from '@/lib/adult/anatomy-check';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { normalizeImageDataUrl } from '@/lib/specialized/image-prompt-generator';

export const runtime = 'nodejs';

/** The kept copy a `/api/gallery/media/<id>` URL names, for this request's user (or null). */
function readHeldDurableStill(
  request: Request,
  durableUrl: string
): { buffer: Buffer; contentType: string } | null {
  if (!isServerStorageEnabled()) return null;
  const match = /\/api\/gallery\/media\/([^/?#]+)(?:\?([^#]*))?$/.exec(durableUrl.trim());
  if (!match) return null;
  let userId: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled) return null;
    userId = user.id;
  }
  const params = new URLSearchParams(match[2] ?? '');
  const rawIndex = Number(params.get('index'));
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
  try {
    const entryId = decodeURIComponent(match[1]!);
    const file =
      readGalleryMediaVariant({ userId, entryId, index, variant: 'original' }) ??
      readGalleryMediaVariant({ userId, entryId, index, variant: 'thumb' });
    return file ? { buffer: file.buffer, contentType: file.contentType } : null;
  } catch {
    return null;
  }
}

/**
 * `{ llmFree }`: nothing is running on the LLM now — the Gallery's re-check of held pictures
 * (gallery/adult-recheck.ts) only asks then.
 */
export async function GET() {
  return apiJson({ llmFree: getLlmInflightCount() === 0 });
}

/**
 * The adult-appearance gate's vision question about one still (adult-appearance-gate.ts):
 * `{ available, why?, reply }`. `available` false: the LLM is off or no vision model is set up
 * or found (withheld, `why` says which). `reply` null with `available` true: the model gave no
 * readable answer (withheld).
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      image?: string;
      mimeType?: string;
      llmTemperature?: number;
      allowTemplateFallback?: boolean;
      llmModel?: string;
      llmVisionModel?: string;
      llmEnabled?: boolean;
      llmProvider?: string;
      llmApiKey?: string;
      /** A kept Gallery copy (/api/gallery/media/<id>?variant=…&index=…), read on the server. */
      durableUrl?: string;
      /** A clothed-mood still (Day Suggestive): also ask the bare-skin question. */
      clothed?: boolean;
      /** A nude still: also ask the anatomy question (`{ cast }`, anatomy-check.ts). */
      anatomy?: unknown;
      /** The still as a ComfyUI view URL: the anatomy crop check reads its pose there. */
      comfyImageUrl?: string;
      comfyUrl?: string;
    };
    // A held picture's kept copy (not served while it is held): read here.
    if (!body.image?.trim() && typeof body.durableUrl === 'string') {
      const kept = readHeldDurableStill(request, body.durableUrl);
      if (kept) {
        body.image = kept.buffer.toString('base64');
        body.mimeType = kept.contentType;
      }
    }
    if (!body.image?.trim()) {
      return apiError('Image data is required.', 400);
    }
    if (body.image.length > 12_000_000) {
      return apiError('Image payload is too large.', 400);
    }
    const result = await askAdultAppearanceVision({
      imageDataUrl: normalizeImageDataUrl(body.image.trim(), body.mimeType),
      llm: parseLlmRequestOptions(body),
      clothed: body.clothed === true,
      anatomy: body.clothed === true ? null : normalizeAnatomyAsk(body.anatomy),
      // Only a ComfyUI view path (the pose reader resolves it against the configured ComfyUI).
      ...(typeof body.comfyImageUrl === 'string' &&
      body.comfyImageUrl.startsWith('/api/comfyui/view?')
        ? { comfyImageUrl: body.comfyImageUrl.slice(0, 600) }
        : {}),
    });
    return apiJson({
      available: result.available,
      ...(result.why ? { why: result.why } : {}),
      reply: result.reply,
      model: result.model,
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Adult check failed.', 500);
  }
}
