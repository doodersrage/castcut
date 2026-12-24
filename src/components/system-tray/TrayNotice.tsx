'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { holdSystemTrayMessages } from '@/lib/app/system-tray-messages';
import { installUndoNoticeKey, UNDO_NOTICE_KEYS, UNDO_NOTICE_LABEL } from '@/lib/app/undo-notice';
import {
  NOTICE_TONE_CLASS,
  type TrayNoticeTone,
} from '@/components/system-tray/tray-notice-styles';
import { resolveQueueFailureGuideLabel } from '@/lib/queue/failure-playbook';
import { Button } from '@/components/ui/Button';
import { CardAction } from '@/components/ui/clickables';
import NoteText from '@/components/ui/NoteText';

export function TrayNotice({
  text,
  tone,
  href,
  actionLabel,
  actionEvent,
  onAction,
  buttons,
  moreCount = 0,
  onShowMore,
  onDismiss,
}: {
  text: string;
  tone: TrayNoticeTone;
  href?: string;
  actionLabel?: string;
  actionEvent?: string;
  /** Runs on the action button (an Undo); `actionEvent`, when also set, is dispatched too. */
  onAction?: () => void;
  /** Buttons under the text that run and leave the notice. */
  buttons?: Array<{ label: string; onClick: () => void }>;
  /** Older notices hidden behind this one. */
  moreCount?: number;
  onShowMore?: () => void;
  onDismiss: () => void;
}) {
  // A link's own words when the notice gives them (and no button uses them): "The run on Script",
  // not a failure guide's label.
  const linkLabel = actionLabel && !actionEvent && !onAction ? actionLabel : null;
  const hrefLabel =
    linkLabel ?? (href && !href.startsWith('http') ? resolveQueueFailureGuideLabel(href) : 'Open');
  // An Undo: Alt+Shift+Z runs it from anywhere on the page (undo-notice.ts).
  const isUndo = actionLabel === UNDO_NOTICE_LABEL && Boolean(onAction);
  useEffect(() => {
    if (isUndo) installUndoNoticeKey();
  }, [isUndo]);

  // The notice doesn't fade while the pointer or focus is on it (holdSystemTrayMessages).
  const release = useRef<(() => void) | null>(null);
  const over = useRef({ pointer: false, focus: false });
  const sync = () => {
    const held = over.current.pointer || over.current.focus;
    if (held && !release.current) release.current = holdSystemTrayMessages();
    if (!held && release.current) {
      release.current();
      release.current = null;
    }
  };
  useEffect(
    () => () => {
      release.current?.();
      release.current = null;
    },
    []
  );

  return (
    <div
      role="status"
      className={`pointer-events-auto ui-tray-notice ${NOTICE_TONE_CLASS[tone]}`}
      data-testid="tray-notice"
      onPointerEnter={() => {
        over.current.pointer = true;
        sync();
      }}
      onPointerLeave={() => {
        over.current.pointer = false;
        sync();
      }}
      onFocus={() => {
        over.current.focus = true;
        sync();
      }}
      onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        over.current.focus = false;
        sync();
      }}
    >
      <div className="flex items-start gap-3">
        {/* A setting path the notice names ("Settings → … → Get models") is a link (NoteText). */}
        {/* Phones: about six lines, then the text scrolls (the half line shows there is more). A
            long one ran past the middle of the screen, over the controls there (#751). No
            overscroll-contain, here or on the list: a swipe on the text then moved nothing else. */}
        <p className="type-caption min-w-0 flex-1 leading-relaxed max-md:max-h-32 max-md:overflow-y-auto">
          <NoteText text={text} />
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {moreCount > 0 && onShowMore ? (
            <Button
              variant="quiet"
              type="button"
              data-testid="system-tray-more-notices"
              aria-label={`Show ${moreCount} more notice${moreCount === 1 ? '' : 's'}`}
              className="rounded-full border border-[var(--border-subtle)] px-1.5 text-3xs font-medium tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
              onClick={onShowMore}
            >
              +{moreCount}
            </Button>
          ) : null}
          {href?.startsWith('http') ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="type-caption text-[var(--accent-text)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
              onClick={onDismiss}
            >
              Open
            </a>
          ) : href ? (
            <Link
              href={href}
              className="type-caption text-[var(--accent-text)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
              onClick={() => {
                if (
                  /settings|workflow-map|model-assets|lora|connection|vram|inference-engine|data/i.test(
                    href
                  )
                ) {
                  void import('@/lib/server/local-observability').then(
                    ({ notePlaybookCtaClickMetric }) => {
                      notePlaybookCtaClickMetric();
                    }
                  );
                  void Promise.all([
                    import('@/lib/queue/last-failed-queue'),
                    import('@/lib/app/system-tray-messages'),
                  ]).then(
                    ([
                      { loadLastFailedQueue, RETRY_LAST_FAILED_QUEUE_EVENT },
                      { pushSystemTrayMessage },
                    ]) => {
                      if (!loadLastFailedQueue()) {
                        return;
                      }
                      pushSystemTrayMessage({
                        text: `${hrefLabel} opened — retry the last failed queue when ready.`,
                        tone: 'info',
                        actionLabel: 'Retry',
                        actionEvent: RETRY_LAST_FAILED_QUEUE_EVENT,
                        ttlMs: 20_000,
                      });
                    }
                  );
                }
                onDismiss();
              }}
            >
              {hrefLabel}
            </Link>
          ) : null}
          {actionLabel && (actionEvent || onAction) ? (
            <Button
              variant="quiet"
              type="button"
              className="type-caption text-[var(--accent-text)] transition hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
              data-testid="tray-notice-action"
              aria-keyshortcuts={isUndo ? UNDO_NOTICE_KEYS : undefined}
              title={isUndo ? `${actionLabel} (${UNDO_NOTICE_KEYS})` : undefined}
              onClick={() => {
                onAction?.();
                if (actionEvent) window.dispatchEvent(new Event(actionEvent));
                onDismiss();
              }}
            >
              {actionLabel}
            </Button>
          ) : null}
          <Button
            variant="quiet"
            type="button"
            aria-label="Dismiss"
            className="type-caption transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
            onClick={onDismiss}
          >
            ✕
          </Button>
        </div>
      </div>
      {buttons?.length ? (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          {buttons.map(button => (
            <CardAction key={button.label} label={button.label} onClick={button.onClick} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
