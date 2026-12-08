import 'server-only';

/**
 * Server: the bytes of a picture the app already names — a ComfyUI file as the app serves it
 * (`/api/comfyui/view?filename=…&subfolder=…&type=…[&comfyUrl=…]`) or a kept Gallery copy
 * (`/api/gallery/media/<id>[?index=N]`) — read here, for the picture check and the adult gate on
 * a clip's frames. Never an arbitrary URL. The file readers' owner rules apply (adult-seal-server
 * adultFileVerdict): a withheld picture is read for nobody, a held one for its owner only.
 */

import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { readComfyInputCopy } from '@/lib/comfyui/input-store-server';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';
import {
  adultFileChecksActive,
  adultFileVerdict,
  sha256Hex,
} from '@/lib/gallery/adult-seal-server';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { galleryEntryIdAdultMarks } from '@/lib/sqlite/gallery';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

const FETCH_TIMEOUT_MS = 60_000;
/** Larger than any take the app makes (a long clip is tens of MB). */
const MAX_BYTES = 400 * 1024 * 1024;

export type PictureRefRead =
  | { ok: true; bytes: Buffer; sha256: string }
  /** Not a reference this reader takes. */
  | { ok: false; error: 'invalid' }
  /** The owner rules say no (withheld, or held for someone else). */
  | { ok: false; error: 'refused' }
  /** The file isn't there or ComfyUI didn't answer: worth another try later. */
  | { ok: false; error: 'unreadable' };

/** Does `url` name a picture this reader takes? (A quick shape test, for the routes.) */
export function isPictureRef(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    url.length <= 2000 &&
    (url.startsWith('/api/comfyui/view?') || /^\/api\/gallery\/media\/[^/?#]+(?:\?|$)/.test(url))
  );
}

/**
 * The administrator's preview of a picture held as explicit (explicit-check.ts): the owner rules
 * are set aside for bytes that hash to the held content — and only those; anything else at the
 * address is refused.
 */
export type PictureRefOptions = { heldSha256?: string | null };

async function readComfyView(
  params: URLSearchParams,
  userId: string | null,
  options: PictureRefOptions = {}
): Promise<PictureRefRead> {
  let filename: string;
  let subfolder: string;
  let type: 'output' | 'input' | 'temp';
  let comfyUrl: string;
  try {
    filename = sanitizeComfyViewFilename(params.get('filename') ?? '');
    subfolder = sanitizeComfyViewSubfolder(params.get('subfolder') ?? '');
    type = normalizeComfyViewType(params.get('type')?.trim() || 'output');
    comfyUrl = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({ apiUrl: params.get('comfyUrl') ?? undefined })
    );
  } catch {
    return { ok: false, error: 'invalid' };
  }
  const view = new URL(`${comfyUrl}/view`);
  view.searchParams.set('filename', filename);
  view.searchParams.set('subfolder', subfolder);
  view.searchParams.set('type', type);
  let bytes: Buffer | null = null;
  try {
    const response = await fetch(view.toString(), {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'manual',
    });
    if (response.ok) {
      const length = Number(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > MAX_BYTES) return { ok: false, error: 'invalid' };
      bytes = Buffer.from(await response.arrayBuffer());
    }
  } catch {
    bytes = null;
  }
  if (!bytes && type !== 'temp') {
    const copy = readComfyInputCopy({ filename, subfolder, type });
    if (copy) bytes = Buffer.from(copy);
  }
  if (!bytes || bytes.length === 0) return { ok: false, error: 'unreadable' };
  if (bytes.length > MAX_BYTES) return { ok: false, error: 'invalid' };
  const sha256 = sha256Hex(bytes);
  if (options.heldSha256) {
    return sha256 === options.heldSha256
      ? { ok: true, bytes, sha256 }
      : { ok: false, error: 'refused' };
  }
  if (
    adultFileChecksActive() &&
    adultFileVerdict(userId, { file: { filename, subfolder, type }, sha256 }).verdict === 'refuse'
  ) {
    return { ok: false, error: 'refused' };
  }
  return { ok: true, bytes, sha256 };
}

function readKeptCopy(
  entryId: string,
  params: URLSearchParams,
  userId: string | null,
  options: PictureRefOptions = {}
): PictureRefRead {
  if (!isServerStorageEnabled()) return { ok: false, error: 'unreadable' };
  const rawIndex = Number(params.get('index'));
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
  if (options.heldSha256) {
    try {
      const file =
        readGalleryMediaVariant({ userId, entryId, index, variant: 'original' }) ??
        readGalleryMediaVariant({ userId, entryId, index, variant: 'thumb' });
      if (!file) return { ok: false, error: 'unreadable' };
      const bytes = Buffer.from(file.buffer);
      const sha256 = sha256Hex(bytes);
      return sha256 === options.heldSha256
        ? { ok: true, bytes, sha256 }
        : { ok: false, error: 'refused' };
    } catch {
      return { ok: false, error: 'invalid' };
    }
  }
  try {
    const rowMarks = galleryEntryIdAdultMarks(userId?.trim() || '', entryId);
    const refused = (sha256: string | null) =>
      adultFileVerdict(userId, { entryId, sha256 }, rowMarks).verdict === 'refuse';
    if (refused(null)) return { ok: false, error: 'refused' };
    const file =
      readGalleryMediaVariant({ userId, entryId, index, variant: 'original' }) ??
      readGalleryMediaVariant({ userId, entryId, index, variant: 'thumb' });
    if (!file) return { ok: false, error: 'unreadable' };
    const bytes = Buffer.from(file.buffer);
    const sha256 = sha256Hex(bytes);
    if (adultFileChecksActive() && refused(sha256)) return { ok: false, error: 'refused' };
    return { ok: true, bytes, sha256 };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}

/** Read the picture `url` names for `userId` (null: sign-in off — the local user). */
export async function readPictureRef(
  url: string,
  userId: string | null,
  options: PictureRefOptions = {}
): Promise<PictureRefRead> {
  if (!isPictureRef(url)) return { ok: false, error: 'invalid' };
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://castcut.local');
  } catch {
    return { ok: false, error: 'invalid' };
  }
  if (parsed.pathname === '/api/comfyui/view')
    return readComfyView(parsed.searchParams, userId, options);
  const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(parsed.pathname);
  if (!media?.[1]) return { ok: false, error: 'invalid' };
  let entryId: string;
  try {
    entryId = decodeURIComponent(media[1]);
  } catch {
    return { ok: false, error: 'invalid' };
  }
  return readKeptCopy(entryId, parsed.searchParams, userId, options);
}
