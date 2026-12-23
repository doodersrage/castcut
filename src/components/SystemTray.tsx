'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { shortErrorText, toastQueueOutcome } from '@/lib/app/toast';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import {
  listenRetryLastFailedQueue,
  retryLastFailedQueueOnce,
} from '@/lib/queue/last-failed-queue';
import {
  clearSystemTrayMessages,
  dismissSystemTrayMessage,
  pushSystemTrayMessage,
  type SystemTrayMessage,
} from '@/lib/app/system-tray-messages';
import { useSystemTrayState } from '@/hooks/useSystemTrayState';
import { useServerJobsListed } from '@/hooks/useServerJobsCounts';
import { COMFY_ASSET_JOBS_UPDATED_EVENT } from '@/lib/comfyui/comfy-asset-events';
import { cancelComfyGalleryJob, toastCancelOutcome } from '@/lib/comfyui/queue-cancel';
import { TrayNotice } from '@/components/system-tray/TrayNotice';
import { SystemTrayActivityCard } from '@/components/system-tray/SystemTrayActivityCard';
import {
  listenSystemTrayPanel,
  systemTrayHasContent,
  systemTrayPanelCanOpen,
  type SystemTrayPanelAnchor,
} from '@/lib/app/system-tray-panel';
import { Button } from '@/components/ui/Button';
import ModalPortal from '@/components/ui/ModalPortal';
import { Z_INDEX } from '@/components/ui/z-index';

/** Whether a modal (a sheet, a dialog: portalled onto document.body) is open. */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(Boolean(document.querySelector('[aria-modal="true"]')));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, []);
  return open;
}

/** Space the floating Engine button keeps above this tray. Published on <html>. */
export const SYSTEM_TRAY_HEIGHT_VAR = '--system-tray-height';
const SYSTEM_TRAY_CLEARANCE_PX = 12;

export default function SystemTray() {
  const pathname = usePathname();
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  // Where the jobs panel opens from: a header chip ('top') or the corner card / sidebar chip.
  const [anchor, setAnchor] = useState<SystemTrayPanelAnchor>('bottom');
  const [showAllNotices, setShowAllNotices] = useState(false);
  const [cancellingGalleryIds, setCancellingGalleryIds] = useState<Set<string>>(() => new Set());
  const {
    activeGalleryJobs,
    heldJobs,
    assetJobs,
    clipJobs,
    queueHealth,
    primary,
    totalActiveCount,
    hasActivity,
    trayMessages,
    refresh,
    serverJobs,
  } = useSystemTrayState({ serverJobsOpen: expanded });
  // "On the server" in the open panel, where a feature lists the server's jobs (Castcut's Play).
  const serverJobsListed = useServerJobsListed();

  const cancelAssetJob = (jobId: string) => {
    void fetch('/api/comfyui/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel', jobId }),
    })
      .then(() => {
        window.dispatchEvent(new CustomEvent(COMFY_ASSET_JOBS_UPDATED_EVENT));
        refresh();
      })
      .catch(() => {
        // tray cancel is best-effort
      });
  };

  const cancelGalleryJob = (entry: ComfyGalleryEntry) => {
    if (!entry.promptId?.trim() || cancellingGalleryIds.has(entry.id)) {
      return;
    }
    setCancellingGalleryIds(prev => new Set(prev).add(entry.id));
    void cancelComfyGalleryJob(entry)
      .then(result => {
        toastCancelOutcome(result);
        if (result.ok) refresh();
      })
      .catch(() => {
        toastQueueOutcome({ ok: false, text: 'Cancel failed.' });
      })
      .finally(() => {
        setCancellingGalleryIds(prev => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
      });
  };

  useEffect(
    // A Retry pressed before this tray loaded is handed over here, not lost.
    () =>
      listenRetryLastFailedQueue(
        () => {
          const running = retryLastFailedQueueOnce();
          if (!running) {
            pushSystemTrayMessage({
              text: 'Retry already running.',
              tone: 'warning',
              href: '/queue',
              ttlMs: 5000,
            });
            return;
          }
          void running
            .then(result => {
              toastQueueOutcome({
                ok: result.ok,
                text: result.message,
                href: result.ok ? '/gallery' : '/queue',
              });
            })
            .catch((error: unknown) => {
              toastQueueOutcome({
                ok: false,
                text: shortErrorText(error, 'Retry failed.'),
                href: '/queue',
              });
            });
        },
        {
          // Pressed too long before the tray loaded: not run, and said so.
          onExpired: () =>
            pushSystemTrayMessage({
              text: 'Retry last failed was not run: the page was still loading. Press it again.',
              tone: 'warning',
              href: '/gallery',
              ttlMs: 0,
            }),
        }
      ),
    []
  );

  // The jobs panel opens only where it can show (its jobs card is up): the one rule, shared with
  // the status's press (systemTrayPanelCanOpen). A press otherwise is ignored: it used to flip
  // `expanded`, and the panel then opened by itself when the next job started.
  const hasContent = systemTrayHasContent({ hasActivity, trayMessages });
  const panelCanOpen = systemTrayPanelCanOpen({ hasActivity, primary, pathname });
  const canOpenRef = useRef(panelCanOpen);
  useLayoutEffect(() => {
    canOpenRef.current = panelCanOpen;
  }, [panelCanOpen]);
  // A press handed over from before the tray listened, waiting for the jobs to arrive (the
  // chip pressed while the page loaded still opens the panel, within the same few seconds).
  const [deferred, setDeferred] = useState<{
    anchor: SystemTrayPanelAnchor;
    waitMs: number;
  } | null>(null);
  // A press made on one page never opens the panel on another: a new page drops it.
  const [prevPathname, setPrevPathname] = useState(pathname);
  const pageChanged = prevPathname !== pathname;
  const held = pageChanged ? null : deferred;
  if (pageChanged) {
    setPrevPathname(pathname);
    if (deferred) setDeferred(null);
  }
  // When the panel can't open any more (the jobs ended, or the Queue page), it closes; a
  // held press opens it as soon as it can.
  const [prevCanOpen, setPrevCanOpen] = useState(panelCanOpen);
  if (prevCanOpen !== panelCanOpen) {
    setPrevCanOpen(panelCanOpen);
    if (!panelCanOpen) setExpanded(false);
    else if (held) {
      setAnchor(held.anchor);
      setExpanded(true);
      setDeferred(null);
    }
  }

  useEffect(() => {
    if (!deferred) return;
    const timer = window.setTimeout(() => setDeferred(null), deferred.waitMs);
    return () => window.clearTimeout(timer);
  }, [deferred]);

  useEffect(
    // A chip pressed before this tray loaded is handed over here, not lost.
    () =>
      listenSystemTrayPanel((next, waitMs) => {
        if (!canOpenRef.current) {
          setExpanded(false);
          setDeferred(waitMs > 0 ? { anchor: next, waitMs } : null);
          return;
        }
        setAnchor(next);
        setExpanded(value => !value);
      }),
    []
  );

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // The header chip toggles it itself.
      if (
        target?.closest?.('[data-testid="active-jobs-chip"], [data-testid="app-status-compact"]')
      ) {
        return;
      }
      if (!rootRef.current?.contains(target as Node)) {
        setExpanded(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExpanded(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [expanded]);

  const trayVisible = hasContent;
  const modalOpen = useModalOpen();

  // A tray action while a sheet or dialog is open: focus goes back into it, so its Tab trap and
  // Escape work again (they only hear keys from inside the panel).
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !modalOpen) return;
    const onClick = (event: MouseEvent) => {
      if (!(event.target as Element | null)?.closest?.('button, a')) return;
      requestAnimationFrame(() => {
        const panel = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].at(-1);
        if (panel && !panel.contains(document.activeElement)) panel.focus();
      });
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [modalOpen, trayVisible]);

  // The Engine dock is portaled to <body> (above this shell's stacking context) and shares
  // this corner. Publish the tray's height so that button sits above the cards.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) {
      document.documentElement.style.setProperty(SYSTEM_TRAY_HEIGHT_VAR, '0px');
      return;
    }
    const publish = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      document.documentElement.style.setProperty(
        SYSTEM_TRAY_HEIGHT_VAR,
        height > 0 ? `${height + SYSTEM_TRAY_CLEARANCE_PX}px` : '0px'
      );
    };
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      document.documentElement.style.setProperty(SYSTEM_TRAY_HEIGHT_VAR, '0px');
    };
  }, [trayVisible]);

  if (!trayVisible) {
    return null;
  }

  // One notice at a time (newest first) with a count, not a stack of cards over the activity
  // card; "+N more" opens the rest. Failures are sticky, so they surface once others fade.
  const visibleNotices = showAllNotices ? trayMessages : trayMessages.slice(0, 1);
  const hiddenNoticeCount = trayMessages.length - visibleNotices.length;

  // The Queue page lists every job itself — the floating card only covered its row buttons.
  // While a sheet or dialog is open the card stays out of its way (it would sit on the sheet's
  // footer); the notices stay, so an Undo can be clicked.
  const showActivityCard = panelCanOpen && primary && !modalOpen;

  // Floats just above whatever bar is pinned to the bottom (see useBottomDockRef) — the old
  // fixed 5.5rem lift covered the mobile Queue button when a tool's bar grew, and the Play
  // kiosk nav on desktop.
  // On a phone it moves there at once: sliding, it lay over a bar that had just come up, and took
  // the taps meant for the bar's buttons (#751).
  // On document.body, so Z_INDEX.tray (90) counts against the sheets (70–78) there: inside the
  // app shell's stacking context (z-1) an open sheet covered the notices and their Undo.
  return (
    <ModalPortal>
      <div
        ref={rootRef}
        className={`pointer-events-none fixed right-4 flex w-[min(24rem,calc(100vw-2rem))] flex-col ui-tray-stack md:transition-[bottom] md:duration-200 ${
          // Phones: every notice at once ("+N") scrolls in its own box, so it leaves the page room.
          showAllNotices && !expanded
            ? 'max-md:max-h-[40dvh] max-md:overflow-y-auto max-md:overscroll-contain max-md:[&>*]:shrink-0 '
            : ''
        }${
          modalOpen
            ? // Off the open sheet's footer and close button: the top on a phone (a bottom
              // sheet), bottom-left over the backdrop on desk (a sheet on the right).
              'max-sm:top-[calc(0.75rem+env(safe-area-inset-top))] sm:right-auto sm:left-4 sm:bottom-[calc(max(env(safe-area-inset-bottom),0.25rem)+0.75rem)]'
            : anchor === 'top' && expanded
              ? 'top-[calc(4.75rem+env(safe-area-inset-top))] max-h-[calc(100dvh-6rem)] overflow-y-auto'
              : // Above a page's bar pinned at the bottom too: the phone Shot bar
                // (--page-action-bar-height) and any data-sticky-bottom bar while it is pinned
                // (--sticky-bottom-pinned, useStickyBottomBars).
                'bottom-[calc(max(var(--bottom-dock-height,0px),env(safe-area-inset-bottom),0.25rem)+max(var(--page-action-bar-height,0px),var(--sticky-bottom-pinned,0px))+0.75rem)]'
        }`}
        style={{ zIndex: Z_INDEX.tray }}
        data-testid="system-tray"
        data-modal-open={modalOpen ? 'true' : undefined}
        aria-live="polite"
      >
        {visibleNotices.map((message: SystemTrayMessage, index) => (
          <TrayNotice
            key={message.id}
            text={message.text}
            tone={message.tone}
            href={message.href}
            actionLabel={message.actionLabel}
            actionEvent={message.actionEvent}
            onAction={message.onAction}
            buttons={message.buttons}
            moreCount={index === 0 ? hiddenNoticeCount : 0}
            onShowMore={() => setShowAllNotices(true)}
            onDismiss={() => {
              dismissSystemTrayMessage(message.id);
              if (trayMessages.length <= 2) {
                setShowAllNotices(false);
              }
            }}
          />
        ))}
        {showAllNotices && trayMessages.length > 1 ? (
          <Button
            variant="quiet"
            type="button"
            className="pointer-events-auto self-end type-caption transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
            onClick={() => {
              clearSystemTrayMessages();
              setShowAllNotices(false);
            }}
          >
            Clear all
          </Button>
        ) : null}

        {showActivityCard ? (
          <SystemTrayActivityCard
            panelId={panelId}
            expanded={expanded}
            setExpanded={setExpanded}
            primary={primary}
            totalActiveCount={totalActiveCount}
            assetJobs={assetJobs}
            clipJobs={clipJobs}
            activeGalleryJobs={activeGalleryJobs}
            heldJobs={heldJobs}
            queueHealth={queueHealth}
            cancellingGalleryIds={cancellingGalleryIds}
            cancelGalleryJob={cancelGalleryJob}
            cancelAssetJob={cancelAssetJob}
            serverJobs={serverJobsListed ? serverJobs : null}
          />
        ) : null}
      </div>
    </ModalPortal>
  );
}
