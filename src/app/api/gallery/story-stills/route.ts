import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { adultRegisterUnreadableSaveMessage } from '@/lib/gallery/adult-check';
import { copyGalleryEntryMedia } from '@/lib/gallery/media-cleanup-server';
import {
  durableOriginalRelativePath,
  galleryOriginalExists,
  readGalleryOriginalFile,
} from '@/lib/gallery/media-store';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { isAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import {
  dropGalleryHoldStub,
  galleryEntryRowById,
  galleryEntryRowByPromptId,
  holdGalleryEntryOnServer,
} from '@/lib/sqlite/gallery';
import { storyStillSource, type StoryStillStatus } from '@/lib/gallery/story-still-source';

export const runtime = 'nodejs';

/** At most this many stills looked up at once (a script has a few dozen shots). */
const MAX_LOOKUP = 300;

type Body = {
  action?: unknown;
  stills?: unknown;
  url?: unknown;
  promptId?: unknown;
};

/**
 * Story stills a shot couldn't carry (Story brief item 1, the owner's option 1), always the
 * caller's own:
 *
 * - `{ action: 'status', stills: [{ url, promptId? }] }` → `{ statuses: { [url]: { status,
 *   promptId? } } }`. A kept copy (`/api/gallery/media/<id>`) is `in-gallery` while a row for
 *   that id is there, `removed` when only its copy is left, `missing` when neither is; a ComfyUI
 *   file is `in-gallery` when a row has its prompt id, else `not-in-gallery`. Read on the server,
 *   not from the page's list (that is cut at 5,000 entries).
 * - `{ action: 'keep', url, promptId? }` → Check and keep's server half. An entry already there:
 *   `{ status: 'in-gallery', promptId }`. A removed kept copy: a new entry id, held for the adult
 *   check on the server **before** its copy is written (never served before the check, as an
 *   upload — media/persist), then the copy → `{ status: 'copied', id, originalUrl,
 *   originalPath, filename? }`. A copy that can't be made takes the hold back → `{ status:
 *   'missing' }`. A ComfyUI file with no entry → `{ status: 'comfy' }`: the page adds the entry
 *   on the file (its /api/comfyui/view untraced-file check holds it meanwhile).
 */
export async function POST(request: Request) {
  let userId: string | null = null;
  if (isAuthEnabled()) {
    const user = resolveRequestUser(request);
    if (!user?.enabled) return apiError('Sign in required.', 401);
    userId = user.id;
  }
  const owner = userId?.trim() || '';
  let body: Body = {};
  try {
    body = (await request.json()) as Body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }

  if (body.action === 'status') {
    if (!Array.isArray(body.stills)) return apiError('stills is a list.', 400);
    const statuses: Record<string, { status: StoryStillStatus; promptId?: string }> = {};
    for (const raw of body.stills.slice(0, MAX_LOOKUP)) {
      if (!raw || typeof raw !== 'object') continue;
      const { url, promptId } = raw as { url?: unknown; promptId?: unknown };
      if (typeof url !== 'string' || statuses[url]) continue;
      const source = storyStillSource(url);
      if (!source) continue;
      if (source.kind === 'kept') {
        const row = galleryEntryRowById(owner, source.entryId);
        statuses[url] = row
          ? { status: 'in-gallery', ...(row.promptId ? { promptId: row.promptId } : {}) }
          : { status: galleryOriginalExists(userId, source.entryId) ? 'removed' : 'missing' };
        continue;
      }
      const row = typeof promptId === 'string' ? galleryEntryRowByPromptId(owner, promptId) : null;
      statuses[url] = row
        ? { status: 'in-gallery', promptId: row.promptId }
        : { status: 'not-in-gallery' };
    }
    return apiJson({ statuses });
  }

  if (body.action === 'keep') {
    if (typeof body.url !== 'string') return apiError('url is the still.', 400);
    const source = storyStillSource(body.url);
    if (!source) return apiError('Not a Story still this app keeps.', 400);
    if (source.kind === 'comfy') {
      const row =
        typeof body.promptId === 'string' ? galleryEntryRowByPromptId(owner, body.promptId) : null;
      return apiJson(row ? { status: 'in-gallery', promptId: row.promptId } : { status: 'comfy' });
    }
    const row = galleryEntryRowById(owner, source.entryId);
    if (row) {
      return apiJson(
        row.promptId ? { status: 'in-gallery', promptId: row.promptId } : { status: 'missing' }
      );
    }
    if (!isServerStorageEnabled() || !galleryOriginalExists(userId, source.entryId)) {
      return apiJson({ status: 'missing' });
    }
    const id = crypto.randomUUID();
    // Held before the copy is written: the copy is never served as clear, even for a moment.
    try {
      holdGalleryEntryOnServer(owner, id);
    } catch (error) {
      if (!isAdultRegisterUnreadable(error)) throw error;
      return apiError(adultRegisterUnreadableSaveMessage('upload', false), 503, {
        adultRegisterUnreadable: true,
      });
    }
    if (!copyGalleryEntryMedia({ userId, from: source.entryId, to: id })) {
      dropGalleryHoldStub(owner, id);
      return apiJson({ status: 'missing' });
    }
    const filename = readGalleryOriginalFile({ userId, entryId: id })?.filename;
    return apiJson({
      status: 'copied',
      id,
      originalUrl: `/api/gallery/media/${encodeURIComponent(id)}?variant=original`,
      originalPath: durableOriginalRelativePath(userId, id),
      ...(filename ? { filename } : {}),
    });
  }

  return apiError("action is 'status' or 'keep'.", 400);
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/gallery/story-stills');
}
