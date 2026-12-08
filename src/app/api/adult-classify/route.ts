import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  classifyPictureBytes,
  nudityClassifierEnabled,
  nudityClassifierStatus,
} from '@/lib/adult/nudity-classifier-server';
import { strictestNudityRead, type NudityRead } from '@/lib/adult/nudity-classifier';
import { isPictureRef, readPictureRef } from '@/lib/adult/picture-ref-server';
import { PICTURE_CHECK_OFF_WHY, pictureCheckOffAsksAll } from '@/lib/adult/explicit-check';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';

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
 * when a file couldn't be read now (ComfyUI down) — the page tries again later. The check switched
 * off: `{ flag: 'clean', off: true }` with adult content on; with it off, `{ flag: 'unknown' }`
 * (fail closed — every take goes to the adult check and the explicit question).
 */
export async function POST(request: Request) {
  const owner = requestUser(request);
  if (!owner.ok) return apiError('Sign in required.', 401);
  const body = (await request.json().catch(() => ({}))) as {
    urls?: unknown;
    image?: unknown;
  };
  if (!nudityClassifierEnabled()) {
    // Adult content off: no read is 'unknown', never clean — the take goes to the adult check and
    // the explicit question (fail closed, explicit-check.ts pictureCheckOffAsksAll).
    if (
      pictureCheckOffAsksAll({
        adultContentEnabled: isNsfwGeneratorEnabledServer(),
        classifierEnabled: false,
      })
    ) {
      return apiJson({ flag: 'unknown', why: PICTURE_CHECK_OFF_WHY });
    }
    return apiJson({ flag: 'clean', off: true });
  }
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
    let unreadable = false;
    for (const url of urls) {
      const file = await readPictureRef(url, owner.userId);
      if (!file.ok) {
        if (file.error === 'refused') return apiError('Not found.', 404);
        if (file.error === 'invalid') return apiError('Not a picture this app can read.', 400);
        unreadable = true;
        continue;
      }
      const read = await classifyPictureBytes(file.bytes);
      reads.push(read);
      firstSha ??= file.sha256;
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
