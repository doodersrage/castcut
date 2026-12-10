'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TrayProgressBar } from '@/components/system-tray/TrayProgressBar';
import {
  serverJobsPoller,
  type ServerJobRow,
  type ServerJobsSnapshot,
} from '@/lib/app/server-jobs-poll';
import {
  SERVER_JOB_STATE_WORD,
  serverJobPercent,
  serverJobRowsForTray,
  serverJobStartedAgo,
  serverJobsLiveLine,
} from '@/lib/app/server-jobs-view';

/** The clock for "started 4 min ago", read again every 30 s (rows re-render on each answer too). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** One of the server's jobs: its fixed label, where it is, when it started, whose, how far. */
export function ServerJobRowView({ row, now }: { row: ServerJobRow; now: number }) {
  const percent = serverJobPercent(row);
  const ago = serverJobStartedAgo(row.startedAt, now);
  const trouble = row.state === 'failed' || row.state === 'stopped';
  const details = [
    ...(row.restarted ? ['the server restarted'] : []),
    ...(ago ? [ago] : []),
    ...(row.user ? [row.user] : []),
  ].join(' · ');
  return (
    <li
      data-testid="server-job-row"
      data-state={row.state}
      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-3 py-2.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-0.5">
        <p className="min-w-0 break-words text-sm text-[var(--text-primary)]">{row.label}</p>
        <p
          className={`shrink-0 type-caption ${
            trouble
              ? 'text-[var(--tint-danger-text)]'
              : row.state === 'waiting'
                ? 'text-[var(--tint-warning-text)]'
                : 'text-[var(--text-tertiary)]'
          }`}
        >
          {SERVER_JOB_STATE_WORD[row.state]}
          {percent != null ? ` · ${percent}%` : ''}
        </p>
      </div>
      {details ? (
        <p className="mt-0.5 break-words type-caption text-[var(--text-tertiary)]">{details}</p>
      ) : null}
      {percent != null ? (
        <div className="mt-2">
          <TrayProgressBar percent={percent} label={`${row.label}: ${percent}%`} compact />
        </div>
      ) : null}
    </li>
  );
}

function CouldNotCheck() {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2"
      data-testid="server-jobs-error"
    >
      <p className="type-caption text-[var(--tint-danger-text)]">
        Could not check the server’s jobs.
      </p>
      <Button
        size="sm"
        variant="secondary"
        type="button"
        data-testid="server-jobs-retry"
        onClick={() => void serverJobsPoller().refresh()}
      >
        Try again
      </Button>
    </div>
  );
}

/**
 * "On the server" (App-wide item 2, PR 3): the server's long jobs (a writer, a Scene run, a
 * render…) in the jobs panel: the live ones.
 *
 * Checking, could not check (with Try again), nothing running and stale answers each say so;
 * none is shown as zero. The rows don't speak as they move (aria-live off); one line with the
 * counts does, when they change.
 */
export function ServerJobsSection({
  snapshot,
  runningClipJobs = 0,
}: {
  snapshot: ServerJobsSnapshot;
  /** Clip jobs this browser lists itself (left out here, as in the count). */
  runningClipJobs?: number;
}) {
  const now = useNow();
  const rows = snapshot.state === 'known' ? (snapshot.jobs ?? null) : null;
  const live = rows ? serverJobRowsForTray(rows, { runningClipJobs }) : null;
  const liveLine = serverJobsLiveLine(snapshot, live);
  const heading = live ? `On the server (${live.length})` : 'On the server';
  // Counted, but not listed (a source without rows): nothing to show here.
  if (snapshot.state === 'known' && !snapshot.jobs) return null;

  const body = (
    <>
      <p className="sr-only" aria-live="polite" data-testid="server-jobs-live-line">
        {liveLine}
      </p>
      <div aria-live="off" className="space-y-2">
        {snapshot.state === 'unknown' ? (
          snapshot.failed ? (
            <CouldNotCheck />
          ) : (
            <p
              className="type-caption text-[var(--text-muted)]"
              data-testid="server-jobs-loading"
              aria-busy="true"
            >
              Checking the server’s jobs…
            </p>
          )
        ) : live ? (
          <>
            {snapshot.stale ? (
              <p
                className="type-caption text-[var(--tint-warning-text)]"
                data-testid="server-jobs-stale"
              >
                Could not update just now: this is the last answer.
              </p>
            ) : null}
            {live.length === 0 ? (
              <p className="type-caption text-[var(--text-muted)]" data-testid="server-jobs-empty">
                Nothing running on the server.
              </p>
            ) : (
              <ul className="space-y-2" data-testid="server-jobs-live">
                {live.map(row => (
                  <ServerJobRowView key={row.key} row={row} now={now} />
                ))}
              </ul>
            )}
          </>
        ) : null}
      </div>
    </>
  );

  return (
    <section
      className="mb-3 space-y-2"
      data-testid="server-jobs-section"
      aria-label="On the server"
    >
      <h3 className="type-caption font-medium text-[var(--text-muted)]">{heading}</h3>
      {body}
    </section>
  );
}
