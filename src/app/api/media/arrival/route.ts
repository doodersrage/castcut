import { appRelativePath } from '@/lib/server/url-safety';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { pictureKey } from '@/lib/media/arrival-server';
import { arrivalNote, readArrival } from '@/lib/media/arrival-record-server';
import { loadPictureAsStored } from '@/lib/media/picture-io-server';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';

export const runtime = 'nodejs';

/** The app's own picture paths only (its media, its ComfyUI proxy): never another host. */

/**
 * GET ?url=<a picture's app path> → what arriving did to it (arrival-record-server.ts): the note
 * a plate or photo shows ("colour corrected from its profile on …"), or none. Looked up by the
 * picture's bytes, so the original and its working copy both find it.
 */
export async function GET(request: Request) {
  const url = appRelativePath(new URL(request.url).searchParams.get('url'));
  if (!url) return apiError('url must be one of the app’s own picture paths.', 400);
  const userId = isAuthEnabled() ? (resolveRequestUser(request)?.id ?? null) : null;
  // A ComfyUI file this account may not have is not there (file-read-server.ts).
  const unreadable = await refuseUnreadableComfyUrls(comfyReaderOf(request), [url]);
  if (unreadable) return unreadable;
  const blob = await loadPictureAsStored(url, { userId }).catch(() => null);
  if (!blob) return apiJson({ note: '', record: null });
  const record = await readArrival(pictureKey(new Uint8Array(await blob.arrayBuffer())));
  return apiJson({ note: arrivalNote(record), record });
}

export function POST() {
  return apiMethodNotAllowed(['GET'], '/api/media/arrival');
}
