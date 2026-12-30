import { encodeThumbWebp } from '@/lib/gallery/thumb-encode-server';
import { PICKED_SOUND_NOT_RECORDED, recordPickedSound } from '@/lib/audio/sound-source-server';
import { isOwnedEngineId } from '@/lib/engine/engine-file-owner-server';
import { mayBeUntracedAddress } from '@/lib/adult/untraced-egress-server';
import { judgeMadeFrom, linkIdentityLock } from '@/lib/adult/kept-copy-server';
import { markIfNewContent } from '@/lib/adult/kept-file-content-server';
import { recordAdultKeptCopy, recordAdultMadeCopy } from '@/lib/sqlite/adult-held';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { NextResponse } from 'next/server';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { jobViewerOf } from '@/lib/auth/job-owner-server';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  contentTypeForViewBytes,
  isAnimatedImageBytes,
  resolveComfyOutputMediaKind,
} from '@/lib/comfyui/outputs';
import { durableGalleryOriginalUrl, durableGalleryThumbUrl } from '@/lib/gallery/media-client';
import {
  durableThumbRelativePath,
  persistGalleryThumbFile,
  persistIdentityFile,
  persistGalleryOriginalFile,
} from '@/lib/gallery/media-store';
import { plateNameByContent } from '@/lib/gallery/files-without-a-row';
import { COPY_REFUSED, keptCopyRefusal } from '@/lib/gallery/film-copy-server';
import { keptGalleryFileIndexes, mediaOwner, originalFileName } from '@/lib/gallery/kept-files';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { holdGalleryEntryOnServer } from '@/lib/sqlite/gallery';
import { isAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import {
  ADULT_LINK_ADDRESS_MAX,
  adultRegisterUnreadableSaveMessage,
  isServerRecordName,
} from '@/lib/gallery/adult-check';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { keepFinishedFilm } from '@/lib/video/assemble-jobs';
import { engineFileType } from '@/lib/engine/engine-view-type';
import { fetchEngineOutputBuffer } from '@/lib/engine/output-fetch';
import { comfyReaderOf, isComfyFileRefused } from '@/lib/comfyui/file-read-server';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';

export const runtime = 'nodejs';
export const maxDuration = 60;

function resolveMediaUserId(request: Request): string | null {
  if (!isAuthEnabled()) {
    return null;
  }
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return null;
  }
  return user.id;
}

type PersistJsonBody = {
  kind?: string;
  galleryEntryId?: string;
  /** Which output within a multi-image batch entry this call is for. Defaults to 0. */
  index?: number;
  comfyUrl?: string;
  promptId?: string;
  filename?: string;
  subfolder?: string;
  type?: string;
  format?: string;
  engineId?: string;
  /** `kind: 'film-job'`: the server encode whose finished film to keep. */
  jobId?: string;
};

/**
 * A film the server encoded, kept as a Gallery original from the server's own copy (M6 D16): it
 * used to come back as an upload, which the 80 MB upload cap refused for any film past it —
 * a 10-minute 720p cut was — so long films were never kept on the Cast.
 */
async function persistServerFilm(request: Request, body: PersistJsonBody): Promise<NextResponse> {
  const userId = resolveMediaUserId(request);
  if (isAuthEnabled() && !userId) {
    return apiError('Sign in required.', 401);
  }
  // The asker's own encode (an admin: any), as GET /api/film/assemble reads it.
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return apiError('Sign in required.', 401);
  const entryId = body.galleryEntryId?.trim() ?? '';
  const jobId = body.jobId?.trim() ?? '';
  if (!entryId || !jobId) return apiError('galleryEntryId and jobId are required.', 400);
  const kept = await keepFinishedFilm({ jobId, entryId, userId, viewer });
  if (!kept.ok) {
    return apiError(
      kept.error,
      kept.status,
      kept.adultRegisterUnreadable ? { adultRegisterUnreadable: true } : undefined
    );
  }
  return apiJson({
    url: `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`,
    originalUrl: `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`,
    originalPath: kept.originalPath,
  });
}

function safeBodyIndex(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 63 ? raw : 0;
}

const MAX_GALLERY_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_GALLERY_FILM_BYTES = 80 * 1024 * 1024;
/** Same ceiling as a manual film upload — bounds worst-case disk use for one auto-persisted asset. */
const MAX_AUTO_PERSIST_BYTES = MAX_GALLERY_FILM_BYTES;

/** An address of this app's own without its host: read here, whatever host it is asked on later. */
function ownAddress(request: Request, address: string | undefined): string | undefined {
  const origin = new URL(request.url).origin;
  return address?.startsWith(`${origin}/`) ? address.slice(origin.length) : address;
}

async function persistUploadedOriginal(request: Request, form: FormData): Promise<NextResponse> {
  const userId = resolveMediaUserId(request);
  if (isAuthEnabled() && !userId) {
    return apiError('Sign in required.', 401);
  }
  let entryId = String(form.get('galleryEntryId') ?? '').trim();
  if (!entryId) {
    return apiError('galleryEntryId is required.', 400);
  }
  if (isServerRecordName(entryId)) {
    return apiError('This galleryEntryId is a name the app keeps for its own records.', 400);
  }
  const file = form.get('file');
  if (!(file instanceof Blob) || file.size === 0) {
    return apiError('File is required.', 400);
  }
  const filename =
    (typeof form.get('filename') === 'string' && form.get('filename')?.toString().trim()) ||
    (file instanceof File ? file.name : 'upload.png');
  const contentType = file.type || 'application/octet-stream';
  const mediaKind = resolveComfyOutputMediaKind({ filename, format: contentType });
  const isImage = mediaKind === 'image' && contentType !== 'image/svg+xml';
  if (!isImage && mediaKind !== 'video' && mediaKind !== 'audio' && mediaKind !== 'mesh') {
    return apiError('Only image, video, audio, or 3D mesh files can be added to the gallery.', 400);
  }
  const maxBytes = isImage ? MAX_GALLERY_UPLOAD_BYTES : MAX_GALLERY_FILM_BYTES;
  if (file.size > maxBytes) {
    return apiError(
      isImage ? 'Image is too large (max 25MB).' : 'File is too large (max 80MB).',
      413
    );
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  entryId = plateNameByContent(entryId, sha256Hex(buffer)) ?? entryId;
  // A tool's result or a poster: linked to what it was made from before its copy is written; one
  // that can't be linked isn't kept (nothing is). Then what it was made from is asked about, so
  // its check starts and its hold is recorded while it is still there.
  const madeFrom = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const source = {
    url: ownAddress(request, madeFrom('madeFromUrl')),
    entryId: madeFrom('madeFromEntryId'),
  };
  if ((source.url?.length ?? 0) > ADULT_LINK_ADDRESS_MAX) {
    return apiError('The address it was made from is too long.', 400);
  }
  try {
    if (source.url || source.entryId) {
      recordAdultMadeCopy(userId ?? '', entryId, source);
      await judgeMadeFrom(userId, entryId, source, getComfyUiBaseUrl());
    }
  } catch {
    return apiError(adultRegisterUnreadableSaveMessage('Gallery copy', false), 503, {
      adultRegisterUnreadable: true,
    });
  }
  // A sound picked for a film that is one of the app's own, or a clip it knows, follows that.
  if (!isImage) {
    try {
      await recordPickedSound(userId, entryId, buffer);
    } catch (error) {
      console.error('[gallery] a picked sound was not linked to its source:', error);
      return apiError(PICKED_SOUND_NOT_RECORDED, 503, { soundNotRecorded: true });
    }
  }
  // Held for the adult check (an upload with adult words or none — adult-check-needed.ts): marked
  // here before its copy is written, so the copy is never served before the check passes it.
  if (form.get('adultHold') === 'pending') {
    try {
      holdGalleryEntryOnServer(userId?.trim() || '', entryId, Date.now(), sha256Hex(buffer));
    } catch (error) {
      // The adult check record can't be read: the copy is not written (its pending stub, if
      // written, keeps it from anyone else); said, logged and noticed (sqlite/adult-held.ts).
      if (!isAdultRegisterUnreadable(error)) throw error;
      return apiError(adultRegisterUnreadableSaveMessage('upload', false), 503, {
        adultRegisterUnreadable: true,
      });
    }
  }
  // Another file in the place of one that is kept: checked by itself, marked before it is written.
  try {
    await markIfNewContent({ owner: userId, entryId, index: 0 }, buffer);
  } catch {
    return apiError(adultRegisterUnreadableSaveMessage('Gallery copy', false), 503, {
      adultRegisterUnreadable: true,
    });
  }
  const original = persistGalleryOriginalFile({
    userId,
    entryId,
    buffer,
    contentType: contentTypeForViewBytes(filename, contentType, buffer),
    filename,
  });
  if (!isImage) {
    return apiJson({
      url: `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`,
      originalUrl: `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`,
      originalPath: original.relativePath,
    });
  }
  const thumb = await encodeThumbWebp(buffer);
  const storedThumb = persistGalleryThumbFile({ userId, entryId, buffer: thumb });
  return apiJson({
    url: `/api/gallery/media/${encodeURIComponent(entryId)}`,
    originalUrl: `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`,
    path: storedThumb.relativePath,
    originalPath: original.relativePath,
  });
}

/**
 * A take whose file's name ComfyUI used again: its copy stays, and nothing is recorded. The page is
 * told where that copy is. Null: go on with the save.
 */
function refuseOverKeptCopy(
  at: { userId: string | null; entryId: string; index: number; filename: string },
  bytes: Buffer
): NextResponse | null {
  const { userId, entryId, index } = at;
  try {
    const why = keptCopyRefusal(at, bytes);
    if (!why) return null;
    if (why === 'later') return apiError(COPY_REFUSED[why], 503, { copyRefused: why });
    const folder = `gallery-media/${mediaOwner(userId)}/${entryId}`;
    return apiError(COPY_REFUSED[why], 409, {
      copyRefused: why,
      ...(why === 'anothers' ? {} : { originalPath: `${folder}/${originalFileName(index)}` }),
      ...(keptGalleryFileIndexes({ userId, entryId }).thumbs.includes(index)
        ? { path: durableThumbRelativePath(mediaOwner(userId), entryId, index) }
        : {}),
    });
  } catch (error) {
    if (isAdultRegisterUnreadable(error)) {
      return apiError(adultRegisterUnreadableSaveMessage('Gallery copy', false), 503, {
        adultRegisterUnreadable: true,
      });
    }
    console.error('[gallery] a file was not compared with the copy that is kept:', error);
    return apiError(
      'The Gallery copy that is kept couldn’t be read, so nothing was saved over it. Check the disk Castcut keeps its data on.',
      503
    );
  }
}

/**
 * Auto-persist path: called best-effort right after a job completes, for any
 * engine. Always stores the full-resolution original (image or video/audio/
 * mesh); additionally encodes a small webp thumb for stills, since sharp
 * can't resize motion content.
 */
async function persistAutoFromViewParams(
  request: Request,
  body: PersistJsonBody
): Promise<NextResponse> {
  const userId = resolveMediaUserId(request);
  if (isAuthEnabled() && !userId) {
    return apiError('Sign in required.', 401);
  }
  const entryId = body.galleryEntryId?.trim();
  if (!entryId) {
    return apiError('galleryEntryId is required.', 400);
  }
  const index = safeBodyIndex(body.index);
  const filename = sanitizeComfyViewFilename(body.filename ?? '');
  const subfolder = sanitizeComfyViewSubfolder(body.subfolder ?? '');
  const type = normalizeComfyViewType(body.type?.trim() || 'output');

  const fetched = await fetchEngineOutputBuffer({
    engineId: body.engineId,
    engineUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl : undefined,
    promptId: body.promptId,
    filename,
    subfolder,
    type,
    reader: comfyReaderOf(request),
  });
  if (!fetched) {
    return apiJson({ skipped: true, reason: 'not-available' });
  }
  if (fetched.buffer.byteLength > MAX_AUTO_PERSIST_BYTES) {
    return apiJson({ skipped: true, reason: 'too-large' });
  }

  // A file no one could be traced to: its kept copy is held by its entry while the file waits for
  // its picture check (or is withheld), and let go when the check lets it go (adult-held.ts).
  // Linked before the copy is written: one that can't be linked isn't kept.
  // The engine the read used (output-fetch.ts): a known one, else ComfyUI — never the page's word.
  const readEngine = body.engineId?.trim() ?? '';
  const sourceEngine = isOwnedEngineId(readEngine) ? readEngine : 'comfyui';
  const sourceUrl = `/api/${sourceEngine}/view?${new URLSearchParams({ filename, subfolder, type })}`;
  const sha256 = sha256Hex(fetched.buffer);
  const refused = refuseOverKeptCopy({ userId, entryId, index, filename }, fetched.buffer);
  if (refused) return refused;
  try {
    if (mayBeUntracedAddress(sourceUrl, sha256)) {
      recordAdultKeptCopy(userId ?? '', entryId, {
        file: { filename, subfolder, type: engineFileType(sourceEngine, type) },
        sha256,
      });
    }
    // Another file in the place of one that is kept (ComfyUI used the name again): marked too.
    await markIfNewContent({ owner: userId, entryId, index }, fetched.buffer);
  } catch {
    return apiError(adultRegisterUnreadableSaveMessage('Gallery copy', false), 503, {
      adultRegisterUnreadable: true,
    });
  }

  const contentType = contentTypeForViewBytes(filename, fetched.contentType, fetched.buffer);
  const original = persistGalleryOriginalFile({
    userId,
    entryId,
    index,
    buffer: fetched.buffer,
    contentType,
    filename,
  });

  const mediaKind = resolveComfyOutputMediaKind({ filename, format: body.format });
  let thumbPath: string | undefined;
  if (mediaKind === 'image' && !isAnimatedImageBytes(filename, fetched.buffer)) {
    try {
      const thumb = await encodeThumbWebp(fetched.buffer);
      const storedThumb = persistGalleryThumbFile({ userId, entryId, index, buffer: thumb });
      thumbPath = storedThumb.relativePath;
    } catch {
      // Best-effort — the full original above is still persisted even if the
      // thumb encode fails (e.g. an unusual/corrupt still).
    }
  }

  return apiJson({
    url: thumbPath ? durableGalleryThumbUrl(entryId, index) : undefined,
    originalUrl: durableGalleryOriginalUrl(entryId, index),
    path: thumbPath,
    originalPath: original.relativePath,
  });
}

/**
 * The identity lock written, linked first to what it was saved from (kept-copy-server.ts): held
 * while that is. One that can't be linked isn't saved; the one before it stays.
 */
function keepIdentityLock(
  userId: string | null,
  source: { url?: string; entryId?: string },
  file: { buffer: Buffer; contentType?: string; filename?: string }
): NextResponse {
  try {
    linkIdentityLock(userId, source, file.buffer);
  } catch {
    return apiError(adultRegisterUnreadableSaveMessage('picture', false), 503, {
      adultRegisterUnreadable: true,
    });
  }
  persistIdentityFile({ userId, ...file });
  return apiJson({
    url: '/api/gallery/media/identity',
    path: `identity/${userId || '_global'}/lock`,
  });
}

async function persistIdentityFromViewParams(
  request: Request,
  body: PersistJsonBody
): Promise<NextResponse> {
  const userId = resolveMediaUserId(request);
  if (isAuthEnabled() && !userId) {
    return apiError('Sign in required.', 401);
  }
  const filename = sanitizeComfyViewFilename(body.filename ?? '');
  const subfolder = sanitizeComfyViewSubfolder(body.subfolder ?? '');
  const type = normalizeComfyViewType(body.type?.trim() || 'output');
  const fetched = await fetchEngineOutputBuffer({
    engineId: body.engineId,
    engineUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl : undefined,
    promptId: body.promptId,
    filename,
    subfolder,
    type,
    reader: comfyReaderOf(request),
  });
  if (!fetched) {
    return apiJson({ skipped: true, reason: 'not-available' });
  }
  const readEngine = body.engineId?.trim() ?? '';
  const engine = isOwnedEngineId(readEngine) ? readEngine : 'comfyui';
  const entryId = body.galleryEntryId?.trim();
  return keepIdentityLock(
    userId,
    {
      url: `/api/${engine}/view?${new URLSearchParams({ filename, subfolder, type })}`,
      ...(entryId ? { entryId } : {}),
    },
    { buffer: fetched.buffer, contentType: fetched.contentType, filename }
  );
}

export async function POST(request: Request) {
  if (!isServerStorageEnabled()) {
    return apiJson({ skipped: true, reason: 'storage-disabled' });
  }

  const contentType = request.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('multipart/form-data')) {
      const userId = resolveMediaUserId(request);
      if (isAuthEnabled() && !userId) {
        return apiError('Sign in required.', 401);
      }
      const form = await request.formData();
      const kind = String(form.get('kind') ?? 'identity');
      if (kind === 'original') {
        return await persistUploadedOriginal(request, form);
      }
      if (kind !== 'identity') {
        return apiError('Multipart persist only supports identity or original.', 400);
      }
      const file = form.get('file');
      if (!(file instanceof Blob) || file.size === 0) {
        return apiError('Identity file is required.', 400);
      }
      const filename =
        (typeof form.get('filename') === 'string' && form.get('filename')?.toString().trim()) ||
        (file instanceof File ? file.name : 'identity.png');
      const buffer = Buffer.from(await file.arrayBuffer());
      return keepIdentityLock(
        userId,
        {},
        { buffer, contentType: file.type || 'application/octet-stream', filename }
      );
    }

    const body = (await request.json()) as PersistJsonBody;
    if (body.kind === 'film-job') {
      return await persistServerFilm(request, body);
    }
    if (body.kind === 'identity') {
      return await persistIdentityFromViewParams(request, body);
    }
    return await persistAutoFromViewParams(request, body);
  } catch (error) {
    if (isComfyFileRefused(error)) return apiError('Not found.', 404);
    return apiError(error instanceof Error ? error.message : 'Persist failed.', 502);
  }
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/gallery/media/persist');
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}
