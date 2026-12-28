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
import { stopsWithPage } from '@/lib/server/request-abort-server';
import { adultCheckRetry, type AdultCheckQuestion } from '@/lib/adult/adult-check-retry-server';
import type { AdultGateVisionResult } from '@/lib/adult/adult-appearance-gate-server';
import { canonicalServiceAddress } from '@/lib/server/url-safety';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { readPictureBytesNow } from '@/lib/adult/untraced-file-check-server';
import { olderPicturesLine } from '@/lib/adult/older-pictures-check-server';
import { frameReplyPasses } from '@/lib/adult/clip-frame-gate-server';
import { isOfSuggestiveScene } from '@/lib/adult/bare-reason-server';
import { gateFrameTimes } from '@/lib/adult/nudity-classifier-server';
import {
  ageUnsettled,
  bareAnswerStands,
  GATE_AGE_UNSETTLED_WHY,
  gateFileKey,
  gateKeptKey,
  jobIdsOfGateKey,
  judgeGateResult,
  judgeStillResult,
  refusedContents,
  unsettledContents,
  sceneMustStayClothed,
  serverGateAskForTests,
  stillWaitsWhy,
  writeGateVerdict,
  type GateAsked,
} from '@/lib/adult/server-verdict-server';

export const runtime = 'nodejs';

/** The kept copy a `/api/gallery/media/<id>` URL names, for this request's user (or null). */
function readHeldDurableStill(
  request: Request,
  durableUrl: string
): { buffer: Buffer; contentType: string; key: string } | null {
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
    return file
      ? {
          buffer: file.buffer,
          contentType: file.contentType,
          key: gateKeptKey(userId ?? '', entryId, index ?? 0),
        }
      : null;
  } catch {
    return null;
  }
}

/**
 * `{ llmFree, runGoing, olderPictures? }` (`olderPictures`: how far the check of the older pictures
 * has got, to show in the Gallery): nothing is running on the LLM now — the Gallery's re-check of held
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
  const olderPictures = olderPicturesLine();
  return apiJson({
    llmFree: getLlmInflightCount() === 0,
    runGoing,
    ...(olderPictures ? { olderPictures } : {}),
  });
}

/**
 * The key the server keeps its own verdict under for a picture it read itself by reference (P3):
 * a ComfyUI file on the server's own ComfyUI, or a kept Gallery copy. Null for one it can't stand
 * behind: bytes the page sent, or a ComfyUI address the page named that isn't the server's own.
 */
function verdictKeyFor(pictureUrl: string, userId: string | null): string | null {
  let url: URL;
  try {
    url = new URL(pictureUrl, 'http://castcut.local');
  } catch {
    return null;
  }
  if (url.pathname === '/api/comfyui/view') {
    const named = url.searchParams.get('comfyUrl')?.trim();
    if (named) {
      const own = canonicalServiceAddress(getComfyUiBaseUrl());
      if (!own || canonicalServiceAddress(named) !== own) return null;
    }
    return gateFileKey({
      filename: url.searchParams.get('filename') ?? '',
      subfolder: url.searchParams.get('subfolder') ?? '',
      type: url.searchParams.get('type')?.trim() || 'output',
    });
  }
  const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(url.pathname);
  if (!media?.[1]) return null;
  const rawIndex = Number(url.searchParams.get('index'));
  try {
    return gateKeptKey(
      userId ?? '',
      decodeURIComponent(media[1]),
      Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : 0
    );
  } catch {
    return null;
  }
}

const bytesOfDataUrl = (url: string): Buffer =>
  Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');

/** Keep the server's verdict on bytes it read: any answer it could use. Never throws. */
function keepVerdict(
  key: string | null,
  bytes: Buffer,
  state: 'clear' | 'withheld' | 'pending',
  asked: readonly GateAsked[],
  why: string
): void {
  const bare = bareAnswerStands({ state, why });
  if (!key || (state === 'pending' && !bare && !ageUnsettled({ state, why }))) return;
  try {
    // Withheld by what the server knows of the job, not by the page's word for its mood.
    const kept = bare && sceneMustStayClothed(jobIdsOfGateKey(key)) ? 'withheld' : state;
    writeGateVerdict(key, sha256Hex(bytes), kept, asked, why);
  } catch (error) {
    console.warn('[adult-check] the verdict was not kept:', error);
  }
}

/** A picture that waits, as a check that could not run says it to the page: with why. */
const itWaits = (why: string) => apiJson({ available: false, reply: null, why });

/**
 * The answer when these bytes already have a stored "no": it stands, so nobody is asked again and
 * the page can say so (`stands`). Null: none (or it can't be read; the ways out refuse then).
 */
function firstAnswerStands(bytes: Buffer): Response | null {
  try {
    const sha256 = sha256Hex(bytes);
    if (!refusedContents().has(sha256)) {
      return unsettledContents().has(sha256) ? itWaits(GATE_AGE_UNSETTLED_WHY) : null;
    }
    return apiJson({ available: true, reply: null, stands: true });
  } catch {
    return null;
  }
}

/**
 * The vision question through the server's own retry (adult-check-retry-server.ts, issue #276): a
 * call that fails (the model couldn't load) or that the page leaves is asked again in the
 * background with backoff, and the answer handed to the next ask. The page still gets no answer
 * for now, so the picture stays held.
 */
function askWithServerRetry(
  request: Request,
  question: AdultCheckQuestion,
  ask: () => Promise<AdultGateVisionResult>
): Promise<AdultGateVisionResult> {
  return adultCheckRetry().ask(question, ask, () => request.signal.aborted);
}

/**
 * The adult-appearance gate's vision question about one still (adult-appearance-gate.ts):
 * `{ available, why?, reply }`. `available` false: the LLM is off or no vision model is set up
 * or found (withheld, `why` says which). `reply` null with `available` true: the model gave no
 * readable answer (withheld). Always asked on the server's own LLM (LLM_API_BASE_URL, or the
 * built-in LLM): a provider, address, key or vision model in the body is ignored, so a held
 * picture's kept copy read here never goes to a provider the page names (2026-12-08).
 */
async function handlePost(request: Request) {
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
    /** The bytes the server read itself (never the page's `image`), and their verdict key. */
    let readBy: { key: string | null; bytes: Buffer } | null = null;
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
      const stands = firstAnswerStands(file.bytes);
      if (stands) return stands;
      const llm = serverOwnLlmOptions(parseLlmRequestOptions(body));
      const stub = serverGateAskForTests();
      const askFrame = (imageDataUrl: string) =>
        stub
          ? stub({ imageDataUrl, clothed: false })
          : askWithServerRetry(request, { imageDataUrl }, () =>
              askAdultAppearanceVision({ imageDataUrl, llm })
            );
      const key = verdictKeyFor(body.pictureUrl, userId);
      // A clip: the frames the server's own picture check scored highest decide (P3 ruling 3).
      // Frames the page chose are asked too when it names them: they can only add a hold.
      const isClip = await gateFrameTimes(file.bytes, []).then(
        found => found.motion,
        () => false
      );
      const serverFrames = isClip ? ((await readPictureBytesNow(file.bytes)).top ?? []) : [];
      let clip = isClip ? await askAboutClipFrames(file.bytes, serverFrames, askFrame) : null;
      if (clip) {
        const serverPass = clip.available && frameReplyPasses(clip.reply);
        const pageFrames = Array.isArray(body.frames) ? body.frames : [];
        const pageClip =
          pageFrames.length > 0 ? await askAboutClipFrames(file.bytes, pageFrames, askFrame) : null;
        const pagePass = !pageClip || (pageClip.available && frameReplyPasses(pageClip.reply));
        if (serverPass && pagePass) {
          keepVerdict(key, file.bytes, 'clear', ['frames'], 'the adult check passed its frames');
        } else {
          const failed = !serverPass ? clip : pageClip!;
          const judged = judgeGateResult(failed, { bare: false });
          if (judged.state === 'withheld') {
            keepVerdict(key, file.bytes, 'withheld', ['frames'], judged.why);
          }
          clip = failed;
        }
        return apiJson({
          available: clip.available,
          ...(clip.why ? { why: clip.why } : {}),
          reply: clip.reply,
          model: clip.model,
          frames: true,
        });
      }
      body.image = file.bytes.toString('base64');
      readBy = { key: verdictKeyFor(body.pictureUrl, userId), bytes: file.bytes };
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
        const stands = firstAnswerStands(kept.buffer);
        if (stands) return stands;
        body.image = kept.buffer.toString('base64');
        body.mimeType = kept.contentType;
        readBy = { key: kept.key, bytes: kept.buffer };
      }
    }
    if (!body.image?.trim()) {
      return apiError('Image data is required.', 400);
    }
    if (body.image.length > 12_000_000) {
      return apiError('Image payload is too large.', 400);
    }
    const owners = [(isAuthEnabled() ? resolveRequestUser(request)?.id : null) ?? '', ''];
    // By the server's own record too, whoever asks: a page's word only makes it stricter.
    const ofSuggestive = [body.pictureUrl, body.durableUrl].some(
      url => typeof url === 'string' && isOfSuggestiveScene({ url }, owners)
    );
    const clothed = body.clothed === true || ofSuggestive;
    const question = {
      imageDataUrl: normalizeImageDataUrl(body.image.trim(), body.mimeType),
      clothed,
      anatomy: clothed ? null : normalizeAnatomyAsk(body.anatomy),
      // Only a ComfyUI view path (the pose reader resolves it against the configured ComfyUI).
      ...(typeof body.comfyImageUrl === 'string' &&
      body.comfyImageUrl.startsWith('/api/comfyui/view?')
        ? { comfyImageUrl: body.comfyImageUrl.slice(0, 600) }
        : {}),
    };
    const llm = serverOwnLlmOptions(parseLlmRequestOptions(body));
    const stub = serverGateAskForTests();
    const result = stub
      ? await stub({ imageDataUrl: question.imageDataUrl, clothed: question.clothed })
      : await askWithServerRetry(request, question, () =>
          askAdultAppearanceVision({ ...question, llm })
        );
    // The server decides on bytes it read itself (P3): the age question always, the bare-skin
    // question when it was asked. The page's own decision (its flags, its anatomy answer) can
    // only keep the picture held on its side; nothing it sent is kept as a verdict.
    const bytes = readBy?.bytes ?? bytesOfDataUrl(question.imageDataUrl);
    const judged = await judgeStillResult({
      result,
      bare: question.clothed,
      sha256: sha256Hex(bytes),
      askAge: async () =>
        stub
          ? stub({ imageDataUrl: question.imageDataUrl, clothed: false })
          : askWithServerRetry(request, { imageDataUrl: question.imageDataUrl }, () =>
              askAdultAppearanceVision({ imageDataUrl: question.imageDataUrl, llm })
            ),
    });
    if (readBy) {
      keepVerdict(
        readBy.key,
        readBy.bytes,
        judged.state,
        question.clothed ? ['age', 'bare'] : ['age'],
        judged.why
      );
    }
    const waits = stillWaitsWhy(result, judged, sha256Hex(bytes));
    if (waits) return itWaits(waits);
    return apiJson({
      available: result.available,
      ...(result.why ? { why: result.why } : {}),
      reply: result.reply,
      model: result.model,
      ...(ofSuggestive ? { clothed: true } : {}),
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Adult check failed.', 500);
  }
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
