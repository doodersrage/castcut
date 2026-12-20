import fs from 'node:fs';
import { refuseUntracedWaitingShots } from '@/lib/adult/untraced-egress-server';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { apiError, apiJson, apiMethodNotAllowed, apiOptions } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { parseFilmAssembleRequest } from '@/lib/video/assemble-request';
import {
  adultHeldIndexFor,
  refuseAdultHeldShots,
  refuseHeldFilmDownload,
} from '@/lib/gallery/adult-held-server';
import { isServerFilmEncodeAvailable } from '@/lib/video/server-encode';
import { cutRenderQueue } from '@/lib/film/cut-render-queue-server';
import { filmJobToRebuild, type FilmJobRecord } from '@/lib/video/film-job';
import { readFilmJobOfEntry } from '@/lib/video/film-job-server';
import {
  CUT_RENDER_KEEP_MS,
  cutRenderFilename,
  publicCutRender,
  visibleCutRenders,
  type CutRender,
} from '@/lib/film/cut-render-queue';

/**
 * Cut's render queue (cut-render-queue-server.ts): GET the list (or `?id=…&download=film|stems`),
 * POST a render to line up, DELETE `?id=…` to take one out.
 *
 * POST `{ rebuild: { entryId } | { renderId }, label?, filename? }` lines a film up again from the
 * job that made it (film-job.ts): a film kept on the Cast (its Gallery entry's id), or a finished
 * render. 404 for a film without a kept job (one made before jobs were kept).
 */

export const runtime = 'nodejs';

/** null: sign-in off (everyone's queue); a user's id; or a 401 to send back. */
function whose(request: Request): { userId: string | null } | Response {
  if (!isAuthEnabled()) return { userId: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { userId: user.id };
}

function owns(entry: CutRender | null, userId: string | null): entry is CutRender {
  return Boolean(entry) && (userId === null || entry!.userId === userId);
}

export async function OPTIONS() {
  return apiOptions('GET, POST, DELETE, OPTIONS');
}

export async function GET(request: Request) {
  const who = whose(request);
  if (who instanceof Response) return who;
  const url = new URL(request.url);
  const queue = cutRenderQueue();
  const id = url.searchParams.get('id')?.trim();
  const which = url.searchParams.get('download');
  if (id && (which === 'film' || which === 'stems')) {
    const entry = await queue.get(id);
    const file = owns(entry, who.userId) ? await queue.filePath(id, which) : null;
    const stat = file ? await fs.promises.stat(file).catch(() => null) : null;
    if (!entry || !file || !stat) return apiError('That render is not here any more.', 404);
    // Checked again as it leaves, against its owner's list: a shot withheld since it rendered
    // holds it; one lined up by an earlier version (nothing kept to check) doesn't leave.
    const held = refuseHeldFilmDownload(entry.userId ?? null, entry.adultRefs);
    if (held) return held;
    const name =
      which === 'stems'
        ? `${entry.filename}-stems.zip`
        : `${entry.filename}.${entry.extension ?? 'mp4'}`;
    const type =
      which === 'stems'
        ? 'application/zip'
        : entry.extension === 'mov'
          ? 'video/quicktime'
          : 'video/mp4';
    // Streamed: a ProRes master runs to gigabytes.
    const body = Readable.toWeb(fs.createReadStream(file)) as ReadableStream<Uint8Array>;
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Length': String(stat.size),
        // entry.filename is kept safe (cutRenderFilename): no quotes or folders.
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  }
  const list = visibleCutRenders(await queue.list(), who.userId).map(publicCutRender);
  return apiJson({ ok: true, renders: list, keepMs: CUT_RENDER_KEEP_MS });
}

export async function POST(request: Request) {
  const who = whose(request);
  if (who instanceof Response) return who;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const origin = new URL(request.url).origin;
  const queue = cutRenderQueue();
  let rebuilt: FilmJobRecord | null = null;
  if (body.rebuild && typeof body.rebuild === 'object') {
    const ask = body.rebuild as { entryId?: unknown; renderId?: unknown };
    if (typeof ask.entryId === 'string' && ask.entryId.trim()) {
      rebuilt = await readFilmJobOfEntry({ userId: who.userId, entryId: ask.entryId.trim() });
    } else if (typeof ask.renderId === 'string' && ask.renderId.trim()) {
      const id = ask.renderId.trim();
      rebuilt = owns(await queue.get(id), who.userId) ? await queue.job(id) : null;
    }
    if (!rebuilt) return apiError('That film has no kept job to rebuild it from.', 404);
  }
  const film = rebuilt
    ? filmJobToRebuild(rebuilt, { requestOrigin: origin, userId: who.userId })
    : body.request && typeof body.request === 'object'
      ? parseFilmAssembleRequest(body.request as Record<string, unknown>, {
          requestOrigin: origin,
          userId: who.userId,
        })
      : null;
  if (!film) return apiError('Include at least one shot with url and kind.', 400);
  // One no one could be traced to waits for its picture check first (untraced-egress-server.ts):
  // asked before the held list, so the refusal says why.
  const waiting = await refuseUntracedWaitingShots(
    [...film.shots, { url: film.logo?.url }],
    { userId: who.userId, requestOrigin: new URL(request.url).origin },
    'film'
  );
  if (waiting) return waiting;
  // A shot the adult check hasn't passed never goes into a film (adult-held-server.ts).
  const held = refuseAdultHeldShots(adultHeldIndexFor(who.userId), film.shots, 'film', [
    { url: film.logo?.url },
  ]);
  if (held) return held;
  if (!(await isServerFilmEncodeAvailable())) {
    return apiError(
      'The render queue needs the server encode (ffmpeg), and it isn’t available.',
      503
    );
  }
  const entry = await queue.add({
    label: typeof body.label === 'string' ? body.label : rebuilt ? 'Film, rebuilt' : 'Film',
    filename: cutRenderFilename(body.filename),
    request: film,
    userId: who.userId,
    origin,
  });
  return apiJson({ ok: true, render: publicCutRender(entry) }, { status: 202 });
}

export async function DELETE(request: Request) {
  const who = whose(request);
  if (who instanceof Response) return who;
  const id = new URL(request.url).searchParams.get('id')?.trim() ?? '';
  const queue = cutRenderQueue();
  if (!owns(await queue.get(id), who.userId)) return apiError('No such render.', 404);
  const result = await queue.remove(id);
  if (result === 'running')
    return apiError('It is rendering now; it can be removed when done.', 409);
  return apiJson({ ok: true });
}

export function PUT() {
  return apiMethodNotAllowed(['GET', 'POST', 'DELETE'], '/api/cut/renders');
}
