import { apiError, apiJson } from '@/lib/api/response';
import { getLlmInflightCount } from '@/lib/llm/backpressure';
import { freshRunLeaseCount } from '@/lib/sqlite/scene-run-leases';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { askAdultAppearanceVision } from '@/lib/adult/adult-appearance-gate-server';
import { normalizeAnatomyAsk } from '@/lib/adult/anatomy-check';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { normalizeImageDataUrl } from '@/lib/specialized/image-prompt-generator';
import { isPictureRef, readPictureRef } from '@/lib/adult/picture-ref-server';
import { askAboutClipFrames, frameReplyPasses } from '@/lib/adult/clip-frame-gate-server';
import { decideAdultGate, type AdultGateReply } from '@/lib/adult/adult-appearance-gate';
import {
  explicitCheckForClip,
  explicitCheckForStill,
  explicitStoreSteps,
} from '@/lib/adult/explicit-check-server';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import { ADULT_WORDS_MAX_CHARS } from '@/lib/adult/adult-check-needed';

/** The age read as the administrator's list notes it (adult-check age of a held picture). */
function ageRead(
  available: boolean,
  passes: boolean,
  reply: unknown
): 'passed' | 'failed' | 'unknown' {
  if (!available || !reply) return 'unknown';
  return passes ? 'passed' : 'failed';
}

/**
 * The words that made the picture, as the page sends them (capped): adult ones ask the explicit
 * question whatever the picture check reads — they can only add an ask, never take one away.
 */
function explicitWordsOf(body: { prompt?: unknown; graphText?: unknown }): {
  prompt?: string;
  graphText?: string;
} {
  const text = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value.slice(0, ADULT_WORDS_MAX_CHARS) : undefined;
  const prompt = text(body.prompt);
  const graphText = text(body.graphText);
  return { ...(prompt ? { prompt } : {}), ...(graphText ? { graphText } : {}) };
}

/** A job id the page names for the administrator's list (a label only — never trusted for a hold). */
function promptIdLabel(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^[\w.:-]{1,200}$/.test(raw.trim()) ? raw.trim() : undefined;
}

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
      /**
       * The picture by reference (a ComfyUI view path or a kept Gallery copy), read here: a clip
       * is checked on its frames (`frames`, seconds — the picture check's highest-scoring ones).
       */
      pictureUrl?: string;
      frames?: unknown;
      /**
       * The still's app address, beside its inline bytes: with adult content off, the explicit
       * check (explicit-check.ts) reads the picture there itself, so the hold is on the file's own
       * content. Ignored with adult content on.
       */
      ref?: string;
      /** The job id, as a label on the administrator's list. */
      promptId?: string;
      /**
       * The prompt that made the picture, and its graph's text inputs (adultGraphText): with adult
       * content off, adult words ask the explicit question even when the picture check reads it
       * clean. Ignored with adult content on.
       */
      prompt?: string;
      graphText?: string;
    };
    // Adult content off: the explicit check runs here, on the server's own setting and picture check.
    const explicitOn = !isNsfwGeneratorEnabledServer();
    let requestUserId: string | null = null;
    if (explicitOn && isAuthEnabled()) {
      const user = resolveRequestUser(request);
      if (!user?.enabled) return apiError('Sign in required.', 401);
      requestUserId = user.id;
    }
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
      const llm = parseLlmRequestOptions(body);
      const clip = await askAboutClipFrames(file.bytes, body.frames, imageDataUrl =>
        askAdultAppearanceVision({ imageDataUrl, llm })
      );
      if (clip) {
        const explicit = explicitOn
          ? await explicitCheckForClip(
              { bytes: file.bytes, frames: body.frames, llm, ...explicitWordsOf(body) },
              await explicitStoreSteps({
                owner: userId,
                ref: body.pictureUrl,
                promptId: promptIdLabel(body.promptId),
                age: ageRead(clip.available, frameReplyPasses(clip.reply), clip.reply),
              })
            )
          : null;
        return apiJson({
          ...(explicit ? { explicit } : {}),
          available: clip.available,
          ...(clip.why ? { why: clip.why } : {}),
          reply: clip.reply,
          model: clip.model,
          frames: true,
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
      llm: parseLlmRequestOptions(body),
      clothed: body.clothed === true,
      anatomy: body.clothed === true ? null : normalizeAnatomyAsk(body.anatomy),
      // Only a ComfyUI view path (the pose reader resolves it against the configured ComfyUI).
      ...(typeof body.comfyImageUrl === 'string' &&
      body.comfyImageUrl.startsWith('/api/comfyui/view?')
        ? { comfyImageUrl: body.comfyImageUrl.slice(0, 600) }
        : {}),
    });
    let explicit = null;
    if (explicitOn) {
      // The file's own bytes when the page named it (the hold is then on its content), else what
      // was sent.
      let bytes: Uint8Array = Buffer.from(body.image.trim().replace(/^data:[^,]*,/, ''), 'base64');
      let ref: string | undefined;
      const named = isPictureRef(body.ref)
        ? body.ref
        : isPictureRef(body.pictureUrl)
          ? body.pictureUrl
          : null;
      if (named) {
        const file = await readPictureRef(named, requestUserId);
        if (file.ok) bytes = file.bytes;
        ref = named;
      } else if (typeof body.durableUrl === 'string' && isPictureRef(body.durableUrl)) {
        ref = body.durableUrl;
      }
      const reply: AdultGateReply | null = result.reply;
      const passes =
        reply !== null &&
        decideAdultGate({
          visionAvailable: true,
          reply,
          strongTake: true,
          clothed: body.clothed === true,
        }).verdict === 'pass';
      explicit = await explicitCheckForStill(
        { bytes, llm: parseLlmRequestOptions(body), ...explicitWordsOf(body) },
        await explicitStoreSteps({
          owner: requestUserId,
          ...(ref ? { ref } : {}),
          promptId: promptIdLabel(body.promptId),
          age: ageRead(result.available, passes, reply),
        })
      );
    }
    return apiJson({
      available: result.available,
      ...(result.why ? { why: result.why } : {}),
      reply: result.reply,
      model: result.model,
      ...(explicit ? { explicit } : {}),
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Adult check failed.', 500);
  }
}
