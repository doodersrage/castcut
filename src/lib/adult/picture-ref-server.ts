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
  lastModifiedMs,
  sha256Hex,
} from '@/lib/gallery/adult-seal-server';
import {
  comfyReaderFor,
  isComfyFileRefused,
  readComfyFileFor,
} from '@/lib/comfyui/file-read-server';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { galleryEntryIdAdultMarks } from '@/lib/sqlite/gallery';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

const FETCH_TIMEOUT_MS = 60_000;
/** Larger than any take the app makes (a long clip is tens of MB). */
const MAX_BYTES = 400 * 1024 * 1024;

export type PictureRefRead =
  /** `copy`: read from a copy the app keeps, not from the file itself. */
  | { ok: true; bytes: Buffer; sha256: string; copy?: true }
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

/** Does `url` name a ComfyUI file (not a kept Gallery copy)? */
export function isComfyViewRef(url: string): boolean {
  return url.startsWith('/api/comfyui/view?');
}

async function readComfyView(
  params: URLSearchParams,
  userId: string | null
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
  const load = async () => {
    let bytes: Buffer | null = null;
    let modifiedMs: number | null = null;
    let contentType: string | null = null;
    let kept = false;
    try {
      const response = await fetch(view.toString(), {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'manual',
      });
      if (response.ok) {
        const length = Number(response.headers.get('content-length'));
        if (Number.isFinite(length) && length > MAX_BYTES) throw new TooLarge();
        bytes = Buffer.from(await response.arrayBuffer());
        modifiedMs = lastModifiedMs(response.headers.get('last-modified'));
        contentType = response.headers.get('content-type');
      }
    } catch (error) {
      if (error instanceof TooLarge) throw error;
      bytes = null;
    }
    if (!bytes && type !== 'temp') {
      const copy = readComfyInputCopy({ filename, subfolder, type });
      if (copy) {
        bytes = Buffer.from(copy);
        kept = true;
      }
    }
    if (!bytes || bytes.length === 0) return null;
    if (bytes.length > MAX_BYTES) throw new TooLarge();
    return { bytes, modifiedMs, contentType, kept };
  };
  // The owner rule and the adult verdict, as /api/comfyui/view gives them to this reader
  // (file-read-server.ts): someone else's file, or a held one, is refused.
  try {
    const read = await readComfyFileFor(
      comfyReaderFor({ userId }),
      { filename, subfolder, type },
      { comfyUrl },
      load
    );
    if (!read) return { ok: false, error: 'unreadable' };
    return {
      ok: true,
      bytes: read.bytes,
      sha256: sha256Hex(read.bytes),
      ...(read.kept ? { copy: true as const } : {}),
    };
  } catch (error) {
    if (isComfyFileRefused(error)) return { ok: false, error: 'refused' };
    if (error instanceof TooLarge) return { ok: false, error: 'invalid' };
    return { ok: false, error: 'unreadable' };
  }
}

class TooLarge extends Error {}

function readKeptCopy(
  entryId: string,
  params: URLSearchParams,
  userId: string | null
): PictureRefRead {
  if (!isServerStorageEnabled()) return { ok: false, error: 'unreadable' };
  const rawIndex = Number(params.get('index'));
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
  try {
    const rowMarks = galleryEntryIdAdultMarks(userId?.trim() || '', entryId);
    const refused = (sha256: string | null) =>
      adultFileVerdict(userId, { entryId, sha256, ownedBy: userId }, rowMarks).verdict === 'refuse';
    if (refused(null)) return { ok: false, error: 'refused' };
    const file =
      readGalleryMediaVariant({ userId, entryId, index, variant: 'original' }) ??
      readGalleryMediaVariant({ userId, entryId, index, variant: 'thumb' });
    if (!file) return { ok: false, error: 'unreadable' };
    const bytes = Buffer.from(file.buffer);
    const sha256 = sha256Hex(bytes);
    if (adultFileChecksActive() && refused(sha256)) return { ok: false, error: 'refused' };
    return { ok: true, bytes, sha256, copy: true };
  } catch {
    return { ok: false, error: 'invalid' };
  }
}

/** Read the picture `url` names for `userId` (null: sign-in off — the local user). */
export async function readPictureRef(url: string, userId: string | null): Promise<PictureRefRead> {
  if (!isPictureRef(url)) return { ok: false, error: 'invalid' };
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://castcut.local');
  } catch {
    return { ok: false, error: 'invalid' };
  }
  if (parsed.pathname === '/api/comfyui/view') return readComfyView(parsed.searchParams, userId);
  const media = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(parsed.pathname);
  if (!media?.[1]) return { ok: false, error: 'invalid' };
  let entryId: string;
  try {
    entryId = decodeURIComponent(media[1]);
  } catch {
    return { ok: false, error: 'invalid' };
  }
  return readKeptCopy(entryId, parsed.searchParams, userId);
}
