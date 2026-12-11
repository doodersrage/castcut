/**
 * The server's long jobs as last seen (stage 1, jobs): clip finishing, Make longer and film
 * encodes run in the server process and are held in memory while they run. Each is also written
 * here when it starts and when it ends, so a job asked about after a restart still answers:
 *
 * - finished before the restart: as it finished (its clip's URL, its film's file), so the page
 *   that was waiting for it picks it up;
 * - still running when the server stopped: stopped by the restart, as an error a person can act on,
 *   instead of "not found".
 *
 * Progress isn't written (a running job is read from memory). Rows are kept a week. Without
 * server storage (no PROMPT_DATA_DIR) nothing is written and nothing is found, as before.
 * Best-effort: a write that fails is logged, never fails the job.
 */
import { randomUUID } from 'node:crypto';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { decodeJson, encodeJson, getStudioDb } from './studio-db';

export type ServerJobKind =
  | 'clip'
  | 'extend'
  | 'film'
  | 'writer'
  | 'lines'
  | 'autopilot'
  /** A run done with "cut when done": its lines read ahead, then ready to cut (cut-ready-server.ts). */
  | 'cut-ready'
  /** The Storage page's scan (storage/usage-job-server.ts): sizes only, deletes nothing. */
  | 'storage-scan'
  /** The Storage page's clearing of rebuildable caches (storage/cache-clear-job-server.ts). */
  | 'storage-clear';

/** How long a finished or stopped job's row is kept. */
export const SERVER_JOB_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** What a job still running when the server stopped reads as. */
export const SERVER_JOB_RESTARTED_ERROR =
  'The server restarted while this was running, so it stopped. Start it again.';

const ACTIVE = new Set(['queued', 'running']);

/** This server process: a job row written by another one, still running, was cut off. */
function bootId(): string {
  const flag = globalThis as { __castcutServerBoot?: string };
  return (flag.__castcutServerBoot ??= randomUUID());
}

/** This process's mark on the rows it writes: a queued or running row with another was cut off. */
export function serverJobBoot(): string {
  return bootId();
}

/** Test hook: act as a new server process (as after a restart). */
export function restartServerJobsForTest(): void {
  (globalThis as { __castcutServerBoot?: string }).__castcutServerBoot = randomUUID();
}

let pruned = 0;

/** Record a job as it is now (call on start and on each change of status). */
export function journalServerJob<T extends { id: string; status: string }>(
  kind: ServerJobKind,
  job: T,
  now = Date.now()
): void {
  try {
    if (!isServerStorageEnabled() || !job.id.trim()) return;
    const db = getStudioDb();
    db.prepare(
      `INSERT INTO server_jobs (kind, id, status, boot, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(kind, id) DO UPDATE SET
         status = excluded.status, boot = excluded.boot, json = excluded.json,
         updated_at = excluded.updated_at`
    ).run(kind, job.id, job.status, bootId(), encodeJson(job), now);
    if (now - pruned > 60 * 60 * 1000) {
      pruned = now;
      db.prepare('DELETE FROM server_jobs WHERE updated_at < ?').run(now - SERVER_JOB_KEEP_MS);
    }
  } catch (error) {
    console.warn(`Could not record a ${kind} job:`, error);
  }
}

/**
 * A job this process doesn't hold, as it was recorded; one that was still running under an
 * earlier process reads `error` with {@link SERVER_JOB_RESTARTED_ERROR}. Null: never recorded.
 */
export function readJournaledServerJob<T extends { status: string }>(
  kind: ServerJobKind,
  id: string
): (T & { error?: string }) | null {
  try {
    if (!isServerStorageEnabled() || !id.trim()) return null;
    const row = getStudioDb()
      .prepare('SELECT status, boot, json FROM server_jobs WHERE kind = ? AND id = ?')
      .get(kind, id.trim()) as { status: string; boot: string; json: string } | undefined;
    if (!row) return null;
    const job = decodeJson<T & { error?: string }>(row.json);
    if (!job || typeof job !== 'object') return null;
    if (ACTIVE.has(row.status) && row.boot !== bootId()) {
      return { ...job, status: 'error', error: SERVER_JOB_RESTARTED_ERROR };
    }
    return job;
  } catch (error) {
    console.warn(`Could not read a ${kind} job:`, error);
    return null;
  }
}

/** Every recorded job of a kind, newest first, read as readJournaledServerJob reads one. */
export function listServerJobs<T extends { status: string }>(
  kind: ServerJobKind
): Array<T & { error?: string }> {
  try {
    if (!isServerStorageEnabled()) return [];
    const rows = getStudioDb()
      .prepare(
        'SELECT status, boot, json FROM server_jobs WHERE kind = ? ORDER BY updated_at DESC LIMIT 200'
      )
      .all(kind) as Array<{ status: string; boot: string; json: string }>;
    return rows.flatMap(row => {
      try {
        const job = decodeJson<T & { error?: string }>(row.json);
        if (!job || typeof job !== 'object') return [];
        return [
          ACTIVE.has(row.status) && row.boot !== bootId()
            ? { ...job, status: 'error', error: SERVER_JOB_RESTARTED_ERROR }
            : job,
        ];
      } catch {
        return [];
      }
    });
  } catch (error) {
    console.warn(`Could not list ${kind} jobs:`, error);
    return [];
  }
}

/**
 * The jobs of a kind an earlier server process left running (stopped by the restart), as they
 * were recorded: for a job that carries on by itself after a restart (the writer).
 */
export function listInterruptedServerJobs<T>(kind: ServerJobKind): T[] {
  try {
    if (!isServerStorageEnabled()) return [];
    const rows = getStudioDb()
      .prepare(
        "SELECT json FROM server_jobs WHERE kind = ? AND status IN ('queued', 'running') AND boot != ?"
      )
      .all(kind, bootId()) as Array<{ json: string }>;
    return rows.flatMap(row => {
      try {
        const job = decodeJson<T>(row.json);
        return job && typeof job === 'object' ? [job] : [];
      } catch {
        return [];
      }
    });
  } catch (error) {
    console.warn(`Could not list stopped ${kind} jobs:`, error);
    return [];
  }
}

/**
 * The kinds of job this server process has recorded as queued or running, other than `except`
 * (the Storage page asks before it clears work folders). Null when the record couldn't be read
 * (never "none"); an empty list without server storage, where nothing is recorded.
 */
export function activeServerJobKinds(except: readonly ServerJobKind[] = []): string[] | null {
  try {
    if (!isServerStorageEnabled()) return [];
    const rows = getStudioDb()
      .prepare(
        "SELECT DISTINCT kind FROM server_jobs WHERE status IN ('queued', 'running') AND boot = ?"
      )
      .all(bootId()) as Array<{ kind: string }>;
    return rows.map(row => row.kind).filter(kind => !except.includes(kind as ServerJobKind));
  } catch (error) {
    console.warn('Could not list the running jobs:', error);
    return null;
  }
}

/** Forget a job's record (its result has been moved elsewhere). */
export function forgetJournaledServerJob(kind: ServerJobKind, id: string): void {
  try {
    if (!isServerStorageEnabled()) return;
    getStudioDb().prepare('DELETE FROM server_jobs WHERE kind = ? AND id = ?').run(kind, id.trim());
  } catch (error) {
    console.warn(`Could not forget a ${kind} job:`, error);
  }
}
