import {
  keptUnusedLeftOutMessage,
  keptWaitingWithoutEntryMessage,
  tooLargeLeftOutMessage,
} from '@/lib/storage/backup-left-out-notes';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import {
  comfyRefFromViewUrl,
  MEDIA_BACKUP_MAX_COMFY_FILES,
  type ComfyFileRef,
} from '@/lib/storage/media-backup-refs';
import { mediaBackupComfyUrl, mediaBackupRequestOwner } from '@/lib/storage/media-backup-route';
import { adultHeldIndexForShots } from '@/lib/gallery/adult-held-server';
import {
  adultHeldLeftOutMessage,
  couldNotCheckLeftOutMessage,
  adultLegacyFilmCount,
  adultLegacyFilmNote,
  adultRegisterUnreadableMessage,
} from '@/lib/gallery/adult-check';
import {
  createMediaBackupTicket,
  mediaBackupLeavesOut,
  mediaBackupDownload,
  readMediaBackupResult,
  takeMediaBackupTicket,
} from '@/lib/storage/media-backup-server';
import { keptWithoutEntryMessage, untracedLeftOutMessage } from '@/lib/adult/untraced-waiting';
import {
  refreshPictureCheckReady,
  withPictureCheckState,
} from '@/lib/adult/picture-check-ready-server';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { comfyReaderOf } from '@/lib/comfyui/file-read-server';
import { PAGE_GONE_STATUS } from '@/lib/server/request-abort';
import { localDateStamp } from '@/lib/app/local-date';

export const runtime = 'nodejs';
export const maxDuration = 3600;

function cleanRefs(raw: unknown): ComfyFileRef[] {
  if (!Array.isArray(raw)) return [];
  const out: ComfyFileRef[] = [];
  for (const item of raw.slice(0, MEDIA_BACKUP_MAX_COMFY_FILES)) {
    if (!item || typeof item !== 'object') continue;
    const ref = item as Partial<ComfyFileRef>;
    const params = new URLSearchParams({
      filename: String(ref.filename ?? ''),
      subfolder: String(ref.subfolder ?? ''),
      type: String(ref.type ?? ''),
    });
    const clean = comfyRefFromViewUrl(`/view?${params.toString()}`);
    if (clean) out.push(clean);
  }
  return out;
}

function unreadableBackup(): Response {
  return apiError(adultRegisterUnreadableMessage('backup'), 503, { adultRegisterUnreadable: true });
}

/** POST { comfyFiles, comfyUrl? } → { url }: a one-time download link for the Pictures backup. */
export async function POST(request: Request) {
  const owner = mediaBackupRequestOwner(request);
  if (!owner) return apiError('Sign in required.', 401);
  let body: {
    comfyFiles?: unknown;
    comfyUrl?: string;
    galleryEntryIds?: unknown;
    browserIds?: unknown;
    castData?: unknown;
    filename?: unknown;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  // Pictures of takes the adult check hasn't passed are left out, and said (adult-check.ts); the
  // archive checks again as it is written. Every account's list is asked.
  const heldIndex = await adultHeldIndexForShots(owner, []);
  // The list can't be read: no backup until it can — said, not sent without its pictures.
  if (heldIndex.unreadable) return unreadableBackup();
  const askedFiles = cleanRefs(body.comfyFiles);
  // A Cast bundle: only its Gallery entries' copies, plus its data file.
  const askedIds = Array.isArray(body.galleryEntryIds)
    ? body.galleryEntryIds
        .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(id))
        .slice(0, 20_000)
    : undefined;
  // What the page itself links to, as for the Storage page's clean-up: tells which copies are unused.
  const browserIds = Array.isArray(body.browserIds)
    ? body.browserIds.filter((id): id is string => typeof id === 'string').slice(0, 100_000)
    : undefined;
  let comfyUrl: string;
  try {
    comfyUrl = mediaBackupComfyUrl(typeof body.comfyUrl === 'string' ? body.comfyUrl : undefined);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }
  // Left out and said: what the adult check hasn't passed, and what waits for its picture check.
  // The link keeps the whole list, so the archive judges, counts and records each again.
  const page = request.signal;
  const leftOut = await mediaBackupLeavesOut({
    owner,
    comfyUrl,
    comfyFiles: askedFiles,
    ...(askedIds ? { galleryEntryIds: askedIds } : {}),
    browserIds,
    heldIndex,
    reader: comfyReaderOf(request),
    signal: page,
  }).catch(error => {
    if (page.aborted) return null;
    throw error;
  });
  // The page went away while it was prepared: no download for no one.
  if (!leftOut || page.aborted) return new Response(null, { status: PAGE_GONE_STATUS });
  // Films the server can't check from their clips: said apart, with how many.
  const leftOutRefs = (askedIds ?? [])
    .filter(id => heldIndex.held({ entryId: id }))
    .map(entryId => ({ entryId }));
  const legacyFilms = adultLegacyFilmCount(heldIndex, leftOutRefs);
  const castData = typeof body.castData === 'string' ? body.castData : undefined;
  if (castData && castData.length > 64 * 1024 * 1024) {
    return apiError('That Cast is too large to bundle.', 413);
  }
  const filename =
    typeof body.filename === 'string'
      ? body.filename.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120)
      : undefined;
  if (leftOut.waiting > 0) await refreshPictureCheckReady();
  const message = [
    leftOut.held > 0 ? adultHeldLeftOutMessage(leftOut.held, 'item') : '',
    couldNotCheckLeftOutMessage(leftOut.notChecked, leftOut.again),
    adultLegacyFilmNote(heldIndex, leftOutRefs),
    withPictureCheckState(
      [
        untracedLeftOutMessage(
          leftOut.waiting - leftOut.noEntry,
          'item',
          leftOut.uploaded,
          leftOut.imported,
          leftOut.server
        ),
        keptWaitingWithoutEntryMessage(leftOut.noEntryPictures),
      ]
        .filter(Boolean)
        .join(' ')
    ),
    keptUnusedLeftOutMessage(leftOut.unused),
    tooLargeLeftOutMessage(leftOut.tooLarge),
    keptWithoutEntryMessage(leftOut.withoutEntry),
  ]
    .filter(Boolean)
    .join(' ');
  const ticket = createMediaBackupTicket({
    owner,
    comfyUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl : undefined,
    comfyFiles: askedFiles,
    ...(askedIds ? { galleryEntryIds: askedIds } : {}),
    browserIds,
    ...(castData ? { castData } : {}),
    ...(filename ? { filename } : {}),
    said: {
      message,
      held: leftOut.held,
      notChecked: leftOut.notChecked,
      waiting: leftOut.waiting,
      unused: leftOut.unused,
      tooLarge: leftOut.tooLarge,
    },
  });
  return apiJson({
    url: `/api/storage/media-backup?ticket=${ticket}`,
    comfyFiles: askedFiles.length - leftOut.comfyFiles,
    serverStorage: isServerStorageEnabled(),
    ...(leftOut.held > 0 ? { adultHeldLeftOut: leftOut.held } : {}),
    ...(leftOut.notChecked > 0 ? { couldNotCheckLeftOut: leftOut.notChecked } : {}),
    ...(leftOut.waiting > 0 ? { untracedWaitingLeftOut: leftOut.waiting } : {}),
    ...(leftOut.unused > 0 ? { unusedLeftOut: leftOut.unused } : {}),
    ...(leftOut.tooLarge > 0 ? { tooLargeLeftOut: leftOut.tooLarge } : {}),
    ...(leftOut.withoutEntry > 0 ? { withoutGalleryEntry: leftOut.withoutEntry } : {}),
    ...(message ? { message } : {}),
    ...(legacyFilms ? { adultLegacyFilms: legacyFilms } : {}),
  });
}

/**
 * GET ?ticket=… → the .tar, streamed. With &result=1: how that download came out, and what is
 * really in the file (known only once it is written).
 */
export async function GET(request: Request) {
  const owner = mediaBackupRequestOwner(request);
  if (!owner) return apiError('Sign in required.', 401);
  const params = new URL(request.url).searchParams;
  const id = params.get('ticket') ?? '';
  if (params.get('result')) {
    const result = readMediaBackupResult(id, owner);
    return result ? apiJson(result) : apiError('How that backup came out isn’t known.', 404);
  }
  // Asked again as it is downloaded (the ticket is kept for a try once it can be read).
  const heldIndex = await adultHeldIndexForShots(owner, []);
  if (heldIndex.unreadable) return unreadableBackup();
  const ticket = takeMediaBackupTicket(id, owner);
  if (!ticket) return apiError('This download link has expired. Start the backup again.', 410);
  let comfyUrl: string;
  try {
    comfyUrl = mediaBackupComfyUrl(ticket.comfyUrl);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }
  const day = localDateStamp();
  const stream = mediaBackupDownload(
    id,
    {
      owner,
      comfyUrl,
      comfyFiles: ticket.comfyFiles,
      galleryEntryIds: ticket.galleryEntryIds,
      browserIds: ticket.browserIds,
      castData: ticket.castData,
      // Each ComfyUI file as /api/comfyui/view gives it to this account (file-read-server.ts):
      // someone else's is left out, and so is one the adult verdict refuses.
      reader: comfyReaderOf(request),
    },
    ticket.said
  );
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-tar',
      'Content-Disposition': `attachment; filename="${ticket.filename || `castcut-pictures-${day}`}.tar"`,
      'Cache-Control': 'no-store',
    },
  });
}

export async function OPTIONS() {
  return apiMethodNotAllowed(['GET', 'POST'], '/api/storage/media-backup');
}
