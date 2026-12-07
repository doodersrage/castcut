/**
 * The episode writer as a server job (writer-job-server.ts): the screenplay written scene by scene
 * on the server, so the page can close.
 * - `GET ?id=` → `{ job }`; `GET ?castId=` → `{ job }`, the Cast's latest not yet kept (or null)
 * - `POST { action: 'start', castId, sheet, base, outline, written, notes, bible, autopilot?, … }`
 *   → `{ job }` (`autopilot`: { pilot, mood?, cast, inUse, adult, follows? } — handed on when written)
 *   (409 while this person's writer is already writing)
 * - `POST { action: 'stop' | 'keep', id }` → `{ job }`
 */
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { normalizeScriptBible } from '@/lib/day/script-bible';
import { normalizeFallbackTally } from '@/lib/llm/fallback-tally';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import { autopilotHandOnFrom } from '@/lib/day/autopilot-input';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { resolveStorageUser } from '@/lib/storage/storage-user';
import { outlineFrom } from '@/lib/day/script-episode-server';
import {
  getWriterJob,
  keepWriterJob,
  latestWriterJob,
  runningWriterJob,
  startWriterJob,
  stopWriterJob,
  writerJobOwner,
  type WriterHandOn,
} from '@/lib/day/writer-job-server';
import { EPISODE_SCENES_MAX } from '@/lib/day/episode-writer';

export const runtime = 'nodejs';

/** A start's body at most: the cast's notes, the bible and every scene written so far. */
const START_BODY_MAX = 2 * 1024 * 1024;
const SHEET_MAX = 16 * 1024;
const BASE_MAX = 64 * 1024;
const SCENE_MAX = 40_000;

/** The signed-in person (null with sign-in off), or the 401 to send. */
function ownerOf(request: Request): { owner: string | null } | Response {
  if (!isAuthEnabled()) return { owner: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { owner: user.id };
}

const sizeOf = (value: unknown) => JSON.stringify(value ?? null).length;

function strings(value: unknown, max: number): string[] {
  return (Array.isArray(value) ? value : [])
    .slice(0, EPISODE_SCENES_MAX)
    .map(entry => (typeof entry === 'string' ? entry.slice(0, max) : ''));
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function GET(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const url = new URL(request.url);
  const id = url.searchParams.get('id')?.trim();
  if (id) {
    const owner = writerJobOwner(id);
    if (owner === undefined || (owner !== null && owner !== who.owner)) {
      return apiError('Writer job not found.', 404);
    }
    return apiJson({ job: getWriterJob(id) });
  }
  const castId = url.searchParams.get('castId')?.trim();
  if (!castId) return apiError('Ask for a job id or a Cast.', 400);
  return apiJson({ job: latestWriterJob(who.owner, castId.slice(0, 200)) });
}

export async function POST(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const raw = await request.text();
  if (raw.length > START_BODY_MAX) return apiError('Too much to write from.', 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }

  if (body.action === 'stop' || body.action === 'keep') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const owner = id ? writerJobOwner(id) : undefined;
    if (owner === undefined || (owner !== null && owner !== who.owner)) {
      return apiError('Writer job not found.', 404);
    }
    return apiJson({ job: body.action === 'stop' ? stopWriterJob(id) : keepWriterJob(id) });
  }
  if (body.action !== 'start') return apiError('Unknown action.', 400);

  const castId = typeof body.castId === 'string' ? body.castId.trim().slice(0, 200) : '';
  if (!castId) return apiError('Pick the Cast first.', 400);
  const outline = outlineFrom(body.outline);
  if (!outline) return apiError('Write the outline first.', 400);
  const base = record(body.base);
  if (!base || sizeOf(base) > BASE_MAX) return apiError('What to write with is missing.', 400);
  const sheet = record(body.sheet) ?? {};
  if (sizeOf(sheet) > SHEET_MAX) return apiError('Too much to write from.', 413);
  const bible = normalizeScriptBible(body.bible);
  if (!bible) return apiError('The story bible is missing.', 400);
  const written = strings(body.written, SCENE_MAX).slice(0, outline.scenes.length);
  const notes = strings(body.notes, 4000).slice(0, written.length);
  const seriesHappened =
    typeof body.seriesHappened === 'number' && body.seriesHappened >= 0
      ? Math.min(Math.floor(body.seriesHappened), bible.happened.length)
      : 0;

  // The autopilot chosen at the start: it starts by itself when the last scene is written. It keeps
  // the script on the server, so without server storage the page's Make the episode does it.
  let handOn: WriterHandOn | undefined;
  const asked = record(body.autopilot);
  if (asked && isServerStorageEnabled()) {
    const userId = resolveStorageUser(request);
    if (isAuthEnabled() && !userId) return apiError('Sign in required.', 401);
    const from = autopilotHandOnFrom(asked);
    if (from.adult && !isNsfwGeneratorEnabledServer()) {
      return apiError('Adult writing is off on this server (its adult content setting).', 403);
    }
    const follows = typeof asked.follows === 'string' ? asked.follows.trim().slice(0, 80) : '';
    handOn = { ...from, scope: kvScopeForUser(userId), ...(follows ? { follows } : {}) };
  }

  // Where the LLM gave up before the job (the bible's draft): counted on from here.
  const fallbacks = (Array.isArray(body.fallbacks) ? body.fallbacks : [])
    .slice(0, 12)
    .flatMap(entry => normalizeFallbackTally(entry) ?? []);
  const job = startWriterJob({
    input: {
      base,
      outline,
      written,
      notes,
      bible,
      seriesHappened,
      checkScenes: body.checkScenes === true,
      editScenes: body.editScenes === true,
      bestOfTwo: body.bestOfTwo === true,
      ...(record(body.yourEdit) ? { yourEdit: body.yourEdit } : {}),
      ...(fallbacks.length ? { fallbacks } : {}),
    },
    castId,
    sheet,
    owner: who.owner,
    ...(handOn ? { handOn } : {}),
  });
  if (!job) {
    return apiError('The writer is already writing — stop it first.', 409, {
      job: runningWriterJob(who.owner),
    });
  }
  return apiJson({ job });
}
