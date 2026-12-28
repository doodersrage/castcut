import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

export const IDENTITY_MEDIA_URL = '/api/gallery/media/identity';

export function isIdentityMediaUrl(url: string): boolean {
  const path = url.trim().split('?')[0] ?? '';
  return path === IDENTITY_MEDIA_URL || path.endsWith('/api/gallery/media/identity');
}

/** Identity persist always rewrites one lock file — bust so <img> does not keep the previous decode. */
export function cacheBustIdentityMediaUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    return trimmed;
  }
  const [path, query = ''] = trimmed.split('?');
  if (!isIdentityMediaUrl(path)) {
    return trimmed;
  }
  const params = new URLSearchParams(query);
  params.set('v', String(Date.now()));
  return `${path}?${params.toString()}`;
}

/** `index` addresses one output within a multi-image batch entry; omit/0 for the primary output. */
export function durableGalleryThumbUrl(entryId: string, index?: number): string {
  const base = `/api/gallery/media/${encodeURIComponent(entryId)}`;
  return index ? `${base}?index=${index}` : base;
}

export function durableGalleryOriginalUrl(entryId: string, index?: number): string {
  const base = `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`;
  return index ? `${base}&index=${index}` : base;
}

export function isDurableGalleryMediaUrl(url: string): boolean {
  const path = url.trim().split('?')[0] ?? '';
  if (isIdentityMediaUrl(path)) {
    return false;
  }
  return /\/api\/gallery\/media\/[^/]+$/.test(path);
}

/** Uploaded stills live in Studio storage, not Comfy `/view`. */
export function resolveDurableGalleryStillUrl(entry: {
  id?: string;
  durableOriginalPath?: string;
  sourceImageUrl?: string;
}): string | undefined {
  const id = entry.id?.trim();
  if (entry.durableOriginalPath?.trim() && id) {
    return durableGalleryOriginalUrl(id);
  }
  const source = entry.sourceImageUrl?.trim();
  if (source && isDurableGalleryMediaUrl(source)) {
    return source;
  }
  return undefined;
}

type PersistResponse = {
  skipped?: boolean;
  reason?: string;
  url?: string;
  originalUrl?: string;
  path?: string;
  originalPath?: string;
  error?: string;
  copyRefused?: string;
};

async function readPersistResponse(response: Response): Promise<PersistResponse | null> {
  if (!response.ok) {
    return null;
  }
  try {
    return (await response.json()) as PersistResponse;
  } catch {
    return null;
  }
}

export type GalleryMediaCopyResult =
  /** Server-relative storage paths (e.g. `gallery-media/{owner}/{id}/original-2`). */
  | { status: 'kept'; thumbPath: string | null; originalPath: string }
  /** Nothing to keep: server storage is off, or the file is over the size limit. */
  | { status: 'off' }
  /** Too many requests: after `retryAfterMs`, when the server named it. */
  | { status: 'refused'; retryAfterMs?: number }
  /** ComfyUI used the file's name again: the film or take keeps the copy it had (its paths). */
  | { status: 'copy-stays'; film: boolean; thumbPath: string | null; originalPath: string }
  /** The file is another film's now, and this film has no copy: nothing was kept. */
  | { status: 'film-taken' }
  /**
   * `again`: it may work later (ComfyUI or the server not answering, signed out, or a 404: with
   * sign-in on the server also says that for a moment, until the file's owner is recorded).
   * `notYet`: the take has a copy, but of an older file: the server doesn't know the new one yet.
   */
  | { status: 'failed'; again: boolean; notYet?: boolean };

/**
 * Pull one output of a take (image or video, any engine) into durable storage under
 * PROMPT_DATA_DIR, so the gallery survives the source engine cleaning up its own output history.
 * Stills also get a small webp thumb; video, audio, and mesh output is stored as-is (sharp can't
 * resize those). When it is sent and tried again: kept-copies.ts.
 */
export async function postGalleryMediaCopy(
  entry: Pick<ComfyGalleryEntry, 'id' | 'promptId' | 'comfyUrl' | 'engineId'>,
  image: { filename: string; subfolder?: string; type?: string; format?: string },
  index: number
): Promise<GalleryMediaCopyResult> {
  try {
    const response = await fetch('/api/gallery/media/persist', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'auto',
        galleryEntryId: entry.id,
        index,
        promptId: entry.promptId,
        comfyUrl: entry.comfyUrl,
        filename: image.filename,
        subfolder: image.subfolder ?? '',
        type: image.type ?? 'output',
        format: image.format,
        engineId: entry.engineId,
      }),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      return seconds > 0 && Number.isFinite(seconds)
        ? { status: 'refused', retryAfterMs: seconds * 1000 }
        : { status: 'refused' };
    }
    if (response.status === 409) {
      const said = (await response.json().catch(() => null)) as PersistResponse | null;
      const why = said?.copyRefused;
      if ((why === 'film' || why === 'take') && said?.originalPath) {
        const { path = null, originalPath } = said;
        return { status: 'copy-stays', film: why === 'film', thumbPath: path, originalPath };
      }
      if (why === 'anothers') return { status: 'film-taken' };
    }
    if (response.status === 503) {
      const said = (await response.json().catch(() => null)) as PersistResponse | null;
      return { status: 'failed', again: true, notYet: said?.copyRefused === 'later' };
    }
    if (!response.ok) {
      const { status } = response;
      return { status: 'failed', again: status >= 500 || status === 401 || status === 404 };
    }
    const data = await readPersistResponse(response);
    if (data?.originalPath) {
      return { status: 'kept', thumbPath: data.path ?? null, originalPath: data.originalPath };
    }
    if (data?.skipped && data.reason !== 'not-available') return { status: 'off' };
    return { status: 'failed', again: true };
  } catch {
    return { status: 'failed', again: true };
  }
}

/** Persist a user-picked still as the durable original + thumb for a gallery id. */
export async function persistGalleryOriginal(
  entryId: string,
  file: File,
  /** Held for the adult check: the server marks it before writing the copy (never served first). */
  options: {
    adultHold?: boolean;
    /** What it was made from (a tool's result, a poster): the server links it to both. */
    madeFrom?: { url?: string; entryId?: string };
    /** The server won't keep this sound: why. Playing it from the page instead isn't an answer. */
    onRefused?: (message: string) => void;
  } = {}
): Promise<{
  skipped?: boolean;
  thumbUrl?: string;
  originalUrl?: string;
  thumbPath?: string;
  originalPath?: string;
} | null> {
  if (typeof window === 'undefined') {
    return null;
  }
  const id = entryId.trim();
  if (!id || file.size === 0) {
    return null;
  }
  try {
    const form = new FormData();
    form.append('kind', 'original');
    form.append('galleryEntryId', id);
    if (options.adultHold) form.append('adultHold', 'pending');
    const from = options.madeFrom;
    // A picture held in the page has no address to link.
    if (from?.url && !from.url.startsWith('data:')) form.append('madeFromUrl', from.url);
    if (from?.entryId) form.append('madeFromEntryId', from.entryId);
    form.append('file', file, file.name || 'upload.png');
    const response = await fetch('/api/gallery/media/persist', {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
    });
    if (response.status === 503) {
      const said = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: string; soundNotRecorded?: boolean } | null;
      if (said?.soundNotRecorded) {
        options.onRefused?.(said.error || 'The sound wasn’t kept. Try again.');
      }
    }
    const data = await readPersistResponse(response);
    if (!data) {
      return null;
    }
    if (data.skipped) {
      return { skipped: true };
    }
    if (!data.url) {
      return null;
    }
    return {
      thumbUrl: durableGalleryThumbUrl(id),
      originalUrl: data.originalUrl || durableGalleryOriginalUrl(id),
      thumbPath: data.path,
      originalPath: data.originalPath,
    };
  } catch {
    return null;
  }
}

/**
 * A film the server encoded, kept from the server's own copy (M6 D16): no download-and-upload
 * round trip, and no 80 MB upload cap. Null when the server no longer has that encode.
 */
export async function persistGalleryOriginalFromFilmJob(
  entryId: string,
  jobId: string
): Promise<Awaited<ReturnType<typeof persistGalleryOriginal>>> {
  if (typeof window === 'undefined') return null;
  const id = entryId.trim();
  if (!id || !jobId.trim()) return null;
  try {
    const response = await fetch('/api/gallery/media/persist', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'film-job', galleryEntryId: id, jobId: jobId.trim() }),
    });
    const data = await readPersistResponse(response);
    if (!data) return null;
    if (data.skipped) return { skipped: true };
    if (!data.url) return null;
    return {
      thumbUrl: durableGalleryThumbUrl(id),
      originalUrl: data.originalUrl || durableGalleryOriginalUrl(id),
      thumbPath: data.path,
      originalPath: data.originalPath,
    };
  } catch {
    return null;
  }
}

const OWNED_PLATE_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** Per-Cast look plate file. Replaces only this character, never the identity lock. */
export function castPlateMediaId(characterId: string, lookId?: string): string | null {
  // A Cast can hold several plates (one per look): each needs its own file, or adding a plate
  // would overwrite the bytes the other plates' URLs point at.
  const look = lookId?.trim();
  const id = `cast-plate-${characterId.trim()}${look ? `-${look}` : ''}`;
  if (!OWNED_PLATE_ID.test(id) || id === '.' || id === '..') {
    return null;
  }
  return id;
}

/**
 * A plate made in one tool, as it is sent: the server adds its content's hash to the name and
 * answers with that address (files-without-a-row.ts plateNameByContent).
 */
export function sessionPlateMediaId(slot: 'fitting' | 'day' | 'story'): string {
  return `session-plate-${slot}`;
}

function cacheBustOwnedPlateUrl(url: string): string {
  const [path, query = ''] = url.split('?');
  const params = new URLSearchParams(query);
  params.set('v', String(Date.now()));
  return `${path}?${params.toString()}`;
}

/**
 * Store plate bytes under their own gallery id.
 * The identity lock is one file for the face pin — look plates must not use it,
 * or saving one Cast replaces every other Cast still pointing at that URL.
 */
export async function persistOwnedPlateImage(input: {
  mediaId: string;
  file: Blob;
  filename?: string;
  /**
   * The picture the plate was made from (its address): the server links the plate to it, so the
   * plate is held while that picture is. A page-only picture (blob:, data:) has none to name.
   */
  madeFrom?: string;
}): Promise<string | null> {
  const id = input.mediaId.trim();
  if (!OWNED_PLATE_ID.test(id) || id === '.' || id === '..') {
    return null;
  }
  const filename = input.filename?.trim() || 'plate.png';
  const file =
    input.file instanceof File
      ? input.file
      : new File([input.file], filename, { type: input.file.type || 'image/png' });
  const from = input.madeFrom?.trim();
  const stored = await persistGalleryOriginal(
    id,
    file,
    from && !from.startsWith('blob:') && !from.startsWith('data:')
      ? { madeFrom: { url: from } }
      : {}
  );
  const url = stored?.originalUrl?.trim();
  return url ? cacheBustOwnedPlateUrl(url) : null;
}

/** Best-effort: store the locked-face bytes under PROMPT_DATA_DIR. */
export async function persistIdentityImage(input: {
  file?: Blob;
  filename?: string;
  galleryEntryId?: string;
  comfyUrl?: string;
  imageFilename?: string;
  subfolder?: string;
  type?: string;
}): Promise<string | null> {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    let response: Response;
    if (input.file) {
      const body = new FormData();
      body.set('kind', 'identity');
      const name = input.filename?.trim() || 'identity.png';
      body.set('file', input.file, name);
      body.set('filename', name);
      response = await fetch('/api/gallery/media/persist', {
        method: 'POST',
        credentials: 'same-origin',
        body,
      });
    } else {
      response = await fetch('/api/gallery/media/persist', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'identity',
          galleryEntryId: input.galleryEntryId,
          comfyUrl: input.comfyUrl,
          filename: input.imageFilename,
          subfolder: input.subfolder ?? '',
          type: input.type ?? 'output',
        }),
      });
    }
    const data = await readPersistResponse(response);
    if (!data || data.skipped || !data.url) {
      return null;
    }
    return cacheBustIdentityMediaUrl(data.url);
  } catch {
    return null;
  }
}
