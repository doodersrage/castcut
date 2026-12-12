'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TrayProgressBar } from '@/components/system-tray/TrayProgressBar';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { useServerJobsCounts, useServerJobsListed } from '@/hooks/useServerJobsCounts';
import {
  serverJobsPoller,
  type ServerJobRow,
  type ServerJobsSnapshot,
} from '@/lib/app/server-jobs-poll';
import {
  SERVER_JOB_STATE_WORD,
  isLiveServerJob,
  serverJobPercent,
  serverJobRowsForTray,
  serverJobStartedAgo,
  serverJobsEnded,
  serverJobsLiveLine,
  serverJobsTroubleLine,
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

function CouldNotCheck({ tray }: { tray: boolean }) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2"
      data-testid="server-jobs-error"
    >
      <p
        className={
          tray ? 'type-caption text-[var(--tint-danger-text)]' : 'text-sm ui-status-danger'
        }
      >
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
 * "On the server" (App-wide item 2): the server's long jobs (a writer, a Scene run, a render…).
 * `tray` (PR 3): the jobs panel's section — the live ones, and one line for what went wrong
 * lately, with the way to the Queue page.
 * `page` (PR 4): the Queue page's — the live ones, then what ended in the last day, a restart's
 * stopped jobs in one group (no flood of rows after a restart).
 *
 * Checking, could not check (with Try again), nothing running and stale answers each say so;
 * none is shown as zero. The rows don't speak as they move (aria-live off); one line with the
 * counts does, when they change.
 */
export function ServerJobsSection({
  variant = 'tray',
  snapshot,
  runningClipJobs = 0,
  onNavigate,
}: {
  variant?: 'tray' | 'page';
  snapshot: ServerJobsSnapshot;
  /** Tray: clip jobs this browser lists itself (left out here, as in the count). */
  runningClipJobs?: number;
  /** Tray: a link was followed (close the panel). */
  onNavigate?: () => void;
}) {
  const now = useNow();
  const tray = variant === 'tray';
  const rows = snapshot.state === 'known' ? (snapshot.jobs ?? null) : null;
  const live = rows
    ? tray
      ? serverJobRowsForTray(rows, { runningClipJobs })
      : rows.filter(isLiveServerJob)
    : null;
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
            <CouldNotCheck tray={tray} />
          ) : (
            <p
              className={
                tray ? 'type-caption text-[var(--text-muted)]' : 'text-sm text-[var(--text-muted)]'
              }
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
              <p
                className={
                  tray
                    ? 'type-caption text-[var(--text-muted)]'
                    : 'text-sm text-[var(--text-muted)]'
                }
                data-testid="server-jobs-empty"
              >
                Nothing running on the server.
              </p>
            ) : (
              <ul className="space-y-2" data-testid="server-jobs-live">
                {live.map(row => (
                  <ServerJobRowView key={row.key} row={row} now={now} />
                ))}
              </ul>
            )}
            {rows ? (
              tray ? (
                <TrayTrouble rows={rows} onNavigate={onNavigate} />
              ) : (
                <PageEnded rows={rows} now={now} />
              )
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );

  if (tray) {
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
  return (
    <ToolSection title={heading} data-testid="server-jobs-section" description={PAGE_DESCRIPTION}>
      {body}
    </ToolSection>
  );
}

const PAGE_DESCRIPTION =
  'Writing, Scene runs, film renders and the other long jobs the server runs, and what ended in the last day.';

/**
 * The Queue page's "On the server": the server's jobs, asked for every 4 s while it shows (the
 * page shares the frame's one poller). Nothing where no feature lists them (the classic Studio
 * app).
 */
export function ServerJobsPageSection() {
  const listed = useServerJobsListed();
  if (!listed) return null;
  return <ListedServerJobs />;
}

function ListedServerJobs() {
  const snapshot = useServerJobsCounts({ open: true });
  return <ServerJobsSection variant="page" snapshot={snapshot} />;
}

/** The panel's one line for what went wrong lately, and the way to the Queue page's list. */
function TrayTrouble({
  rows,
  onNavigate,
}: {
  rows: readonly ServerJobRow[];
  onNavigate?: () => void;
}) {
  const line = serverJobsTroubleLine(rows);
  if (!line) return null;
  return (
    <p className="type-caption text-[var(--text-tertiary)]" data-testid="server-jobs-trouble">
      In the last day: {line} ·{' '}
      <Link
        href="/queue"
        onClick={onNavigate}
        className="text-[var(--accent-text)] underline-offset-2 transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
      >
        see them in Queue
      </Link>
    </p>
  );
}

/** The Queue page's ended jobs: one by one, and a restart's in one group. */
function PageEnded({ rows, now }: { rows: readonly ServerJobRow[]; now: number }) {
  const { restarted, others } = serverJobsEnded(rows);
  if (restarted.length === 0 && others.length === 0) return null;
  return (
    <div className="space-y-2 pt-2" data-testid="server-jobs-ended">
      <h3 className="type-heading">Ended in the last day ({restarted.length + others.length})</h3>
      {others.length > 0 ? (
        <ul className="space-y-2">
          {others.map(row => (
            <ServerJobRowView key={row.key} row={row} now={now} />
          ))}
        </ul>
      ) : null}
      {restarted.length > 0 ? (
        <details
          className="rounded-[var(--radius-md)] border border-[var(--border-subtle)]"
          data-testid="server-jobs-restarted"
        >
          <summary className="cursor-pointer px-3 py-2 text-sm text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]">
            {restarted.length} stopped when the server restarted
          </summary>
          <ul className="space-y-2 px-3 pb-3">
            {restarted.map(row => (
              <ServerJobRowView key={row.key} row={row} now={now} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
