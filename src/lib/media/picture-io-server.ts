/**
 * A take's pictures on the server (FINISHING_PLAN Phase 3; picture-io.ts): fetched from ComfyUI's
 * /view (else the app's kept copy, as /api/comfyui/view answers) or the app's own origin, uploaded
 * as /api/comfyui/upload does (named by content, a copy kept), looked for with HEAD /view.
 */
import {
  isComfyInputUrl,
  PLATE_FILE_GONE,
  PLATE_NOT_LET_THROUGH,
  PlateNotFound,
  refuseSharedPlate,
} from '@/lib/gallery/shared-plate';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { configuredEngineAddresses } from '@/lib/server/engine-addresses';
import { pinnedFetch } from '@/lib/server/url-safety-server';
import { ownPathUrl } from '@/lib/server/own-origin';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import {
  sha256Hex,
  uploadComfyInputContent,
  type UploadedFile,
} from '@/lib/comfyui/comfy-input-upload-server';
import { orientedImageSize } from '@/lib/media/image-size-server';
import { uprightStill } from '@/lib/media/arrival-server';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { readComfyInputCopy } from '@/lib/comfyui/input-store-server';
import {
  appRelativePath,
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';
import { markAdultFileFullCheck, recordAdultHeldDerived } from '@/lib/sqlite/adult-held';
import { readFromOf, savedFaceFrom, type ReadFrom } from '@/lib/adult/read-from-server';
import { sourceRefs, type HashedSource } from '@/lib/adult/tool-output-server';
import { madeFrom, sourcesOf } from './file-source';
import type { PictureIo } from './picture-io';
import {
  comfyFileReadableBy,
  comfyReaderFor,
  isComfyUiOrigin,
  isComfyFileRefused,
  readComfyFileFor,
} from '@/lib/comfyui/file-read-server';
import { lastModifiedMs } from '@/lib/gallery/adult-seal-server';

type Fetch = typeof fetch;

type PictureOptions = {
  comfyUrl?: string;
  /**
   * Set when the app's own paths (/wardrobe-thumbs/…, /api/…) may be fetched over HTTP. They are
   * fetched from the server's own origin (serverOwnOrigin), whatever this says.
   */
  appOrigin?: string;
  /**
   * Whose kept pictures these are (the run's user; null with sign-in off). A kept picture
   * (/api/gallery/media/…) is read from the store as theirs: fetched over HTTP it needs a
   * signed-in session the server doesn't have, and with sign-in on every plate failed
   * ("Could not load the picture", 2026-12-04).
   */
  userId?: string | null;
  fetchImpl?: Fetch;
};

/** A kept picture's bytes, read from the media store as the page's /api/gallery/media/<id> serves them. */
function readKeptPicture(
  pathname: string,
  params: URLSearchParams,
  userId: string | null
): Blob | null {
  const match = pathname.match(/^\/api\/gallery\/media\/([^/]+)\/?$/);
  if (!match?.[1] || !isServerStorageEnabled()) return null;
  let entryId: string;
  try {
    entryId = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  // As the route reads it (no index: 0).
  const rawIndex = Number(params.get('index'));
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
  const variant = params.get('variant')?.trim() === 'original' ? 'original' : 'thumb';
  try {
    const file = readGalleryMediaVariant({ userId, entryId, index, variant });
    if (!file?.buffer?.byteLength) return null;
    return new Blob([new Uint8Array(file.buffer)], { type: file.contentType || 'image/png' });
  } catch {
    return null;
  }
}

/** The bytes behind one of the page's picture URLs, read without the page. */
/** The bytes as stored (no turn): for looking a picture up by its bytes. */
export async function loadPictureAsStored(
  url: string,
  options: PictureOptions = {}
): Promise<Blob | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const trimmed = url.trim();
  if (!trimmed) return null;
  refuseSharedPlate(trimmed);
  if (/^data:/i.test(trimmed)) {
    const response = await fetchImpl(trimmed).catch(() => null);
    return response?.ok ? response.blob() : null;
  }
  if (/^https?:/i.test(trimmed)) {
    // An absolute address (2026-12-08): a configured engine's (ComfyUI, Diffusers), else only a
    // public one (a cloud engine's result) — never another host on the server's network.
    const engine = ['comfyui', 'diffusers'].some(kind =>
      configuredEngineAddresses(kind as 'comfyui' | 'diffusers').some(address => {
        try {
          return new URL(address).origin === new URL(trimmed).origin;
        } catch {
          return false;
        }
      })
    );
    // ComfyUI's own /view, named directly: read as the app's address is, through the access
    // rule (file-read-server.ts). Any other ComfyUI path is not read.
    const absolute = new URL(trimmed);
    if (isComfyUiOrigin(absolute.origin)) {
      const view = /^(.*?)\/(?:api\/)?view\/?$/.exec(absolute.pathname);
      if (!view) return null;
      const params = new URLSearchParams(absolute.searchParams);
      params.set('comfyUrl', `${absolute.origin}${view[1] ?? ''}`);
      return readComfyPicture(params, options);
    }
    // A public one is fetched from the address that was checked (pinnedFetch): looked up once,
    // so a name cannot answer a public address to the check and a private one to the fetch.
    const response = await (
      engine ? fetchImpl(trimmed, { redirect: 'manual' }) : pinnedFetch(trimmed)
    ).catch(() => null);
    return response?.ok ? response.blob() : null;
  }
  // The page's ComfyUI proxy (/api/comfyui/view?filename=…): ComfyUI's own /view.
  const parsed = new URL(trimmed, 'http://castcut.invalid');
  if (parsed.pathname.replace(/\/$/, '') !== '/api/comfyui/view') {
    // Another of the app's own paths: a static file of the app is read from its public folder
    // (behind a proxy the page's origin may not be reachable from here), else fetched.
    if (!appRelativePath(trimmed)) return null;
    const kept = readKeptPicture(parsed.pathname, parsed.searchParams, options.userId ?? null);
    if (kept) return kept;
    if (!parsed.pathname.startsWith('/api/')) {
      const file = await readPublicFile(parsed.pathname);
      if (file) return file;
    }
    // Fetched from this server's own origin (own-origin.ts), never from the page's: the caller's
    // appOrigin comes from the request's Host header. Only when the caller asks for it.
    if (!options.appOrigin) return null;
    const own = ownPathUrl(trimmed);
    if (!own) return null;
    const response = await fetchImpl(own.toString(), { redirect: 'manual' }).catch(() => null);
    return response?.ok ? response.blob() : null;
  }
  return readComfyPicture(parsed.searchParams, options);
}

/**
 * A ComfyUI file by its view parameters, for the caller's user (options.userId; inside a server
 * job, its recorded owner): the access rule and the adult verdict as /api/comfyui/view gives them
 * (file-read-server.ts). A refusal throws ComfyFileRefused; not there: null.
 */
async function readComfyPicture(
  params: URLSearchParams,
  options: PictureOptions
): Promise<Blob | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const ref = {
    filename: sanitizeComfyViewFilename(params.get('filename') ?? ''),
    subfolder: sanitizeComfyViewSubfolder(params.get('subfolder') ?? ''),
    type: normalizeComfyViewType(params.get('type')?.trim() || 'output'),
  };
  const base = getComfyUiBaseUrl(
    stripEmptyComfyUiRuntime({
      apiUrl: params.get('comfyUrl') ?? options.comfyUrl ?? undefined,
    })
  );
  const view = new URL(`${base}/view`);
  view.searchParams.set('filename', ref.filename);
  view.searchParams.set('subfolder', ref.subfolder);
  view.searchParams.set('type', ref.type);
  const read = await readComfyFileFor(
    comfyReaderFor({ userId: options.userId ?? null }),
    ref,
    { comfyUrl: base },
    async () => {
      const response = await fetchImpl(view.toString(), {
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      if (response?.ok) {
        return {
          bytes: new Uint8Array(await response.arrayBuffer()),
          contentType: response.headers.get('content-type'),
          modifiedMs: lastModifiedMs(response.headers.get('last-modified')),
        };
      }
      // ComfyUI lost it (a restart, a cleaned input folder): the copy the app kept.
      if (ref.type !== 'temp') {
        const copy = readComfyInputCopy(ref);
        if (copy) return { bytes: new Uint8Array(copy), contentType: 'image/png' };
      }
      return null;
    }
  );
  if (!read) return null;
  return new Blob([new Uint8Array(read.bytes)], { type: read.contentType || 'image/png' });
}

/**
 * The bytes behind one of the page's picture URLs, read without the page — a still stored
 * sideways with an orientation tag turned upright (arrival-server.ts uprightStill).
 */
export async function loadPictureOnServer(
  url: string,
  options: PictureOptions = {}
): Promise<Blob | null> {
  return (await readPictureOnServer(url, options))?.blob ?? null;
}

/** loadPictureOnServer, with what the picture was as stored: for what is made from it. */
export async function readPictureOnServer(
  url: string,
  options: PictureOptions = {}
): Promise<{ blob: Blob; bytes: Uint8Array; readFrom: ReadFrom | null } | null> {
  const before = await savedFaceFrom(url, options.userId);
  const stored = await loadPictureAsStored(url, options);
  if (!stored?.size) return null;
  const savedFrom = [...before, ...(await savedFaceFrom(url, options.userId))];
  const asStored = new Uint8Array(await stored.arrayBuffer());
  const blob = await uprightPicture(stored, asStored);
  const turned = blob !== stored;
  return {
    blob,
    bytes: turned ? new Uint8Array(await blob.arrayBuffer()) : asStored,
    readFrom: readFromOf(turned ? asStored : null, savedFrom),
  };
}

async function uprightPicture(blob: Blob, stored: Uint8Array): Promise<Blob> {
  const bytes = Buffer.from(stored);
  const upright = await uprightStill(bytes).catch(() => bytes);
  return upright === bytes ? blob : new Blob([new Uint8Array(upright)], { type: blob.type });
}

/**
 * A run's own upload follows the pictures it was read from or made from, as one from the page does
 * (adult/named-source-server.ts): held while any one is. One that names none is judged by itself
 * before it leaves. A tie that can't be written throws: the copy is not sent.
 */
function tieToSources(
  owner: string | null,
  from: readonly string[],
  read: ReadonlyMap<string, HashedSource>,
  uploaded: { filename: string; subfolder?: string; type?: string }
): void {
  if (from.length === 0) return;
  const sources: { url?: string; sha256?: string }[] = from.flatMap(url =>
    read.has(url) ? sourceRefs([read.get(url)!]) : [{ url }]
  );
  try {
    // One whose content isn't known here: the copy gets the full check too.
    if (sources.some(each => !each.sha256)) markAdultFileFullCheck(uploaded);
    const addresses = sources.flatMap(each => (each.url ? [each.url] : []));
    recordAdultHeldDerived(owner, sources, [uploaded], addresses);
  } catch (error) {
    try {
      markAdultFileFullCheck(uploaded);
    } catch {
      // Nothing can be written now: it still gets its own picture check before it leaves.
    }
    throw error;
  }
}

/**
 * Photos only: the server's canvas does not draw an SVG as a browser does (the app's SVGs are
 * icons, never a plate — e2e fixtures use one as a stand-in plate, fetched as before).
 */
const PUBLIC_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** A picture in the app's public folder by its path (/wardrobe-thumbs/…), or null. */
async function readPublicFile(pathname: string): Promise<Blob | null> {
  const { extname, join, normalize, sep } = await import('node:path');
  const type = PUBLIC_TYPES[extname(pathname).toLowerCase()];
  if (!type) return null;
  const root = join(process.cwd(), 'public');
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const full = normalize(join(root, decoded));
  if (!full.startsWith(root + sep)) return null;
  try {
    const { readFile } = await import('node:fs/promises');
    return new Blob([new Uint8Array(await readFile(full))], { type });
  } catch {
    return null;
  }
}

export function serverPictureIo(options: PictureOptions = {}): PictureIo {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = () =>
    getComfyUiBaseUrl(stripEmptyComfyUiRuntime({ apiUrl: options.comfyUrl })).replace(/\/+$/, '');
  /** What each address read here was: a copy is tied to its content as well. */
  const readHere = new Map<string, HashedSource>();
  return {
    loadBlob: async urls => {
      let withheld = false;
      for (const url of urls) {
        refuseSharedPlate(url);
        const read = await readPictureOnServer(url, options).catch(error => {
          // Anything else (another account's file, one that waits) is said to be unreadable, no more.
          withheld ||= isComfyFileRefused(error) && error.reason === 'adult';
          return null;
        });
        if (!read?.blob.size) continue;
        madeFrom(read.blob, url);
        const sha256 = sha256Hex(read.bytes);
        for (const from of sourcesOf(read.blob))
          readHere.set(from, { url: from, sha256, readFrom: read.readFrom });
        return read.blob;
      }
      if (urls.length === 1 && isComfyInputUrl(urls[0]!))
        throw new PlateNotFound(withheld ? PLATE_NOT_LET_THROUGH : PLATE_FILE_GONE);
      throw new Error('Could not load the picture.');
    },
    upload: async file => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const uploaded = await uploadComfyInputContent({
        baseUrl: base(),
        bytes,
        filename: file.name,
        mimeType: file.type,
        keepCopy: true,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl as never } : {}),
        madeFrom: {
          link: (made: UploadedFile) =>
            tieToSources(options.userId ?? null, sourcesOf(file), readHere, made),
        },
      });
      const size = await orientedImageSize(bytes);
      return { filename: uploaded.name, ...(size ?? {}) };
    },
    inputExists: async filename => {
      const slash = filename.lastIndexOf('/');
      const ref = {
        filename: slash >= 0 ? filename.slice(slash + 1) : filename,
        subfolder: slash >= 0 ? filename.slice(0, slash) : '',
        type: 'input',
      };
      // A name this user may not have is "not there" (the owner rule, file-read-server.ts):
      // the caller makes its own instead, and the probe says nothing of anyone else's file.
      const readable = await comfyFileReadableBy(
        comfyReaderFor({ userId: options.userId ?? null }),
        ref,
        { comfyUrl: base(), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) }
      );
      if (!readable) return false;
      const view = new URL(`${base()}/view`);
      view.searchParams.set('filename', ref.filename);
      view.searchParams.set('subfolder', ref.subfolder);
      view.searchParams.set('type', 'input');
      try {
        const response = await fetchImpl(view.toString(), {
          method: 'HEAD',
          signal: AbortSignal.timeout(5000),
        });
        return response.ok;
      } catch {
        return true;
      }
    },
  };
}
