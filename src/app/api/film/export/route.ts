import fs from 'node:fs';
import { refuseUntracedWaitingShots } from '@/lib/adult/untraced-egress-server';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { apiError, apiJson, apiOptions } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { isCutRecipe } from '@/lib/video/cut-recipe';
import { buildFilmNleExport } from '@/lib/film/nle-export-server';
import { titledShots } from '@/lib/adult/film-sounds';
import { refuseHeldFilmDownload, refuseHeldFilmFor } from '@/lib/gallery/adult-held-server';
import { adultFilmRefsOf, type AdultFilmRefs } from '@/lib/gallery/adult-check';
import { filmAsAsked, filmContents } from '@/lib/adult/inline-sounds-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';
export const maxDuration = 600;

type Ready = {
  zipPath: string;
  dir: string;
  filename: string;
  owner: string;
  expires: number;
  /** Whose adult list it is checked against (null without sign-in). */
  adultOwner: string | null;
  /** Its shots and logo, checked again as it is downloaded. */
  adultRefs?: AdultFilmRefs;
  /** The shots and the music really in it, asked about in full as it is downloaded. */
  packed?: AdultFilmRefs;
};
const ready = new Map<string, Ready>();

function owner(request: Request): string | null {
  if (!isAuthEnabled()) return '_global';
  const user = resolveRequestUser(request);
  return user?.enabled ? user.id : null;
}

function drop(id: string): void {
  const entry = ready.get(id);
  ready.delete(id);
  if (entry) void fs.promises.rm(entry.dir, { recursive: true, force: true }).catch(() => {});
}

export async function OPTIONS() {
  return apiOptions('GET, POST, OPTIONS');
}

/** POST { recipe, name } → { url }: a film's cut as an editor package (FCPXML, EDL, SRT, media). */
async function handlePost(request: Request) {
  const who = owner(request);
  if (!who) return apiError('Sign in required.', 401);
  let body: { recipe?: unknown; name?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  if (!isCutRecipe(body.recipe) || body.recipe.shots.length === 0) {
    return apiError('This film has no cut recipe to export (cut before 2.6).', 400);
  }
  if (body.recipe.shots.length > 120) return apiError('Too many shots.', 400);
  // One no one could be traced to waits for its picture check first (untraced-egress-server.ts):
  // asked before the held list, so the refusal says why.
  const waiting = await refuseUntracedWaitingShots(
    [...body.recipe.shots, { url: body.recipe.logo?.url }],
    { userId: isAuthEnabled() ? who : null, requestOrigin: new URL(request.url).origin },
    'editor package',
    { forOwner: true }
  );
  if (waiting) return waiting;
  // An editor package never carries a shot the adult check hasn't passed (adult-held-server.ts).
  const held = await refuseHeldFilmFor(
    isAuthEnabled() ? who : null,
    body.recipe,
    'editor package',
    true
  );
  if (held) return held;
  const name =
    typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : 'Castcut film';
  const now = Date.now();
  for (const [id, entry] of ready) if (entry.expires < now) drop(id);
  try {
    const built = await buildFilmNleExport({
      recipe: body.recipe,
      name,
      userId: isAuthEnabled() ? who : null,
      requestOrigin: new URL(request.url).origin,
    });
    if (request.signal.aborted) {
      // Built as the page went away: nobody gets its id, so its folder goes now (stopsWithPage
      // answers the empty 499).
      await fs.promises.rm(built.dir, { recursive: true, force: true }).catch(() => {});
      return apiError('The page went away.', 499);
    }
    const asked = await filmAsAsked(body.recipe, isAuthEnabled() ? who : null);
    const id = randomUUID();
    ready.set(id, {
      zipPath: built.zipPath,
      dir: built.dir,
      filename: built.zipPath.split('/').pop() || 'castcut-film.zip',
      owner: who,
      expires: now + 30 * 60_000,
      adultOwner: isAuthEnabled() ? who : null,
      adultRefs: adultFilmRefsOf(
        titledShots(asked.shots),
        body.recipe.logo?.url,
        asked.sounds,
        await filmContents(body.recipe, asked)
      ),
      packed: adultFilmRefsOf(
        titledShots(asked.shots)
          .filter((_, at) => built.packed.shots.includes(at))
          .map(({ url, cutFrom, entryId, title }) => ({ url, cutFrom, entryId, title })),
        null,
        built.packed.music ? [{ url: body.recipe.audioBedUrl }] : []
      ),
    });
    return apiJson({
      url: `/api/film/export?id=${id}`,
      shots: built.shots,
      skipped: built.skipped,
      ...(body.recipe.audioBedUrl?.trim() && !built.packed.music ? { musicLeftOut: true } : {}),
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Could not export the film.', 500);
  }
}

const expired = () => apiError('This export link has expired.', 410);

/** GET ?id=… → the zip, once. */
export async function GET(request: Request) {
  const who = owner(request);
  if (!who) return apiError('Sign in required.', 401);
  const id = new URL(request.url).searchParams.get('id') ?? '';
  const entry = ready.get(id);
  if (!entry || entry.owner !== who) return expired();
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(entry.zipPath);
  } catch (error) {
    // Not there any more: its link has expired. Not read this once: the link and the file stay.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return apiError("The package couldn't be read just now. Try again in a minute.", 503);
    }
    drop(id);
    return expired();
  }
  // Checked again as it leaves: a shot withheld since the package was made holds it.
  const held = await refuseHeldFilmDownload(
    entry.adultOwner,
    entry.adultRefs,
    'editor package',
    true,
    entry.packed
  );
  if (held) {
    // An unreadable list may read again: the link is kept for another try. Held: it is spent.
    if (held.status !== 503) drop(id);
    return held;
  }
  ready.delete(id);
  const stream = fs.createReadStream(entry.zipPath);
  stream.on(
    'close',
    () => void fs.promises.rm(entry.dir, { recursive: true, force: true }).catch(() => {})
  );
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(stat.size),
      'Content-Disposition': `attachment; filename="${entry.filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}

/** Stops when the page goes away (issue #142): its ffmpeg runs are killed, their temp files removed. */
export const POST = stopsWithPage(handlePost);
