/**
 * The server's long jobs as the tray's and the Queue page's "On the server" sections show them
 * (App-wide item 2, PRs 3 and 4). Shared: it reads the rows a feature's source lists
 * (server-jobs-poll.ts) and names no feature. Words only from fixed lists; nothing here invents
 * a count: an unknown answer is never shown as none.
 */

import type { ServerJobRow, ServerJobState, ServerJobsSnapshot } from './server-jobs-poll';

export const SERVER_JOB_STATE_WORD: Record<ServerJobState, string> = {
  queued: 'Queued',
  running: 'Running',
  waiting: 'Waiting for you',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  cancelled: 'Cancelled',
};

/** Still going, or waiting for a person. */
export function isLiveServerJob(row: Pick<ServerJobRow, 'state'>): boolean {
  return row.state === 'queued' || row.state === 'running' || row.state === 'waiting';
}

/** "started 4 min ago"; null when the start isn't known. */
export function serverJobStartedAgo(startedAt: number | null, now: number): string | null {
  if (startedAt == null || !Number.isFinite(startedAt)) return null;
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  if (seconds < 60) return 'started just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `started ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `started ${hours} h ago`;
}

/** 0–100 for a running job whose progress is known; else null (no made-up bar). */
export function serverJobPercent(row: Pick<ServerJobRow, 'state' | 'progress'>): number | null {
  if (row.state !== 'running' || row.progress == null) return null;
  return Math.max(0, Math.min(100, Math.round(row.progress * 100)));
}

/**
 * The live jobs the tray lists under "On the server": a clip tool this browser follows is in the
 * tray's own "Clip jobs" list already, so as many of the server's clip jobs are left out as
 * serverJobsNotCountedHere leaves out of the count (each job listed and counted once).
 */
export function serverJobRowsForTray(
  rows: readonly ServerJobRow[],
  here: { runningClipJobs: number }
): ServerJobRow[] {
  const live = rows.filter(isLiveServerJob);
  const clips = live.filter(row => row.kind === 'clip');
  const skip = Math.min(clips.length, Math.max(0, here.runningClipJobs));
  if (skip === 0) return live;
  // Running ones first: those are what the browser follows.
  const dropped = new Set(
    [...clips]
      .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'))
      .slice(0, skip)
      .map(row => row.key)
  );
  return live.filter(row => !dropped.has(row.key));
}

export type ServerJobsEnded = {
  /** Ended in the server's recent window (a day), cut off by a restart. */
  restarted: ServerJobRow[];
  /** Every other ended job (done, failed, stopped, cancelled). */
  others: ServerJobRow[];
};

/** The ended jobs, a restart's stopped ones apart (one line for them, not one row each). */
export function serverJobsEnded(rows: readonly ServerJobRow[]): ServerJobsEnded {
  const ended = rows.filter(row => !isLiveServerJob(row));
  return {
    restarted: ended.filter(row => row.restarted === true),
    others: ended.filter(row => row.restarted !== true),
  };
}

/**
 * "1 failed · 2 stopped by a restart": what went wrong lately, for the jobs panel's one line
 * (the Queue page lists them); null when nothing did.
 */
export function serverJobsTroubleLine(rows: readonly ServerJobRow[]): string | null {
  const { restarted, others } = serverJobsEnded(rows);
  const failed = others.filter(row => row.state === 'failed').length;
  const stopped = others.filter(row => row.state === 'stopped').length;
  const parts = [
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(stopped > 0 ? [`${stopped} stopped`] : []),
    ...(restarted.length > 0 ? [`${restarted.length} stopped by a restart`] : []),
  ];
  return parts.length ? parts.join(' · ') : null;
}

/**
 * The one line read out when it changes (an aria-live region): counts only, so a moving progress
 * bar doesn't speak every few seconds. Empty while the first answer is awaited.
 */
export function serverJobsLiveLine(
  snapshot: ServerJobsSnapshot,
  live: readonly Pick<ServerJobRow, 'state'>[] | null
): string {
  if (snapshot.state === 'unknown')
    return snapshot.failed ? 'Could not check the server’s jobs.' : '';
  if (!live) return '';
  if (live.length === 0) return 'Nothing running on the server.';
  const running = live.filter(row => row.state === 'running').length;
  const queued = live.filter(row => row.state === 'queued').length;
  const waiting = live.filter(row => row.state === 'waiting').length;
  const parts = [
    ...(running > 0 ? [`${running} running`] : []),
    ...(queued > 0 ? [`${queued} queued`] : []),
    ...(waiting > 0 ? [`${waiting} waiting for you`] : []),
  ];
  return `${live.length} job${live.length === 1 ? '' : 's'} on the server: ${parts.join(', ')}.`;
}
