/**
 * The episode autopilot's steps before the run, on the server (autopilot-job-server.ts): keep the
 * script, Who's who, the notes pass, every scene's shots — then wait for a page to make the Cast
 * and start the run.
 * - `GET ?id=` → `{ job }` (`&script=1`: and `script`, its script as kept); `GET ?castId=` → `{ job }`, this person's one still to start (or null)
 * - `POST { action: 'start', castId, source, pilot, kept?, mood?, cast, inUse, adult, ...llm }`
 *   → `{ job }` (503 without server storage: the page runs the steps itself, as before)
 * - `POST { action: 'started' | 'stop', id }`; `POST { action: 'carry-on', id, ...llm }` → `{ job }`
 */
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import {
  autopilotJobOwner,
  carryOnAutopilotJob,
  getAutopilotJob,
  markAutopilotStarted,
  pendingAutopilotJob,
  startAutopilotJob,
  stopAutopilotJob,
} from '@/lib/day/autopilot-job-server';
import { normalizeEpisodeAutopilot } from '@/lib/day/episode-autopilot';
import { normalizeScriptBible } from '@/lib/day/script-bible';
import { SCRIPT_SOURCE_MAX } from '@/lib/day/scene-scripts';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { readSceneScript } from '@/lib/sqlite/scene-scripts';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { resolveStorageUser } from '@/lib/storage/storage-user';

export const runtime = 'nodejs';

const BODY_MAX = 2 * 1024 * 1024;
/** The request's own fields: the rest is the LLM settings (parseLlmRequestOptions). */
const OWN = ['action', 'id', 'castId', 'source', 'pilot', 'kept', 'mood', 'cast', 'inUse', 'adult'];

function ownerOf(request: Request): { owner: string | null } | Response {
  if (!isAuthEnabled()) return { owner: null };
  const user = resolveRequestUser(request);
  if (!user?.enabled) return apiError('Authentication required.', 401);
  return { owner: user.id };
}

function llmOf(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([key]) => !OWN.includes(key)));
}

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

function allowed(id: string, owner: string | null): boolean {
  const of = autopilotJobOwner(id);
  return of !== undefined && (of === null || of === owner);
}

export async function GET(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const params = new URL(request.url).searchParams;
  const id = params.get('id')?.trim();
  if (id) {
    if (!allowed(id, who.owner)) return apiError('No such autopilot.', 404);
    const job = getAutopilotJob(id);
    // With ?script=1: its script as the server holds it (the page takes it into its store).
    if (params.get('script') === '1' && job?.scriptId && isServerStorageEnabled()) {
      const script = readSceneScript(kvScopeForUser(resolveStorageUser(request)), job.scriptId);
      return apiJson({ job, script });
    }
    return apiJson({ job });
  }
  const castId = params.get('castId')?.trim();
  if (!castId) return apiError('id or castId is required.', 400);
  return apiJson({ job: pendingAutopilotJob(who.owner, castId.slice(0, 200)) });
}

export async function POST(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const raw = await request.text().catch(() => '');
  if (raw.length > BODY_MAX) return apiError('Too large.', 413);
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const action = body.action;
  if (action !== 'start') {
    const id = text(body.id, 200);
    if (!id || !allowed(id, who.owner)) return apiError('No such autopilot.', 404);
    const job =
      action === 'started'
        ? markAutopilotStarted(id)
        : action === 'stop'
          ? stopAutopilotJob(id)
          : action === 'carry-on'
            ? carryOnAutopilotJob(id, llmOf(body))
            : undefined;
    if (job === undefined) return apiError('Unknown action.', 400);
    return apiJson({ job });
  }
  // The script store is on the server: without it, the page runs the steps itself.
  if (!isServerStorageEnabled()) return apiError('Server storage is off.', 503);
  const userId = resolveStorageUser(request);
  if (isAuthEnabled() && !userId) return apiError('Sign in required.', 401);
  const castId = text(body.castId, 200);
  const source = typeof body.source === 'string' ? body.source : '';
  if (!castId || !source.trim()) return apiError('castId and source are required.', 400);
  if (source.length > SCRIPT_SOURCE_MAX) return apiError('That script is too long to keep.', 413);
  const adult = body.adult === true;
  if (adult && !isNsfwGeneratorEnabledServer()) {
    return apiError('Adult writing is off on this server (its adult content setting).', 403);
  }
  const keptRaw = (body.kept && typeof body.kept === 'object' ? body.kept : {}) as Record<
    string,
    unknown
  >;
  const bible = normalizeScriptBible(keptRaw.bible);
  const summary = text(keptRaw.summary, 1600);
  const follows = text(keptRaw.follows, 80);
  const cast = (Array.isArray(body.cast) ? body.cast : []).slice(0, 500).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, name, sex } = entry as Record<string, unknown>;
    const at = text(id, 200);
    const called = text(name, 120);
    if (!at || !called) return [];
    return [{ id: at, name: called, ...(sex === 'man' || sex === 'woman' ? { sex } : {}) }];
  });
  const job = startAutopilotJob({
    castId,
    source,
    pilot: normalizeEpisodeAutopilot(body.pilot),
    kept: {
      ...(summary ? { summary } : {}),
      ...(follows ? { follows } : {}),
      ...(bible ? { bible } : {}),
    },
    ...(text(body.mood, 40) ? { mood: text(body.mood, 40) } : {}),
    cast,
    inUse: (Array.isArray(body.inUse) ? body.inUse : [])
      .slice(0, 2000)
      .filter((id): id is string => typeof id === 'string'),
    llm: llmOf(body),
    adult,
    scope: kvScopeForUser(userId),
    owner: who.owner,
    watched: true,
  });
  return apiJson({ job });
}
