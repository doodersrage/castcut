import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { clipSoundAddressOk, clipSoundEntryIdOk } from '@/lib/film/clip-sound-address';
import { readClipSoundTracks, type ClipSoundQuery } from '@/lib/film/clip-sound-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';
export const maxDuration = 120;

const MAX_CLIPS = 60;

export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/film/clip-sound');
}

/**
 * POST { clips: [{ key, url, entryId? }] } → { sound: { key: true | false | null } } (null:
 * unknown). Signed in when sign-in is on; files read as that user (fetchFilmShotBytes: the owner
 * rule and the picture verdict). A clip whose address isn't one of Castcut's own media routes is
 * left out of the answer (unknown).
 */
async function handlePost(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  let body: { clips?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const clips: ClipSoundQuery[] = (Array.isArray(body.clips) ? body.clips : [])
    .slice(0, MAX_CLIPS)
    .flatMap(entry => {
      const record = (entry ?? {}) as Record<string, unknown>;
      const key = typeof record.key === 'string' ? record.key.slice(0, 200) : '';
      const url = typeof record.url === 'string' ? record.url.trim() : '';
      const entryId = typeof record.entryId === 'string' ? record.entryId.trim() : '';
      // Castcut's own media routes only (clipSoundAddressOk); anything else is not read.
      if (!key || !clipSoundAddressOk(url)) return [];
      return [{ key, url, ...(entryId && clipSoundEntryIdOk(entryId) ? { entryId } : {}) }];
    });
  if (!clips.length) return apiJson({ sound: {} });
  const sound = await readClipSoundTracks(clips, {
    userId: user?.id ?? null,
    requestOrigin: new URL(request.url).origin,
  });
  return apiJson({ sound });
}

/** Stops when the page goes away (issue #142): its ffmpeg runs are killed, its files removed. */
export const POST = stopsWithPage(handlePost);
