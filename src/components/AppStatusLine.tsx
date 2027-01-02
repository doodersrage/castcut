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
 * ('compact': the dot and what fits of its words, opening the jobs panel, or the Queue when the
 * panel has nothing to show).
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  refreshSharedHealth,
  subscribeSharedHealth,
  type RawHealthResponse,
} from '@/lib/storage/shared-health-poll';
import { useSystemTrayState } from '@/hooks/useSystemTrayState';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { galleryCardCaption } from '@/lib/gallery/card-caption';
import { estimateQueueEta, formatEta } from '@/lib/queue/eta';
import HeldBestAutoFlush from '@/components/queue/HeldBestAutoFlush';
import { openSystemTrayPanel, systemTrayPanelCanOpen } from '@/lib/app/system-tray-panel';
import {
  appStatusHealth,
  appStatusJobs,
  buildAppStatus,
  fitAppStatusParts,
  fitAppStatusPartsWrapped,
  type AppStatusHealth,
  type AppStatusPart,
  type AppStatusTone,
} from '@/lib/app/app-status';

/** The same interval the header's health chip asked at (the shared poll runs the fastest asked). */
const HEALTH_POLL_MS = 60_000;

/** Between two pieces of the line (a no-break space: a piece never starts a row with "·"). */
const SEP = '\u00a0· ';

/** The most rows a line takes (two fit the header's own height; it never grows). */
const MAX_ROWS = 2;

/**
 * The line's pieces, as many as fit the room there is, by the one rule in app-status.ts
 * (fitAppStatusParts): whole pieces drop out in a fixed order, a name shortens only at a word,
 * and nothing is ever cut mid-word. 'line': one row (it takes a second only when what never
 * drops can't fit one). 'wrap': rows, as many as it needs (the Studio sidebar).
 *
 * The room is measured, not guessed. Where the line's frame has a set width (the Film header
 * from 1024 px), the room is what the frame leaves, and the chip hugs what shows. Elsewhere an
 * invisible copy of every piece sizes the box as the whole line would, the header's layout
 * squeezes that box, and the pieces that fit its width show.
 */
function FittedParts({
  parts,
  layout,
  className,
  testId,
  frame,
}: {
  parts: readonly AppStatusPart[];
  layout: 'line' | 'wrap';
  className: string;
  testId: string;
  /** The line's frame: room it leaves beside the chip is room for the words too. */
  frame?: RefObject<HTMLDivElement | null>;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<readonly AppStatusPart[]>(parts);
  // What never drops is wider than one row: its words wrap onto a second (never cut).
  const [rows, setRows] = useState(false);

  useLayoutEffect(() => {
    const room = box.current;
    const ruler = meter.current;
    if (!room || !ruler) return;
    const width = (text: string) => {
      ruler.textContent = text;
      return ruler.getBoundingClientRect().width;
    };
    const sized = () =>
      sizer.current ? getComputedStyle(sizer.current).display !== 'none' : false;
    const fit = () => {
      // The frame's free room (it has a set width): only where no invisible copy sizes the box.
      const outer = frame?.current;
      const free =
        outer && !sized()
          ? outer.clientWidth -
            [...outer.children].reduce((sum, child) => sum + (child as HTMLElement).offsetWidth, 0)
          : 0;
      const available = room.clientWidth + Math.max(0, free) + 0.5;
      const fits = (texts: readonly string[]) => width(texts.join(SEP)) <= available;
      // As the rows lay out (the words flow, breaking only at a space): no word wider than the
      // room, and no more than MAX_ROWS rows.
      const fitsTwoRows = (texts: readonly string[]) => {
        let rowCount = 1;
        let row = '';
        for (const word of texts.join(SEP).split(' ')) {
          if (width(word) > available) return false;
          const longer = row ? `${row} ${word}` : word;
          if (width(longer) <= available) row = longer;
          else {
            rowCount += 1;
            row = word;
          }
        }
        return rowCount <= MAX_ROWS;
      };
      const next =
        layout === 'wrap'
          ? // With the "·" that may end its row.
            fitAppStatusPartsWrapped(parts, text => width(`${text}\u00a0·`) <= available)
          : fitAppStatusParts(parts, fits, fitsTwoRows);
      setRows(layout === 'line' && !fits(next.map(part => part.text)));
      setShown(prev =>
        prev.length === next.length && prev.every((part, i) => part.text === next[i]!.text)
          ? prev
          : next
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(room);
    if (frame?.current) observer.observe(frame.current);
    // Widths change once the web font is in, with the box the same size.
    void document.fonts?.ready.then(fit);
    return () => observer.disconnect();
  }, [parts, layout, frame]);

  return (
    <span
      ref={box}
      aria-hidden
      // Two rows sit in the header's own height (it never grows), each tall enough for its
      // letters' whole height (the box clips: tighter, a row's tops and tails were cut).
      className={`relative min-w-0 overflow-hidden ${rows ? 'leading-[1.4]' : ''} ${className}`}
      data-rows={rows ? '2' : undefined}
    >
      {layout === 'line' ? (
        // Sizes the box as the whole line would be; never seen. Not where the frame has a set
        // width (from lg in the Film header): there the chip hugs what shows.
        <span
          ref={sizer}
          className={`invisible block h-0 whitespace-nowrap ${frame ? 'lg:hidden' : ''}`}
        >
          {parts.map(part => part.text).join(SEP)}
        </span>
      ) : null}
      {/* Rows: the words flow as one text (as fitsTwoRows counts them), breaking at a space. */}
      <span className={rows ? 'block' : 'flex flex-wrap'} data-testid={testId}>
        {shown.map((part, index) => (
          <span
            key={`${part.role}-${index}`}
            data-role={part.role}
            data-shown={part.text}
            // What the piece says in full (a shortened name's whole words), for checks.
            data-full={part.role === 'name' ? parts.find(p => p.role === 'name')?.text : part.text}
            className={
              rows ? 'inline' : `whitespace-nowrap ${layout === 'wrap' ? 'mr-[0.25em]' : ''}`
            }
          >
            {layout === 'wrap'
              ? // Rows: the "·" ends a row, never starts one.
                index < shown.length - 1
                ? `${part.text}\u00a0· `
                : part.text
              : index > 0
                ? `${SEP}${part.text}`
                : part.text}
          </span>
        ))}
      </span>
      <span ref={meter} className="invisible absolute left-0 top-0 whitespace-nowrap" />
    </span>
  );
}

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

/**
 * Set on <html> while the phone view's compact status shows words beside its dot: the header
 * then shows the app's icon alone, without its name and film line (owner, #286 3B).
 */
export const STATUS_COMPACT_ATTR = 'data-status-compact';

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
  phoneCompact = false,
  onNavigate,
}: {
  queueHref?: string;
  variant?: AppStatusLineVariant;
  /**
   * The header at phone width (below 640 px) shows the compact form instead of the line and its
   * ▾: one tap on it opens the jobs panel (owner, #286 C: the Film header, where the ▾ left too
   * little room for "1 needs you" and a problem on two rows).
   */
  phoneCompact?: boolean;
  /** Called after the line or its ▾ is pressed (the Studio's phone menu closes). */
  onNavigate?: () => void;
}) {
  const [health, setHealth] = useState<AppStatusHealth | null>(null);
  const [rawHealth, setRawHealth] = useState<RawHealthResponse>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const {
    activeGalleryJobs,
    heldJobs,
    clipJobs,
    queueHealth,
    serverJobs,
    serverActiveCount,
    totalActiveCount,
    hasActivity,
    primary,
  } = useSystemTrayState({ pollAssets: false });
  // A press on the compact form opens the jobs panel only where the panel can show (the tray's
  // own rule: jobs going, off the Queue page); else it goes to the Queue instead.
  const pathname = usePathname();
  const panelCanOpen = systemTrayPanelCanOpen({ hasActivity, primary, pathname });

  useEffect(() => {
    const unsubscribe = subscribeSharedHealth(data => {
      scheduleAfterCommit(() => {
        setRawHealth(data);
        setHealth(appStatusHealth(data));
      });
    }, HEALTH_POLL_MS);
    const onFocus = () => void refreshSharedHealth({ force: true });
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // One global auto-flush for held Best jobs across every page (desk and phone, #1130).
  // Reuses the shared health poll above; flushHeldBestJobs locks across open tabs.
  const autoFlushNode = <HeldBestAutoFlush rawHealth={rawHealth} heldJobs={heldJobs} />;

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

  const compactWords = variant === 'compact' ? status.compact : '';
  useEffect(() => {
    if (!compactWords) return;
    document.documentElement.setAttribute(STATUS_COMPACT_ATTR, '');
    return () => document.documentElement.removeAttribute(STATUS_COMPACT_ATTR);
  }, [compactWords]);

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

  // The phone view: the dot and what fits of its words, opening the jobs panel (owner, 3A). A
  // problem is named in words, never the dot alone; with room for one thing only, the problem
  // shows and a count gives way (the one rule, fitAppStatusParts). The full line is read out
  // and is the tooltip. When the jobs panel has nothing to show (the tray's own rule), a press
  // goes to the Queue instead: the panel would not open, and the press did nothing.
  const compactClass = (extra: string) =>
    `${chipBase} justify-center gap-1.5 rounded-[var(--radius-lg)] px-2.5 has-[[data-rows]]:py-0.5 ${status.compact ? 'min-w-0' : 'min-w-11 shrink-0'} ${CHIP[status.tone]} ${extra}`;
  const compactInside = (
    <>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} aria-hidden />
      {status.compact ? (
        <FittedParts
          parts={status.compactParts}
          layout="line"
          className="block text-left"
          testId="app-status-compact-count"
        />
      ) : null}
    </>
  );
  const compactButton = (extra = '') =>
    panelCanOpen ? (
      <Button
        variant="outline"
        type="button"
        data-testid="app-status-compact"
        data-opens="jobs"
        data-tone={status.tone}
        data-engine={status.engine}
        title={`${status.text}. Show jobs`}
        aria-label={`${status.ariaLabel.replace(/\. Open the Queue$/, '')}. Show jobs`}
        onClick={openPanel}
        className={compactClass(extra)}
      >
        {compactInside}
      </Button>
    ) : (
      // No jobs panel to open (all well, only a problem or a notice, or on the Queue page): the
      // Queue, where ComfyUI's state and the way to Settings are.
      <Link
        href={queueHref}
        onClick={onNavigate}
        data-testid="app-status-compact"
        data-opens="queue"
        data-tone={status.tone}
        data-engine={status.engine}
        title={`${status.text}. Open the Queue`}
        aria-label={status.ariaLabel}
        // The same look as the button (Button variant="outline").
        className={`ui-btn-outline ${compactClass(extra)}`}
      >
        {compactInside}
      </Link>
    );

  const sidebar = variant === 'sidebar';

  const line = (
    // From lg the header's tab row sits beside this line: a fixed width here (the chip hugs its
    // right edge) keeps the tabs still while the words change (they slid 90 px between idle,
    // offline and rendering). Below lg there is no tab row, so it is as wide as its words.
    // 1024–1279 px is the tightest (owner, 4C): the tabs are padded less there and the line is
    // 13.5rem, room for "ComfyUI ready" whole. Up to 1440 px the bell and Continue need the
    // room. The sidebar's line is as wide as the sidebar.
    <div
      className={
        sidebar
          ? 'flex w-full min-w-0 items-stretch'
          : `${phoneCompact ? 'hidden sm:flex' : 'flex'} min-w-0 items-stretch justify-end lg:w-[13.5rem] xl:w-[18.5rem] min-[90rem]:w-[23rem]`
      }
      data-testid="app-status"
      ref={frameRef}
      data-variant={variant}
    >
      <Link
        href={queueHref}
        onClick={onNavigate}
        data-testid="app-status-line"
        data-tone={status.tone}
        data-engine={status.engine}
        data-full-text={status.text}
        title={status.ariaLabel}
        className={`${chipBase} min-w-0 gap-1.5 px-2 py-1.5 has-[[data-rows]]:py-0.5 sm:gap-2 sm:px-2.5 ${sidebar ? 'flex-1' : ''} ${CHIP[status.tone]} ${
          showPanelToggle
            ? 'rounded-l-[var(--radius-lg)] rounded-r-none'
            : 'rounded-[var(--radius-lg)]'
        }`}
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} aria-hidden />
        {/* The full words from 640 px, counts only on a phone; a narrow line drops whole
            pieces by the one rule (app-status.ts), never cutting a word. A screen reader hears
            the full line at every width, then where it goes. */}
        {sidebar ? (
          <FittedParts
            parts={status.deskParts}
            layout="wrap"
            className="flex-1"
            testId="app-status-text"
          />
        ) : (
          <>
            <FittedParts
              parts={status.deskParts}
              layout="line"
              className="hidden max-w-[17rem] sm:block lg:max-w-none"
              testId="app-status-text"
              frame={frameRef}
            />
            <FittedParts
              parts={status.shortParts}
              layout="line"
              className="block sm:hidden"
              testId="app-status-short"
            />
          </>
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
  return (
    <>
      {autoFlushNode}
      {variant === 'compact' ? (
        compactButton()
      ) : phoneCompact ? (
        <>
          {compactButton('sm:hidden')}
          {line}
        </>
      ) : (
        line
      )}
    </>
  );
}
