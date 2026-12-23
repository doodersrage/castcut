/**
 * Client: the episode writer's server job (/api/script-episode/writer, writer-job-server.ts) —
 * start it, ask how it's going, stop it, and say its draft was taken.
 */
import { assertRenderCanBeKept } from '../storage/unread-work';
import type { EpisodeScenesInput, EpisodeScenesState } from './episode-writer-run';
import { markServerNoticeSaid } from '../app/server-notices-client';

/** A writer job as the server reports it. */
export type WriterJobView = EpisodeScenesState & {
  id: string;
  status: 'running' | 'completed' | 'stopped' | 'error';
  stage: string;
  outline: EpisodeScenesInput['outline'];
  castId: string;
  sheet: Record<string, unknown>;
  kept?: boolean;
  /** The autopilot was chosen at the start; and the job it handed on to, once written. */
  autopilot?: boolean;
  autopilotId?: string;
  startedAt: number;
  updatedAt: number;
};

const ROUTE = '/api/script-episode/writer';

async function call(init?: RequestInit, query = ''): Promise<WriterJobView | null> {
  const response = await fetch(`${ROUTE}${query}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
  });
  const data = (await response.json().catch(() => ({}))) as {
    job?: WriterJobView | null;
    error?: string;
  };
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(data.error ?? 'The writer could not be reached.');
  return data.job ?? null;
}

const post = (body: Record<string, unknown>) =>
  call({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/** A job by its id, or the Cast's latest not yet kept. */
export function fetchWriterJob(
  ask: { id: string } | { castId: string }
): Promise<WriterJobView | null> {
  const query =
    'id' in ask ? `?id=${encodeURIComponent(ask.id)}` : `?castId=${encodeURIComponent(ask.castId)}`;
  return call(undefined, query);
}

export async function startWriterJobOnServer(
  input: EpisodeScenesInput & {
    castId: string;
    sheet: Record<string, unknown>;
    /** The autopilot chosen now (autopilot-input.ts): it starts by itself when written. */
    autopilot?: Record<string, unknown>;
  }
): Promise<WriterJobView> {
  assertRenderCanBeKept();
  const job = await post({ action: 'start', ...input });
  if (!job) throw new Error('The writer could not start.');
  return job;
}

export function stopWriterJobOnServer(id: string): Promise<WriterJobView | null> {
  return post({ action: 'stop', id });
}

/** Taken into the Script box, or put aside: not offered again, and its notice not said here. */
export function keepWriterJobOnServer(id: string): Promise<WriterJobView | null> {
  return post({ action: 'keep', id });
}

/** Said in place by the open sheet: the server's notice isn't said again on this device. */
export function markWriterNoticeSaid(id: string, scenes: number): void {
  markServerNoticeSaid(`writer:${id}:${scenes}`);
}
