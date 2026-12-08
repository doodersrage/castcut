import { apiError, apiJson } from '@/lib/api/response';
import { getLlmInflightCount } from '@/lib/llm/backpressure';
import { freshRunLeaseCount } from '@/lib/sqlite/scene-run-leases';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { askAdultAppearanceVision } from '@/lib/adult/adult-appearance-gate-server';
import { normalizeAnatomyAsk } from '@/lib/adult/anatomy-check';
import { parseLlmRequestOptions, serverOwnLlmOptions } from '@/lib/llm/request-options';
import { normalizeImageDataUrl } from '@/lib/specialized/image-prompt-generator';
import { isPictureRef, readPictureRef } from '@/lib/adult/picture-ref-server';
import { askAboutClipFrames } from '@/lib/adult/clip-frame-gate-server';
import { recordRouteAgeCheck } from '@/lib/adult/adult-check-route-server';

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
 * `{ llmFree, runGoing }`: nothing is running on the LLM now — the Gallery's re-check of held
 * pictures (gallery/adult-recheck.ts) only asks then; and whether a Scene run renders anywhere
 * (a page's or the server's, a fresh lease) — imported pictures' checks wait for it to end.
 */
export async function GET() {
  let runGoing = false;
  try {
    runGoing = freshRunLeaseCount() > 0;
  } catch {
    // No studio database (sign-in or storage off): only this page's run counts.
  }
  return apiJson({ llmFree: getLlmInflightCount() === 0, runGoing });
}

/**
 * The adult-appearance gate's vision question about one still (adult-appearance-gate.ts):
 * `{ available, why?, reply }`. `available` false: the LLM is off or no vision model is set up
 * or found (withheld, `why` says which). `reply` null with `available` true: the model gave no
 * readable answer (withheld). Always asked on the server's own LLM (LLM_API_BASE_URL, or the
 * built-in LLM): a provider, address, key or vision model in the body is ignored, so a held
 * picture's kept copy read here never goes to a provider the page names (2026-12-08).
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      image?: string;
      mimeType?: string;
      llmTemperature?: number;
      allowTemplateFallback?: boolean;
      /** Only `false` is read (nothing is asked); never a provider, key or model (see above). */
      llmEnabled?: boolean;
      /** A kept Gallery copy (/api/gallery/media/<id>?variant=…&index=…), read on the server. */
      durableUrl?: string;
      /** A clothed-mood still (Day Suggestive): also ask the bare-skin question. */
      clothed?: boolean;
      /** A nude still: also ask the anatomy question (`{ cast }`, anatomy-check.ts). */
      anatomy?: unknown;
      /** The still as a ComfyUI view URL: the anatomy crop check reads its pose there. */
      comfyImageUrl?: string;
      comfyUrl?: string;
      /**
       * The picture by reference (a ComfyUI view path or a kept Gallery copy), read here: a clip
       * is checked on its frames (`frames`, seconds — the picture check's highest-scoring ones).
       */
      pictureUrl?: string;
      frames?: unknown;
    };
    // A kept copy is a picture by reference too: the server reads it, and records what it found.
    if (!body.image?.trim() && !body.pictureUrl && isPictureRef(body.durableUrl)) {
      body.pictureUrl = body.durableUrl;
    }
    /** Read by the server itself: the result is recorded for its content (adult-check-record.ts). */
    let byRef: { ref: string; sha256: string; userId: string | null } | null = null;
    const pageLlmOff = body.llmEnabled === false;
    if (!body.image?.trim() && isPictureRef(body.pictureUrl)) {
      let userId: string | null = null;
      if (isAuthEnabled()) {
        const user = resolveRequestUser(request);
        if (!user?.enabled) return apiError('Sign in required.', 401);
        userId = user.id;
      }
      const file = await readPictureRef(body.pictureUrl, userId);
      if (!file.ok) {
        // Not readable now: no answer (held, looked at again later).
        return apiJson({ available: true, reply: null, why: `the picture is ${file.error}` });
      }
      byRef = { ref: body.pictureUrl, sha256: file.sha256, userId };
      // The page's LLM is off: nothing asked here — queued for the server's own check instead
      // (the page-LLM-off gap: before, such a picture was never checked at all).
      if (pageLlmOff) {
        const record = recordRouteAgeCheck({ ...byRef, vision: null, pageLlmOff: true });
        return apiJson({
          available: false,
          why: 'the LLM is off',
          reply: null,
          ...(record ? { record } : {}),
        });
      }
      const llm = serverOwnLlmOptions(parseLlmRequestOptions(body));
      const clip = await askAboutClipFrames(file.bytes, body.frames, imageDataUrl =>
        askAdultAppearanceVision({ imageDataUrl, llm })
      );
      if (clip) {
        const record = recordRouteAgeCheck({ ...byRef, vision: clip });
        return apiJson({
          available: clip.available,
          ...(clip.why ? { why: clip.why } : {}),
          reply: clip.reply,
          model: clip.model,
          frames: true,
          ...(record ? { record } : {}),
        });
      }
      body.image = file.bytes.toString('base64');
      const head = file.bytes.subarray(0, 12).toString('latin1');
      body.mimeType = head.startsWith('\x89PNG')
        ? 'image/png'
        : head.startsWith('\xff\xd8')
          ? 'image/jpeg'
          : head.slice(8, 12) === 'WEBP'
            ? 'image/webp'
            : (body.mimeType ?? 'image/png');
    }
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
      llm: serverOwnLlmOptions(parseLlmRequestOptions(body)),
      clothed: body.clothed === true,
      anatomy: body.clothed === true ? null : normalizeAnatomyAsk(body.anatomy),
      // Only a ComfyUI view path (the pose reader resolves it against the configured ComfyUI).
      ...(typeof body.comfyImageUrl === 'string' &&
      body.comfyImageUrl.startsWith('/api/comfyui/view?')
        ? { comfyImageUrl: body.comfyImageUrl.slice(0, 600) }
        : {}),
    });
    // The server's own record of this content decides its holds; the page shows the answer.
    const record = byRef ? recordRouteAgeCheck({ ...byRef, vision: result }) : null;
    return apiJson({
      available: result.available,
      ...(result.why ? { why: result.why } : {}),
      reply: result.reply,
      model: result.model,
      ...(record ? { record } : {}),
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Adult check failed.', 500);
  }
}
