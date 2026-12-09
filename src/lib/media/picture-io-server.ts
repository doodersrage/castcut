/**
 * A take's pictures on the server (FINISHING_PLAN Phase 3; picture-io.ts): fetched from ComfyUI's
 * /view (else the app's kept copy, as /api/comfyui/view answers) or the app's own origin, uploaded
 * as /api/comfyui/upload does (named by content, a copy kept), looked for with HEAD /view.
 */
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { configuredEngineAddresses } from '@/lib/server/engine-addresses';
import { pinnedFetch } from '@/lib/server/url-safety-server';
import { ownPathUrl } from '@/lib/server/own-origin';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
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
import type { PictureIo } from './picture-io';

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
  const ref = {
    filename: sanitizeComfyViewFilename(parsed.searchParams.get('filename') ?? ''),
    subfolder: sanitizeComfyViewSubfolder(parsed.searchParams.get('subfolder') ?? ''),
    type: normalizeComfyViewType(parsed.searchParams.get('type')?.trim() || 'output'),
  };
  const base = getComfyUiBaseUrl(
    stripEmptyComfyUiRuntime({
      apiUrl: parsed.searchParams.get('comfyUrl') ?? options.comfyUrl ?? undefined,
    })
  );
  const view = new URL(`${base}/view`);
  view.searchParams.set('filename', ref.filename);
  view.searchParams.set('subfolder', ref.subfolder);
  view.searchParams.set('type', ref.type);
  const response = await fetchImpl(view.toString(), { signal: AbortSignal.timeout(30_000) }).catch(
    () => null
  );
  if (response?.ok) return response.blob();
  // ComfyUI lost it (a restart, a cleaned input folder): the copy the app kept.
  if (ref.type !== 'temp') {
    const copy = readComfyInputCopy(ref);
    if (copy) return new Blob([new Uint8Array(copy)], { type: 'image/png' });
  }
  return null;
}

/**
 * The bytes behind one of the page's picture URLs, read without the page — a still stored
 * sideways with an orientation tag turned upright (arrival-server.ts uprightStill).
 */
export async function loadPictureOnServer(
  url: string,
  options: PictureOptions = {}
): Promise<Blob | null> {
  const blob = await loadPictureAsStored(url, options);
  if (!blob) return null;
  const bytes = Buffer.from(await blob.arrayBuffer());
  const upright = await uprightStill(bytes).catch(() => bytes);
  return upright === bytes ? blob : new Blob([new Uint8Array(upright)], { type: blob.type });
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
  return {
    loadBlob: async urls => {
      for (const url of urls) {
        const blob = await loadPictureOnServer(url, options).catch(() => null);
        if (blob && blob.size > 0) return blob;
      }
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
      });
      const size = await orientedImageSize(bytes);
      return { filename: uploaded.name, ...(size ?? {}) };
    },
    inputExists: async filename => {
      const slash = filename.lastIndexOf('/');
      const view = new URL(`${base()}/view`);
      view.searchParams.set('filename', slash >= 0 ? filename.slice(slash + 1) : filename);
      view.searchParams.set('subfolder', slash >= 0 ? filename.slice(0, slash) : '');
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
