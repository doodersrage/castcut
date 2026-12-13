import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { apiError, apiJson, apiOptions } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { soundLineLevelsShots } from '@/lib/clip/sound-line-raise';
import { fetchedShotFiles, planFilmSoundLineRaises } from '@/lib/clip/sound-line-raise-server';
import { filmTempOsDir, resolveFfmpegBinary } from '@/lib/video/server-encode';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';
export const maxDuration = 240;

export async function OPTIONS() {
  return apiOptions('POST, OPTIONS');
}

/**
 * Cut's monitor: each shot's sound-only raise (sound-line-raise.ts), worked out as the film
 * build works it out, so the monitor plays what the film will (useCutPreview.ts).
 */
async function handlePost(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) {
    return apiError('Authentication required.', 401);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const shots = soundLineLevelsShots((body as { shots?: unknown } | null)?.shots);
  if (!shots) return apiError('Include the cut’s shots.', 400);
  const ffmpeg = await resolveFfmpegBinary();
  // No ffmpeg: nothing is raised (the film build has none to raise with either).
  if (!ffmpeg) return apiJson({ ok: true, raises: shots.map(() => null) });
  const dir = path.join(
    /* turbopackIgnore: true */ filmTempOsDir(),
    `sound-levels-${randomUUID()}`
  );
  await fs.mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  try {
    const plan = await planFilmSoundLineRaises({
      ffmpeg,
      shots,
      fileOf: fetchedShotFiles({
        shots,
        dir,
        requestOrigin: new URL(request.url).origin,
        userId: user?.id ?? null,
      }),
      stopWithPage: true,
    });
    return apiJson({ ok: true, raises: plan.raises });
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ dir, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

/** Stops when the page goes away (issue #142): its fetches stop, its temp files removed. */
export const POST = stopsWithPage(handlePost);
