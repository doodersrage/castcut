'use client';

/**
 * The app frame's one status line (owner's UI brief item 5): ComfyUI connected or not, what is
 * rendering, how many wait, an ETA when one is known; it opens the Queue. It replaces the header's
 * unlabelled health dot and its "2 jobs" chip; where the film is stays under the name
 * (PlayKioskShell's caption, Film item 3).
 *
 * No poller of its own: it reads the shared /api/health poll (shared-health-poll.ts) and the
 * tray's state, which reads the shared jobs poll (server-jobs-poll.ts). The wording is
 * lib/app/app-status.ts.
 *
 * The jobs panel stays one press away: while jobs are going, a small ▾ beside the line opens it
 * (it was the separate "2 jobs" chip). On a phone that ▾ stands in for the tray's corner badge,
 * which said the same count (SystemTrayActivityCard hides it while the ▾ is shown).
 *
 * One component, three places (owner, 3A): the Film header ('header'), the Studio sidebar's
 * foot ('sidebar', where the health dot and the "1 job" chip were), and the phone view's header
 * ('compact': the dot and one count, opening the jobs panel).
 */

import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { useEffect, useMemo, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { refreshSharedHealth, subscribeSharedHealth } from '@/lib/storage/shared-health-poll';
import { useSystemTrayState } from '@/hooks/useSystemTrayState';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { galleryCardCaption } from '@/lib/gallery/card-caption';
import { estimateQueueEta, formatEta } from '@/lib/queue/eta';
import { openSystemTrayPanel } from '@/lib/app/system-tray-panel';
import {
  appStatusHealth,
  appStatusJobs,
  buildAppStatus,
  type AppStatusHealth,
  type AppStatusPart,
  type AppStatusTone,
} from '@/lib/app/app-status';

/** The same interval the header's health chip asked at (the shared poll runs the fastest asked). */
const HEALTH_POLL_MS = 60_000;

/**
 * How each part of the desk's line gives way (app-status.ts): ComfyUI's state, a count and a
 * problem never shrink; a name is cut first; "nothing rendering" is left out whole at 1024–1279
 * px, where the Film header's tab row leaves the line least room (owner, 4C).
 */
const GIVE: Record<AppStatusPart['give'], string> = {
  keep: 'shrink-0',
  first: 'min-w-0 shrink-[40] truncate',
  drop: 'min-w-0 shrink-[40] truncate lg:max-xl:hidden',
};

/** In the sidebar the line wraps between parts (a part stays whole; a long name is cut). */
const GIVE_SIDEBAR: Record<AppStatusPart['give'], string> = {
  keep: 'whitespace-nowrap',
  first: 'min-w-0 max-w-full truncate',
  drop: 'whitespace-nowrap',
};

/** Set on <html> while a ▾ is in the frame: the tray's corner badge then steps aside. */
export const JOBS_IN_HEADER_ATTR = 'data-jobs-in-header';

// The Studio mounts two lines (the phone header and the sidebar): the mark stays while either
// shows its ▾.
let jobsInHeader = 0;
function markJobsInHeader(): () => void {
  jobsInHeader += 1;
  document.documentElement.setAttribute(JOBS_IN_HEADER_ATTR, '');
  return () => {
    jobsInHeader = Math.max(0, jobsInHeader - 1);
    if (jobsInHeader === 0) document.documentElement.removeAttribute(JOBS_IN_HEADER_ATTR);
  };
}

export type AppStatusLineVariant = 'header' | 'sidebar' | 'compact';

const DOT: Record<AppStatusTone, string> = {
  checking: 'bg-[var(--text-muted)]',
  ready: 'bg-[var(--tint-success-text)]',
  busy: 'animate-pulse bg-[var(--accent-text)]',
  warn: 'bg-[var(--tint-warning-text)]',
  offline: 'bg-[var(--tint-danger-text)]',
};

// The header's other chips: a quiet outline; a problem is tinted, as the health chip was.
const CHIP: Record<AppStatusTone, string> = {
  checking: 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
  ready: 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
  busy: 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
  warn: 'border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] text-[var(--tint-warning-text)]',
  offline:
    'border-[var(--tint-danger-border)] bg-[var(--tint-danger-bg)] text-[var(--tint-danger-text)]',
};

export default function AppStatusLine({
  queueHref = '/queue',
  variant = 'header',
  onNavigate,
}: {
  queueHref?: string;
  variant?: AppStatusLineVariant;
  /** Called after the line or its ▾ is pressed (the Studio's phone menu closes). */
  onNavigate?: () => void;
}) {
  const [health, setHealth] = useState<AppStatusHealth | null>(null);
  const {
    activeGalleryJobs,
    heldJobs,
    clipJobs,
    queueHealth,
    serverJobs,
    serverActiveCount,
    totalActiveCount,
  } = useSystemTrayState({ pollAssets: false });

  useEffect(() => {
    const unsubscribe = subscribeSharedHealth(data => {
      scheduleAfterCommit(() => setHealth(appStatusHealth(data)));
    }, HEALTH_POLL_MS);
    const onFocus = () => void refreshSharedHealth({ force: true });
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // A rough time left, only where the jobs data has one: this browser's renders, timed against
  // how long recent ones took (never a guess from no history), as the jobs chip showed it.
  const eta = useMemo(() => {
    if (activeGalleryJobs.length === 0) return '';
    const estimate = estimateQueueEta(activeGalleryJobs, loadComfyGallery());
    return estimate.guess ? '' : formatEta(estimate.totalSec);
  }, [activeGalleryJobs]);

  const status = useMemo(() => {
    const clipsRunning = clipJobs.filter(job => job.state === 'running');
    const jobs = appStatusJobs({
      gallery: activeGalleryJobs.map(entry => ({
        status: entry.status,
        // A take the Gallery hides has no words here either (its prompt is blank).
        label: entry.adultHidden ? '' : galleryCardCaption(entry.prompt) || entry.model || '',
      })),
      clipsRunning: clipsRunning.map(job => ({ label: job.label })),
      held: heldJobs.length,
      comfyQueue: queueHealth
        ? { running: queueHealth.queueRunning, pending: queueHealth.queuePending }
        : null,
      server: serverJobs,
    });
    return buildAppStatus({ health, eta, ...jobs });
  }, [activeGalleryJobs, clipJobs, heldJobs, queueHealth, serverJobs, health, eta]);

  // The jobs panel's ▾: shown while anything is going, as the "2 jobs" chip was.
  const queueDepth = (queueHealth?.queuePending ?? 0) + (queueHealth?.queueRunning ?? 0);
  const jobCount = Math.max(totalActiveCount, activeGalleryJobs.length, queueDepth);
  const showPanelToggle = jobCount > 0;

  useEffect(() => {
    if (!showPanelToggle) return;
    return markJobsInHeader();
  }, [showPanelToggle]);

  // The sidebar sits at the foot of the screen: its panel opens from the bottom, as before.
  const panelAnchor = variant === 'sidebar' ? 'bottom' : 'top';
  const openPanel = () => {
    openSystemTrayPanel(panelAnchor);
    onNavigate?.();
  };

  const onServer = serverActiveCount > 0 ? ` (${serverActiveCount} on the server)` : '';
  const toggleTitle = `${jobCount} active job${jobCount === 1 ? '' : 's'}${onServer} — show jobs here`;
  const chipBase =
    // A phone's tap area is 44 px (the header's own buttons are about 40); 32 px from 640 px.
    'inline-flex min-h-11 sm:min-h-8 items-center border text-2xs font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]';

  if (variant === 'compact') {
    // The phone view: the dot and one count, opening the jobs panel (owner, 3A). The full line
    // is read out and is the tooltip; the Queue is one tab away on the dock.
    return (
      <Button
        variant="outline"
        type="button"
        data-testid="app-status-compact"
        data-tone={status.tone}
        data-engine={status.engine}
        title={`${status.text}. Show jobs`}
        aria-label={`${status.ariaLabel.replace(/\. Open the Queue$/, '')}. Show jobs`}
        onClick={openPanel}
        className={`${chipBase} min-w-11 shrink-0 justify-center gap-1.5 rounded-[var(--radius-lg)] px-2.5 ${CHIP[status.tone]}`}
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} aria-hidden />
        {status.compact ? (
          <span aria-hidden className="whitespace-nowrap" data-testid="app-status-compact-count">
            {status.compact}
          </span>
        ) : null}
      </Button>
    );
  }

  const sidebar = variant === 'sidebar';
  const give = sidebar ? GIVE_SIDEBAR : GIVE;

  return (
    // From lg the header's tab row sits beside this line: a fixed width here (the chip hugs its
    // right edge) keeps the tabs still while the words change (they slid 90 px between idle,
    // offline and rendering). Below lg there is no tab row, so it is as wide as its words.
    // 1024–1279 px is the tightest (owner, 4C): the tabs are padded less there and the line is
    // 13.5rem, room for "ComfyUI ready" whole. The sidebar's line is as wide as the sidebar.
    <div
      className={
        sidebar
          ? 'flex w-full min-w-0 items-stretch'
          : 'flex min-w-0 items-stretch justify-end lg:w-[13.5rem] xl:w-[23rem]'
      }
      data-testid="app-status"
      data-variant={variant}
    >
      <Link
        href={queueHref}
        onClick={onNavigate}
        data-testid="app-status-line"
        data-tone={status.tone}
        data-engine={status.engine}
        title={status.ariaLabel}
        className={`${chipBase} min-w-0 gap-1.5 px-2 py-1.5 sm:gap-2 sm:px-2.5 ${sidebar ? 'flex-1' : ''} ${CHIP[status.tone]} ${
          showPanelToggle
            ? 'rounded-l-[var(--radius-lg)] rounded-r-none'
            : 'rounded-[var(--radius-lg)]'
        }`}
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} aria-hidden />
        {/* One line: the full words from 640 px, counts only on a phone. A screen reader
            hears the full line at every width (a cut name included), then where it goes.
            When the header is tight (1024, 1280 px, or a long name) the name is cut first and
            a count is never cut: "ComfyUI ready · Writing t… · 2 waiting". */}
        <span
          aria-hidden
          className={
            sidebar
              ? 'flex min-w-0 flex-wrap'
              : 'hidden min-w-0 max-w-[17rem] whitespace-nowrap sm:flex lg:max-w-none'
          }
          data-testid="app-status-text"
        >
          {status.deskParts.map((part, index) => (
            <span key={`${index}-${part.text}`} data-give={part.give} className={give[part.give]}>
              {index > 0 ? `\u00a0· ${part.text}` : part.text}
            </span>
          ))}
        </span>
        {/* A row one line high that wraps and clips: when Continue and More leave little room,
            the later parts ("· 2 waiting") drop out whole instead of being cut mid-word. */}
        {sidebar ? null : (
          <span
            aria-hidden
            className="flex h-[1lh] min-w-0 flex-wrap overflow-hidden whitespace-nowrap sm:hidden"
            data-testid="app-status-short"
          >
            {status.shortParts.map((part, index) => (
              <span key={part} className={index === 0 ? 'truncate' : undefined}>
                {index > 0 ? `\u00a0· ${part}` : part}
              </span>
            ))}
          </span>
        )}
        <span className="sr-only">{status.ariaLabel}</span>
      </Link>
      {showPanelToggle ? (
        <Button
          variant="outline"
          type="button"
          data-testid="active-jobs-chip"
          data-server-jobs={serverActiveCount}
          title={toggleTitle}
          aria-label={`Show jobs here, ${jobCount} active`}
          onClick={openPanel}
          className={`${chipBase} min-w-11 sm:min-w-8 justify-center rounded-l-none rounded-r-[var(--radius-lg)] border-l-0 px-2 ${CHIP[status.tone]}`}
        >
          <span aria-hidden>▾</span>
        </Button>
      ) : null}
    </div>
  );
}
