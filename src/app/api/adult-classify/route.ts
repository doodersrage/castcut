import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  classifyPictureBytes,
  nudityClassifierEnabled,
  nudityClassifierStatus,
} from '@/lib/adult/nudity-classifier-server';
import { strictestNudityRead, type NudityRead } from '@/lib/adult/nudity-classifier';
import { isComfyViewRef, isPictureRef, readPictureRef } from '@/lib/adult/picture-ref-server';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { canonicalServiceAddress } from '@/lib/server/url-safety';
import { writePictureClear } from '@/lib/adult/server-verdict-server';
import { nudityReadReason } from '@/lib/adult/nudity-classifier';

/**
 * A ComfyUI file on the server's own ComfyUI, by the key its picture check is kept under (P3: a
 * clean read the server made itself is a picture-strength verdict); null for anything else.
 */
function pictureCheckKeyFor(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://castcut.local');
  } catch {
    return null;
  }
  if (parsed.pathname !== '/api/comfyui/view') return null;
  const named = parsed.searchParams.get('comfyUrl')?.trim();
  if (named) {
    const own = canonicalServiceAddress(getComfyUiBaseUrl());
    if (!own || canonicalServiceAddress(named) !== own) return null;
  }
  return adultFileKey({
    filename: parsed.searchParams.get('filename') ?? '',
    subfolder: parsed.searchParams.get('subfolder') ?? '',
    type: parsed.searchParams.get('type')?.trim() || 'output',
  });
}

export const runtime = 'nodejs';

/** The files of one take read per request (a batch of four, with room). */
const MAX_FILES = 8;
/** A picture sent as bytes (one the server can't read by reference: a cloud engine's). */
const MAX_IMAGE_BASE64 = 40_000_000;

function requestUser(request: Request): { ok: boolean; userId: string | null } {
  if (!isAuthEnabled()) return { ok: true, userId: null };
  const user = resolveRequestUser(request);
  return user?.enabled ? { ok: true, userId: user.id } : { ok: false, userId: null };
}

/** What the page needs of a read (not every frame's score). */
function answer(read: NudityRead, sha256: string | undefined) {
  return {
    flag: read.flag,
    ...(typeof read.score === 'number' ? { score: read.score } : {}),
    ...(read.top?.length ? { top: read.top } : {}),
    ...(read.frames?.length ? { frameCount: read.frames.length } : {}),
    ...(read.why ? { why: read.why } : {}),
    ...(sha256 ? { sha256 } : {}),
  };
}

/** `{ enabled, loaded, backend, lastError? }`: the picture check's state, for Settings. */
export async function GET(request: Request) {
  if (!requestUser(request).ok) return apiError('Sign in required.', 401);
  return apiJson(nudityClassifierStatus());
}

/**
 * The picture check (nudity-classifier.ts) on one take: `{ urls }` — its files as the app names
 * them (a ComfyUI view path or a kept Gallery copy, read here under the file readers' owner
 * rules) — or `{ image }`, a still's bytes the page fetched itself. Answers
 * `{ flag: 'adult' | 'clean' | 'unknown', score?, top?, why?, sha256? }`; 503 `{ retry: true }`
 * when a file couldn't be read now (ComfyUI down) — the page tries again later. `sha256`: of the
 * bytes sent (`image`), or of the first of `urls` when that is a ComfyUI file read from ComfyUI.
 */
export async function POST(request: Request) {
  const owner = requestUser(request);
  if (!owner.ok) return apiError('Sign in required.', 401);
  const body = (await request.json().catch(() => ({}))) as {
    urls?: unknown;
    image?: unknown;
  };
  if (!nudityClassifierEnabled()) return apiJson({ flag: 'clean', off: true });
  const reads: NudityRead[] = [];
  let firstSha: string | undefined;
  if (typeof body.image === 'string' && body.image.trim()) {
    const raw = body.image.trim();
    if (raw.length > MAX_IMAGE_BASE64) return apiError('Image payload is too large.', 400);
    const comma = raw.startsWith('data:') ? raw.indexOf(',') : -1;
    const bytes = Buffer.from(comma >= 0 ? raw.slice(comma + 1) : raw, 'base64');
    if (bytes.length === 0) return apiError('Image data is required.', 400);
    const read = await classifyPictureBytes(bytes);
    reads.push(read);
    firstSha = read.sha256;
  } else {
    const urls = Array.isArray(body.urls) ? body.urls.filter(isPictureRef).slice(0, MAX_FILES) : [];
    if (urls.length === 0) return apiError('A picture reference is required.', 400);
    // The take's own first file: what the page named first, whatever else is read below.
    const first = (body.urls as unknown[])[0];
    let unreadable = false;
    for (const [position, url] of urls.entries()) {
      const file = await readPictureRef(url, owner.userId);
      if (!file.ok) {
        if (file.error === 'refused') return apiError('Not found.', 404);
        if (file.error === 'invalid') return apiError('Not a picture this app can read.', 400);
        unreadable = true;
        continue;
      }
      const read = await classifyPictureBytes(file.bytes);
      reads.push(read);
      // The content hash stands for the take's first file, so only that file's own bytes give it:
      // never another file's, nor a copy the app keeps (of a Gallery entry or of an upload).
      if (position === 0 && url === first && isComfyViewRef(url) && !file.copy) {
        firstSha = file.sha256;
      }
      // The server's own clean read of bytes it read itself: kept as the picture check's verdict
      // (never for bytes the page sent, `image`).
      const key = read.flag === 'clean' ? pictureCheckKeyFor(url) : null;
      if (key) {
        try {
          writePictureClear(key, file.sha256, nudityReadReason(read));
        } catch {
          // read again on the next ask
        }
      }
      // One file flagged is enough: the take needs the gate.
      if (read.flag === 'adult') break;
    }
    const worst = reads.length ? strictestNudityRead(reads) : null;
    if (unreadable && worst?.flag !== 'adult') {
      return apiJson({ retry: true, why: 'the picture could not be read now' }, { status: 503 });
    }
  }
  return apiJson(answer(strictestNudityRead(reads), firstSha));
}
