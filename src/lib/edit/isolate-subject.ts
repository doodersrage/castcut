import {
  isComfyInputUrl,
  isSharedPlateUrl,
  pictureNotRead,
  plateUrl,
  refuseSharedPlate,
} from '../gallery/shared-plate';
import { appendUploadSources, madeFrom, uploadSources } from '../media/file-source';
import { IDENTITY_MEDIA_URL } from '../gallery/media-client';
import { stampedUploadName } from '../storage/upload-name';
import { notePageRead } from '../media/page-read-source';

export const ISOLATE_FILL_WHITE = { r: 255, g: 255, b: 255 } as const;

/** Mid blue-gray used for Vacation/Suggestive face-break plates (not studio white). */
export const ISOLATE_FILL_NEUTRAL = { r: 197, g: 208, b: 220 } as const;

export type IsolateFillRgb = { r: number; g: number; b: number };

/** Parse `#rrggbb` / `rrggbb` / `r,g,b` into an opaque fill. */
export function parseIsolateFill(value: unknown): IsolateFillRgb | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const hex = trimmed.match(/^#?([0-9a-f]{6})$/i);
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const rgb = trimmed.match(/^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/);
  if (rgb) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    if ([r, g, b].every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255)) {
      return { r, g, b };
    }
  }
  return null;
}

function comfyViewUrl(
  filename: string,
  type: 'input' | 'output' | 'temp',
  comfyUrl?: string,
  subfolder = ''
): string {
  const params = new URLSearchParams({
    filename,
    subfolder,
    type,
  });
  const host = comfyUrl?.trim().replace(/\/+$/, '');
  if (host) {
    params.set('comfyUrl', host);
  }
  return `/api/comfyui/view?${params.toString()}`;
}

/**
 * A view URL for `filename` in a subfolder: its folder and type, and whose file it is. `comfy` is
 * a ComfyUI file (the app's /api/comfyui/view, or ComfyUI's own /view behind any host or proxy);
 * `engine` is another engine's view in the app (/api/replicate/view, /api/openai/view…), whose
 * picture is never a ComfyUI file. Null for anything else, or a file at the root.
 */
function viewInSubfolder(
  url: string | undefined,
  filename: string
): { kind: 'comfy' | 'engine'; subfolder: string; type: 'input' | 'output' | 'temp' } | null {
  const trimmed = url?.trim();
  if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'http://castcut.local');
  } catch {
    return null;
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  if (!/(^|\/)view$/.test(path)) return null;
  if (parsed.searchParams.get('filename')?.trim() !== filename) return null;
  const subfolder = parsed.searchParams.get('subfolder')?.trim() ?? '';
  if (!subfolder) return null;
  const kind =
    path === '/api/comfyui/view' || !/^\/api\/[^/]+\/view$/.test(path) ? 'comfy' : 'engine';
  const type = parsed.searchParams.get('type')?.trim();
  return { kind, subfolder, type: type === 'input' || type === 'temp' ? type : 'output' };
}

/** Fetch candidates for an already-uploaded photo: its URL, then its ComfyUI file (identity lock only when no file is named). */
export function collectIsolateSourceUrls(input: {
  imageUrl?: string;
  filename?: string;
  comfyUrl?: string;
}): string[] {
  const urls: string[] = [];
  const push = (url?: string) => {
    const trimmed = url?.trim();
    if (!trimmed || urls.includes(trimmed)) {
      return;
    }
    urls.push(trimmed);
  };
  if (isSharedPlateUrl(input.imageUrl)) {
    // Its own file, and nothing else of that name.
    return [plateUrl(input.imageUrl, input.filename, input.comfyUrl)];
  }
  push(input.imageUrl);
  const filename = input.filename?.trim();
  const foldered = filename ? viewInSubfolder(input.imageUrl, filename) : null;
  if (filename && foldered) {
    // The URL names this file in a subfolder: the same name at the input or output root is
    // a different picture (ComfyUI numbers each folder's files on its own), so only this file
    // again — and for another engine's picture, nothing from ComfyUI at all. Fails closed.
    if (foldered.kind === 'comfy')
      push(comfyViewUrl(filename, foldered.type, input.comfyUrl, foldered.subfolder));
  } else if (filename) {
    push(comfyViewUrl(filename, 'input', input.comfyUrl));
    push(comfyViewUrl(filename, 'output', input.comfyUrl));
  } else {
    // Roleplay's lead photo with only a (possibly revoked) blob URL: the stored identity photo.
    // Never ahead of a named file — every filename-only caller (a Day partner's plate, a Cast
    // face crop) got the identity-lock picture instead of its own file (user report 2026-10-05).
    push(IDENTITY_MEDIA_URL);
  }
  return urls;
}

/** The first of these that loads; `onLoaded` gets its address. */
export async function loadImageBlobFromUrls(
  urls: string[],
  onLoaded?: (url: string) => void
): Promise<Blob> {
  let lastError: Error | null = null;
  for (const url of urls) {
    const trimmed = url.trim();
    if (!trimmed) {
      continue;
    }
    refuseSharedPlate(trimmed);
    try {
      const response = await fetch(trimmed);
      if (!response.ok) {
        lastError =
          urls.length === 1 && isComfyInputUrl(trimmed)
            ? await pictureNotRead(response)
            : new Error(`Could not load that photo to isolate (HTTP ${response.status}).`);
        continue;
      }
      const blob = await response.blob();
      if (blob.size === 0) {
        continue;
      }
      onLoaded?.(trimmed);
      notePageRead(trimmed);
      return madeFrom(blob, trimmed);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error('Could not load that photo to isolate.');
    }
  }
  throw lastError ?? new Error('Could not load that photo to isolate.');
}

/** A picture of the app as a file under a new name, known to be made from it. */
export async function loadPictureFile(url: string, name: string): Promise<File> {
  const blob = await loadImageBlobFromUrls([url]);
  return madeFrom(
    new File([blob], name, { type: blob.type || 'image/png', lastModified: Date.now() }),
    blob
  );
}

/** Default on; only an explicit falsey flag turns isolation off. */
export function normalizeIsolateSubject(value: unknown): boolean {
  return value !== false && value !== 'false' && value !== 0;
}

/** Alpha-composite RGBA onto an opaque fill (white plate for img2img). */
export function compositeRgbaOnFill(
  src: Uint8ClampedArray,
  fill: { r: number; g: number; b: number } = ISOLATE_FILL_WHITE
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const alpha = (src[i + 3] ?? 0) / 255;
    const inv = 1 - alpha;
    out[i] = Math.round((src[i] ?? 0) * alpha + fill.r * inv);
    out[i + 1] = Math.round((src[i + 1] ?? 0) * alpha + fill.g * inv);
    out[i + 2] = Math.round((src[i + 2] ?? 0) * alpha + fill.b * inv);
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Its own name per cut-out: ComfyUI uploads overwrite, so two photos both called "image.jpg"
 * (or one plate cut twice) shared "image-cutout.png" — and one person's plate showed the other.
 * The upload route then swaps the stamp for a hash of the cut-out's bytes, so different cut-outs
 * still never share a name; a re-cut of "nora-cutout-<hash>.png" stays "nora-cutout-…".
 */
export function cutoutFilename(name: string, now: number = Date.now()): string {
  const base =
    (name.trim().split('/').pop() ?? '')
      .replace(/\.[^.]+$/, '')
      .replace(/-cutout(-u[0-9a-z]{6,}|-[0-9a-f]{16})?$/, '') || 'roleplay-ref';
  return stampedUploadName(`${base}-cutout.png`, now);
}

export const ISOLATE_QUEUE_BLOCKED_MESSAGE =
  'Isolate on white is on, but the photo still has its original background. Wait for the cut-out, or turn Isolate off to queue the original scene.';

/** True when the alpha channel actually punched a hole in the background. */
export function cutoutLooksIsolated(data: Uint8ClampedArray): boolean {
  const pixels = Math.floor(data.length / 4);
  if (pixels < 16) {
    return false;
  }
  let background = 0;
  let subject = 0;
  for (let i = 3; i < data.length; i += 4) {
    const alpha = data[i] ?? 0;
    if (alpha < 48) {
      background += 1;
    } else if (alpha > 160) {
      subject += 1;
    }
  }
  return background >= pixels * 0.02 && subject >= pixels * 0.02;
}

/**
 * Cut the subject out and flatten onto white via the studio isolate API — a matte (ComfyUI
 * BiRefNet, Node MODNet fallback), so the person's pixels are never redrawn.
 */
export async function isolateSubjectOnWhite(source: Blob, filename: string): Promise<File> {
  return isolateSubjectOnFill(source, filename, ISOLATE_FILL_WHITE);
}

/**
 * Cut the subject out and flatten onto an opaque fill (white or mid-gray).
 */
export async function isolateSubjectOnFill(
  source: Blob,
  filename: string,
  fill: IsolateFillRgb = ISOLATE_FILL_WHITE
): Promise<File> {
  const body = new FormData();
  const uploadName = filename.trim() || 'isolate.png';
  body.append('image', source, uploadName);
  // What it was read from: its copy in ComfyUI follows that.
  appendUploadSources(body, uploadSources(undefined, source));
  body.append('fill', `${fill.r},${fill.g},${fill.b}`);
  // The server mattes in ComfyUI (BiRefNet) when it can — on the ComfyUI the player set up.
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const comfyUrl = loadComfyUiSettings().apiUrl?.trim();
  if (comfyUrl) {
    body.append('comfyUrl', comfyUrl);
  }
  const response = await fetch('/api/isolate-subject', {
    method: 'POST',
    credentials: 'same-origin',
    body,
  });
  if (!response.ok) {
    let message = 'Could not isolate the subject.';
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error?.trim()) {
        message = data.error.trim();
      }
    } catch {
      // keep default
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  if (blob.size === 0) {
    throw new Error('Could not isolate the subject.');
  }
  const cutout = new File([blob], cutoutFilename(uploadName), {
    type: 'image/png',
    lastModified: Date.now(),
  });
  return madeFrom(cutout, source);
}
