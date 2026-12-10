import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { apiError, apiMethodNotAllowed } from '@/lib/api/response';
import {
  galleryProxyEncodeTier,
  calculateDynamicQuality,
  contentTypeForViewBytes,
  isAnimatedImageBytes,
  isHtmlVideoContentType,
  resolveComfyOutputMediaKind,
  shouldSkipGalleryThumbProxy,
} from '@/lib/comfyui/outputs';
// turbopackIgnore: true
import {
  buildViewCacheKey,
  contentTypeForViewFormat,
  negotiateViewFormat,
  readViewCache,
  writeViewCache,
  type ViewCacheFormat,
} from '@/lib/comfyui/view-cache';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';
import {
  keepComfyInputCopy,
  readComfyInputCopy,
  uploadComfyInputCopy,
} from '@/lib/comfyui/input-store-server';
import { NextResponse } from 'next/server';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  adultFileChecksActive,
  adultFileVerdict,
  lastModifiedMs,
  resolveMissingSealOnRead,
  sha256Hex,
} from '@/lib/gallery/adult-seal-server';
import { resolveComfyFileAccess } from '@/lib/comfyui/file-access-server';
import {
  ensureUntracedFileCheck,
  keepableBytes,
  UntracedHoldFailed,
} from '@/lib/adult/untraced-file-check-server';
import { pictureCacheControl } from '@/lib/media/picture-cache-control';

export const runtime = 'nodejs';

/** The signed-in user asking (null with sign-in off: the local user). */
function resolveViewUserId(request: Request): string | null {
  if (!isAuthEnabled()) return null;
  const user = resolveRequestUser(request);
  return user?.enabled ? user.id : null;
}

/** ComfyUI's file, whole (an untraced file's picture check, when the reader has no bytes). */
async function fetchWholeView(viewUrl: string): Promise<Uint8Array> {
  const response = await fetch(viewUrl, {
    signal: AbortSignal.timeout(60_000),
    redirect: 'manual',
  });
  if (!response.ok) throw new Error(`ComfyUI view returned HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Pictures and clips: what the picture check can read (not audio, not a mesh). */
function pictureCheckApplies(filename: string, contentType?: string | null): boolean {
  if (contentType?.startsWith('audio/') || contentType?.startsWith('model/')) return false;
  const kind = resolveComfyOutputMediaKind({
    filename,
    ...(contentType ? { format: contentType } : {}),
  });
  return kind === 'image' || kind === 'video';
}

/**
 * The hash of a file a range request reads (a video being scrubbed), without fetching it whole on
 * every seek: kept per file, its modified time and size (what ComfyUI's range answer says).
 */
const rangeHashes = new Map<string, string>();
const RANGE_HASHES_MAX = 500;

async function rangeContentSha(viewUrl: string, rangeResponse: Response): Promise<string | null> {
  const total = rangeResponse.headers.get('content-range')?.split('/')[1] ?? '';
  const memoKey = `${viewUrl}|${rangeResponse.headers.get('last-modified') ?? ''}|${total}`;
  const known = rangeHashes.get(memoKey);
  if (known) return known;
  try {
    const whole = await fetch(viewUrl, { signal: AbortSignal.timeout(60_000), redirect: 'manual' });
    if (!whole.ok) return null;
    const sha = sha256Hex(new Uint8Array(await whole.arrayBuffer()));
    if (rangeHashes.size >= RANGE_HASHES_MAX) rangeHashes.clear();
    rangeHashes.set(memoKey, sha);
    return sha;
  } catch {
    return null;
  }
}

function parseThumbWidth(raw: string | null): number | null {
  if (!raw?.trim()) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.min(Math.floor(value), 2048);
}

async function encodeThumb(
  buffer: Buffer,
  thumbWidth: number,
  format: ViewCacheFormat
): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const tier = galleryProxyEncodeTier(thumbWidth);
  const dynamicQuality = calculateDynamicQuality(buffer, thumbWidth, format, tier);

  const pipeline = sharp(buffer).rotate().resize({
    width: thumbWidth,
    height: thumbWidth,
    fit: 'inside',
    withoutEnlargement: true,
  });

  if (format === 'avif') {
    return pipeline.avif({ quality: dynamicQuality }).toBuffer();
  }
  if (format === 'webp') {
    return pipeline.webp({ quality: dynamicQuality }).toBuffer();
  }
  return pipeline.jpeg({ quality: dynamicQuality, mozjpeg: true }).toBuffer();
}

let untracedCheckErrors = 0;

/** Never silent: the first failure, then every 100th, with how many so far. */
function logUntracedCheckError(error: unknown): void {
  untracedCheckErrors += 1;
  if (untracedCheckErrors === 1 || untracedCheckErrors % 100 === 0) {
    console.error(
      `[file-owner] an untraced file's check could not start: ${error instanceof Error ? error.message : String(error)} — ${untracedCheckErrors} so far`
    );
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  let filename: string;
  let subfolder: string;
  let type: 'output' | 'input' | 'temp';
  try {
    filename = sanitizeComfyViewFilename(searchParams.get('filename') ?? '');
    subfolder = sanitizeComfyViewSubfolder(searchParams.get('subfolder') ?? '');
    type = normalizeComfyViewType(searchParams.get('type')?.trim() || 'output');
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid view parameters.', 400);
  }

  const thumbWidth = parseThumbWidth(searchParams.get('w'));

  const runtime = stripEmptyComfyUiRuntime({
    apiUrl: searchParams.get('comfyUrl') ?? undefined,
  });

  let comfyUrl: string;
  try {
    comfyUrl = getComfyUiBaseUrl(runtime);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }

  const format = negotiateViewFormat(request.headers.get('accept'));

  // The owner rule (2026-12-08, file-access-server.ts): a file someone else owns, or one no one
  // could be traced to, is "not found" for any signed-in user but its owner (an untraced file's:
  // the install's administrator) — with the adult gate on or off.
  const fileRef = { filename, subfolder, type };
  const access = await resolveComfyFileAccess(request, fileRef, { comfyUrl });
  if (!access.allowed) return apiError('Not found.', 404);
  const wholeViewUrl = () => {
    const url = new URL(`${comfyUrl}/view`);
    url.searchParams.set('filename', filename);
    url.searchParams.set('subfolder', subfolder);
    url.searchParams.set('type', type);
    return url.toString();
  };
  /**
   * An untraced file, opened: held from now until its picture check (untraced-file-check-server.ts)
   * — its owner still sees it, as a pending Gallery take's owner does. 'pending' / 'withheld' /
   * 'clear', or null when the rule doesn't apply (traced, audio, no hash).
   */
  const untracedCheck = (sha256: string | null, contentType: string | null, bytes?: Uint8Array) => {
    if (!access.untraced || !sha256 || !pictureCheckApplies(filename, contentType)) return null;
    try {
      const kept = bytes ? keepableBytes(bytes) : null;
      return ensureUntracedFileCheck({
        file: fileRef,
        sha256,
        mime: contentType || 'image/png',
        load: kept ? async () => kept : () => fetchWholeView(wholeViewUrl()),
      });
    } catch (error) {
      // Its hold couldn't be written, or its check couldn't start: not shown until it can be
      // (503). The hold's own failure is logged where it happened; anything else is logged here.
      if (!(error instanceof UntracedHoldFailed)) logUntracedCheckError(error);
      return 'unheld' as const;
    }
  };
  const unheld = () =>
    apiError(
      "This file can't be shown right now: its adult check could not be started or recorded. Try again later; the server log says why.",
      503
    );

  // The adult check (2026-12-06): a withheld file — by its name's mark when the bytes are the
  // ones marked, or by content under any name, inherited marks too — goes to nobody; a held one
  // (pending, a legacy 'unchecked') to its owner only. A file whose bytes don't match the mark
  // recorded for its name is a new picture: that mark does not apply (adult-seal.ts).
  const userId = resolveViewUserId(request);
  const adultActive = adultFileChecksActive();
  // Whose the file is, when the adult record can't be read: with sign-in off, the one local
  // user's; with sign-in on, not known (refused to everyone until it can be read).
  const ownedBy = isAuthEnabled() ? {} : { ownedBy: null };
  // Asked again after an untraced file's hold is written (it may be the first record kept).
  const adultVerdict = (sha256: string | null) =>
    adultActive || adultFileChecksActive()
      ? adultFileVerdict(userId, { file: fileRef, sha256, ...ownedBy })
      : { verdict: 'serve' as const, marked: false };
  const adultRefused = () => apiError('Not found.', 404);
  // Sign-in on: every answer is per account, so no browser keeps a copy (picture-cache-control.ts).
  const perAccount = isAuthEnabled();
  const cacheControl = (marked: boolean, shared: string) =>
    pictureCacheControl({ perAccount, marked, shared });

  // Range requests (video seeking/scrubbing) bypass the thumbnail cache and
  // are proxied straight through so the browser can stream/seek video.
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const rangeViewUrl = new URL(`${comfyUrl}/view`);
    rangeViewUrl.searchParams.set('filename', filename);
    rangeViewUrl.searchParams.set('subfolder', subfolder);
    rangeViewUrl.searchParams.set('type', type);

    try {
      const rangeResponse = await fetch(rangeViewUrl.toString(), {
        signal: AbortSignal.timeout(15000),
        redirect: 'manual',
        headers: { range: rangeHeader },
      });

      if (!rangeResponse.ok && rangeResponse.status !== 206) {
        return apiError(`ComfyUI view returned HTTP ${rangeResponse.status}`, 502);
      }
      const rangeSha =
        adultActive || access.untraced
          ? await rangeContentSha(rangeViewUrl.toString(), rangeResponse)
          : null;
      if (
        untracedCheck(rangeSha, rangeResponse.headers.get('content-type') || 'video/mp4') ===
        'unheld'
      ) {
        await rangeResponse.body?.cancel().catch(() => {});
        return unheld();
      }
      const rangeAdult = adultVerdict(rangeSha);
      if (rangeAdult.verdict === 'refuse') {
        await rangeResponse.body?.cancel().catch(() => {});
        return adultRefused();
      }

      const rangeBuffer = Buffer.from(await rangeResponse.arrayBuffer());
      const rangeType = contentTypeForViewBytes(
        filename,
        rangeResponse.headers.get('content-type')
      );
      const passthroughHeaders: Record<string, string> = {
        'Content-Type': rangeType,
        'Cache-Control': cacheControl(
          rangeAdult.marked,
          'public, max-age=3600, stale-while-revalidate=86400'
        ),
        'Accept-Ranges': 'bytes',
      };
      const contentRange = rangeResponse.headers.get('content-range');
      if (contentRange) {
        passthroughHeaders['Content-Range'] = contentRange;
      }

      return new NextResponse(new Uint8Array(rangeBuffer), {
        status: rangeResponse.status,
        headers: passthroughHeaders,
      });
    } catch (error) {
      return apiError(
        error instanceof Error ? error.message : 'Failed to fetch ComfyUI video',
        502
      );
    }
  }

  if (thumbWidth) {
    const cacheKey = buildViewCacheKey({
      comfyUrl,
      filename,
      subfolder,
      type,
      width: thumbWidth,
      format,
    });
    const cached = readViewCache(cacheKey, format);
    if (
      cached &&
      !shouldSkipGalleryThumbProxy(filename) &&
      !isHtmlVideoContentType(cached.contentType) &&
      // With adult records kept, only a thumbnail that knows its file's hash (else: fetched again).
      // An untraced file's too: its check is keyed by its content.
      ((!adultActive && !access.untraced) || cached.sha256)
    ) {
      if (untracedCheck(cached.sha256 ?? null, 'image/png') === 'unheld') return unheld();
      const cachedAdult = adultVerdict(cached.sha256 ?? null);
      if (cachedAdult.verdict === 'refuse') return adultRefused();
      return new NextResponse(new Uint8Array(cached.buffer), {
        status: 200,
        headers: {
          'Content-Type': cached.contentType,
          'Cache-Control': cacheControl(
            cachedAdult.marked,
            'public, max-age=86400, stale-while-revalidate=604800'
          ),
          'X-Image-Variant': 'thumb',
          'X-Image-Cache': 'hit',
        },
      });
    }
  }

  const viewUrl = new URL(`${comfyUrl}/view`);
  viewUrl.searchParams.set('filename', filename);
  viewUrl.searchParams.set('subfolder', subfolder);
  viewUrl.searchParams.set('type', type);

  try {
    const storeRef = { filename, subfolder, type };
    let response: Response | null = null;
    let fetchError: unknown = null;
    try {
      response = await fetch(viewUrl.toString(), {
        signal: AbortSignal.timeout(15000),
        redirect: 'manual',
      });
    } catch (error) {
      fetchError = error;
    }

    let buffer: Buffer;
    let upstreamType: string | null = null;
    if (response?.ok) {
      buffer = Buffer.from(await response.arrayBuffer());
      upstreamType = response.headers.get('content-type');
      // An upload from before the app kept its own copies: keep one now.
      if (type === 'input') keepComfyInputCopy(storeRef, new Uint8Array(buffer));
    } else {
      // ComfyUI lost it (new install, cleaned folder) or is down: show the app's copy, and put
      // it back into ComfyUI so the next job can load it.
      const copy = type === 'temp' ? null : readComfyInputCopy(storeRef);
      if (!copy) {
        if (fetchError) throw fetchError;
        return apiError(`ComfyUI view returned HTTP ${response?.status}`, 502);
      }
      buffer = Buffer.from(copy);
      if (response?.status === 404) {
        void uploadComfyInputCopy(comfyUrl, storeRef).catch(() => {});
      }
    }

    const sha256 = sha256Hex(buffer);
    if (adultActive) {
      const modified = response?.ok ? lastModifiedMs(response.headers.get('last-modified')) : null;
      try {
        resolveMissingSealOnRead(fileRef, sha256, modified);
      } catch {
        // best-effort: judged on the next read
      }
    }
    const contentType = contentTypeForViewBytes(filename, upstreamType, buffer);
    if (untracedCheck(sha256, contentType, new Uint8Array(buffer)) === 'unheld') return unheld();
    const fullAdult = adultVerdict(sha256);
    if (fullAdult.verdict === 'refuse') return adultRefused();
    const fullCacheControl = (shared: string) => cacheControl(fullAdult.marked, shared);

    const isVideo = isHtmlVideoContentType(contentType);
    const isAnimatedImage = isAnimatedImageBytes(filename, buffer);
    const mediaKind = resolveComfyOutputMediaKind({ filename, format: contentType });
    const passthrough =
      isVideo ||
      isAnimatedImage ||
      mediaKind === 'audio' ||
      mediaKind === 'mesh' ||
      contentType.startsWith('audio/') ||
      contentType.startsWith('model/');
    if (!contentType.startsWith('image/') && !passthrough) {
      return apiError('ComfyUI view did not return a supported media file.', 502);
    }

    // Videos, animated gif/webp, audio, and meshes can't be resized by sharp.
    if (thumbWidth && !passthrough) {
      try {
        const resized = await encodeThumb(buffer, thumbWidth, format);
        const encodedType = contentTypeForViewFormat(format);
        const cacheKey = buildViewCacheKey({
          comfyUrl,
          filename,
          subfolder,
          type,
          width: thumbWidth,
          format,
        });
        writeViewCache(cacheKey, format, {
          buffer: resized,
          contentType: encodedType,
          sha256,
        });

        return new NextResponse(new Uint8Array(resized), {
          status: 200,
          headers: {
            'Content-Type': encodedType,
            'Cache-Control': fullCacheControl(
              'public, max-age=86400, stale-while-revalidate=604800'
            ),
            'X-Image-Variant': 'thumb',
            'X-Image-Cache': 'miss',
          },
        });
      } catch {
        // Fall through to original bytes if resize fails.
      }
    }

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': fullCacheControl('public, max-age=3600, stale-while-revalidate=86400'),
        'X-Image-Variant': 'original',
        ...(isVideo ? { 'Accept-Ranges': 'bytes' } : {}),
      },
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Failed to fetch ComfyUI image', 502);
  }
}

/**
 * Does ComfyUI have the file? Status and size only — checking a dressed plate was still there
 * used to download the whole picture (a GET) just to read the status.
 */
export async function HEAD(request: Request) {
  const { searchParams } = new URL(request.url);
  let filename: string;
  let subfolder: string;
  let type: 'output' | 'input' | 'temp';
  let comfyUrl: string;
  try {
    filename = sanitizeComfyViewFilename(searchParams.get('filename') ?? '');
    subfolder = sanitizeComfyViewSubfolder(searchParams.get('subfolder') ?? '');
    type = normalizeComfyViewType(searchParams.get('type')?.trim() || 'output');
    comfyUrl = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({ apiUrl: searchParams.get('comfyUrl') ?? undefined })
    );
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  // The owner rule, as GET has it: no answer says a file someone else owns exists.
  const access = await resolveComfyFileAccess(request, { filename, subfolder, type }, { comfyUrl });
  if (!access.allowed) return new NextResponse(null, { status: 404 });
  const viewUrl = new URL(`${comfyUrl}/view`);
  viewUrl.searchParams.set('filename', filename);
  viewUrl.searchParams.set('subfolder', subfolder);
  viewUrl.searchParams.set('type', type);
  try {
    const response = await fetch(viewUrl.toString(), {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
      redirect: 'manual',
    });
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    if (response.status === 404 && type !== 'temp') {
      // The app kept a copy: put it back, and answer as ComfyUI will from now on.
      const storeRef = { filename, subfolder, type };
      const copy = readComfyInputCopy(storeRef);
      if (copy && (await uploadComfyInputCopy(comfyUrl, storeRef))) {
        headers.set('content-length', String(copy.byteLength));
        return new NextResponse(null, { status: 200, headers });
      }
    }
    for (const name of ['content-length', 'content-type']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new NextResponse(null, { status: response.ok ? 200 : response.status, headers });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}

export async function POST() {
  return apiMethodNotAllowed(['GET', 'HEAD'], '/api/comfyui/view');
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}
