import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import {
  comfyRefFromViewUrl,
  MEDIA_BACKUP_MAX_COMFY_FILES,
  type ComfyFileRef,
} from '@/lib/storage/media-backup-refs';
import { mediaBackupComfyUrl, mediaBackupRequestOwner } from '@/lib/storage/media-backup-route';
import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import {
  adultHeldLeftOutMessage,
  adultLegacyFilmCount,
  adultLegacyFilmNote,
  adultRegisterUnreadableMessage,
} from '@/lib/gallery/adult-check';
import {
  comfyRefViewUrl,
  createMediaBackupTicket,
  mediaBackupWebStream,
  takeMediaBackupTicket,
} from '@/lib/storage/media-backup-server';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { comfyReaderOf } from '@/lib/comfyui/file-read-server';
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
    castData?: unknown;
    filename?: unknown;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  // Pictures of takes the adult check hasn't passed are left out, and said (adult-check.ts); the
  // archive checks again as it is written.
  const heldIndex = adultHeldIndexFor(owner);
  // The list can't be read: no backup until it can — said, not sent without its pictures.
  if (heldIndex.unreadable) return unreadableBackup();
  const askedFiles = cleanRefs(body.comfyFiles);
  const comfyFiles = askedFiles.filter(ref => !heldIndex.held({ url: comfyRefViewUrl(ref) }));
  // A Cast bundle: only its Gallery entries' copies, plus its data file.
  const askedIds = Array.isArray(body.galleryEntryIds)
    ? body.galleryEntryIds
        .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(id))
        .slice(0, 20_000)
    : undefined;
  const galleryEntryIds = askedIds?.filter(id => !heldIndex.held({ entryId: id }));
  const adultHeldLeftOut =
    askedFiles.length -
    comfyFiles.length +
    (askedIds?.length ?? 0) -
    (galleryEntryIds?.length ?? 0);
  // Films the server can't check from their clips: said apart, with how many.
  const leftOutRefs = (askedIds ?? [])
    .filter(id => !galleryEntryIds?.includes(id))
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
  const ticket = createMediaBackupTicket({
    owner,
    comfyUrl: typeof body.comfyUrl === 'string' ? body.comfyUrl : undefined,
    comfyFiles,
    ...(galleryEntryIds ? { galleryEntryIds } : {}),
    ...(castData ? { castData } : {}),
    ...(filename ? { filename } : {}),
  });
  return apiJson({
    url: `/api/storage/media-backup?ticket=${ticket}`,
    comfyFiles: comfyFiles.length,
    serverStorage: isServerStorageEnabled(),
    ...(adultHeldLeftOut > 0
      ? {
          adultHeldLeftOut,
          message: [
            adultHeldLeftOutMessage(adultHeldLeftOut),
            adultLegacyFilmNote(heldIndex, leftOutRefs),
          ]
            .filter(Boolean)
            .join(' '),
          ...(legacyFilms ? { adultLegacyFilms: legacyFilms } : {}),
        }
      : {}),
  });
}

/** GET ?ticket=… → the .tar, streamed. */
export async function GET(request: Request) {
  const owner = mediaBackupRequestOwner(request);
  if (!owner) return apiError('Sign in required.', 401);
  // Asked again as it is downloaded (the ticket is kept for a try once it can be read).
  const heldIndex = adultHeldIndexFor(owner);
  if (heldIndex.unreadable) return unreadableBackup();
  const ticket = takeMediaBackupTicket(
    new URL(request.url).searchParams.get('ticket') ?? '',
    owner
  );
  if (!ticket) return apiError('This download link has expired. Start the backup again.', 410);
  let comfyUrl: string;
  try {
    comfyUrl = mediaBackupComfyUrl(ticket.comfyUrl);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Invalid ComfyUI URL.', 400);
  }
  const day = localDateStamp();
  const stream = mediaBackupWebStream({
    owner,
    comfyUrl,
    comfyFiles: ticket.comfyFiles,
    galleryEntryIds: ticket.galleryEntryIds,
    castData: ticket.castData,
    heldIndex,
    // Each ComfyUI file as /api/comfyui/view gives it to this account (file-read-server.ts):
    // someone else's is left out, and so is one the adult verdict refuses.
    reader: comfyReaderOf(request),
  });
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
