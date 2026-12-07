'use client';
/**
 * The page's side of the episode autopilot on the server (POST/GET /api/script-episode/autopilot,
 * autopilot-job-server.ts). Starting returns null when the server can't take it (no server
 * storage, an older server): the page runs the steps itself, as before.
 */
import type { AutopilotJob } from './autopilot-job-server';
import type { SavedScript } from './scene-scripts';
import { normalizeSavedScript } from './scene-scripts';

export type { AutopilotJob };

const URL_ = '/api/script-episode/autopilot';

async function post(body: Record<string, unknown>): Promise<AutopilotJob | null> {
  try {
    const response = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    if (!response.ok) return null;
    return ((await response.json().catch(() => ({}))) as { job?: AutopilotJob }).job ?? null;
  } catch {
    return null;
  }
}

/** Start the steps before the run on the server; null: the page runs them itself. */
export function startAutopilotOnServer(body: {
  castId: string;
  source: string;
  pilot: unknown;
  kept?: unknown;
  mood?: string;
  cast: Array<{ id: string; name: string; sex?: string }>;
  inUse: string[];
  adult: boolean;
  llm: Record<string, unknown>;
  /** Where the LLM gave up writing it (the writer's sheet). */
  fallbacks?: unknown[];
}): Promise<AutopilotJob | null> {
  const { llm, ...rest } = body;
  return post({ action: 'start', ...llm, ...rest });
}

/** A job by id (with its script as kept, when asked), or this Cast's one still to start. */
export async function fetchAutopilotJob(
  ask: { id: string; withScript?: boolean } | { castId: string }
): Promise<{ job: AutopilotJob | null; script: SavedScript | null } | null> {
  const query =
    'id' in ask
      ? `id=${encodeURIComponent(ask.id)}${ask.withScript ? '&script=1' : ''}`
      : `castId=${encodeURIComponent(ask.castId)}`;
  try {
    const response = await fetch(`${URL_}?${query}`, { credentials: 'same-origin' });
    if (response.status === 404) return { job: null, script: null };
    if (!response.ok) return null;
    const data = (await response.json().catch(() => ({}))) as {
      job?: AutopilotJob;
      script?: unknown;
    };
    return {
      job: data.job ?? null,
      script: data.script ? normalizeSavedScript(data.script) : null,
    };
  } catch {
    return null;
  }
}

export const markAutopilotStartedOnServer = (id: string) => post({ action: 'started', id });
export const stopAutopilotOnServer = (id: string) => post({ action: 'stop', id });
export const carryOnAutopilotOnServer = (id: string, llm: Record<string, unknown>) =>
  post({ action: 'carry-on', id, ...llm });
/** The page waits on voices it gave before the run (empty: no longer waiting). */
export const markAutopilotVoicesOnServer = (
  id: string,
  voices: ReadonlyArray<{ id: string; name: string }>
) => post({ action: 'voices', id, voices });
