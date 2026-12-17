'use client';

import { useRef, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import type { ProductionAction } from '@/lib/film/production-next';

/**
 * The "What next" list (Film item 2), shared by Film Director and the Film page: the next actions
 * (production-next.ts) not put off, each opening its tool, with **Later** to put one off for a day
 * in this browser. Film Director lists five and expands in place; the Film page lists three and
 * links to Film Director for the rest (`allHref`).
 */
export default function WhatNextList({
  testId,
  listed,
  total,
  snoozed,
  limit,
  allHref,
  go = href => href,
  onLater,
  onShowSnoozed,
  notes,
  noShots,
}: {
  /** Prefix of every test id (`director-next`, `play-film-next`). */
  testId: string;
  /** The actions not put off, most pressing first. */
  listed: readonly ProductionAction[];
  /** Every action, put off or not. */
  total: number;
  /** How many are put off. */
  snoozed: number;
  /** How many show at first. */
  limit: number;
  /** Where the full list is (Film Director); none: **Show all** expands in place. */
  allHref?: string;
  /** Maps a tool's address (the phone's own pages on /m). */
  go?: (href: string) => string;
  onLater: (action: ProductionAction) => void;
  onShowSnoozed: () => void;
  /** The review notes' fetch: still asking, or it failed (the list is then missing them). */
  notes?: { status: 'ready' | 'loading' | 'error'; retry: () => void };
  /**
   * The Cast has no shots yet: "every shot has a kept take" would be said of none (V5
   * walkthrough, 2026-12-16 — a new Cast's Film page said it).
   */
  noShots?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  // An item put off leaves the list; focus stays in the list rather than falling to the page.
  const listRef = useRef<HTMLDivElement>(null);
  const shown = expanded && !allHref ? listed : listed.slice(0, limit);
  const more = listed.length > limit;

  return (
    <div ref={listRef} tabIndex={-1} className="outline-none" data-testid={`${testId}-list`}>
      {listed.length ? (
        <ol className="space-y-2">
          {shown.map(action => (
            <li
              key={action.id}
              className="flex flex-wrap items-center gap-3"
              data-testid={`${testId}-${action.kind}`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{action.title}</p>
                <p className="type-caption text-[var(--text-muted)]">{action.detail}</p>
              </div>
              {action.href && action.cta ? (
                <ButtonLink href={go(action.href)} size="sm" variant="secondary">
                  {action.cta}
                </ButtonLink>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                title="Put this off for a day — it comes back sooner if it changes"
                aria-label={`Later: ${action.title}`}
                data-testid={`${testId}-later-${action.kind}`}
                onClick={() => {
                  onLater(action);
                  listRef.current?.focus();
                }}
              >
                Later
              </Button>
            </li>
          ))}
        </ol>
      ) : total ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid={`${testId}-all-later`}>
          Everything here is put off until later.
        </p>
      ) : notes && notes.status !== 'ready' ? null : (
        <p className="type-caption text-[var(--text-muted)]" data-testid={`${testId}-none`}>
          <span className="font-medium text-[var(--text-secondary)]">What next:</span> nothing
          waiting on you —{' '}
          {noShots
            ? 'no shots yet.'
            : 'every shot has a kept take, no job failed and nothing is flagged.'}
        </p>
      )}
      {more || (allHref && total) ? (
        allHref ? (
          <ButtonLink
            href={go(allHref)}
            size="sm"
            variant="ghost"
            className="mt-2"
            data-testid={`${testId}-all`}
          >
            {more ? `Show all ${listed.length} in Film Director` : 'Open Film Director'}
          </ButtonLink>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="mt-2"
            aria-expanded={expanded}
            data-testid={`${testId}-more`}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Show fewer' : `Show all ${listed.length}`}
          </Button>
        )
      ) : null}
      {snoozed ? (
        <p className="type-caption mt-2 flex flex-wrap items-center gap-2 text-[var(--text-muted)]">
          <span data-testid={`${testId}-snoozed`}>{snoozed} put off until later</span>
          <Button
            size="sm"
            variant="ghost"
            data-testid={`${testId}-unsnooze`}
            onClick={onShowSnoozed}
          >
            Show them
          </Button>
        </p>
      ) : null}
      {notes?.status === 'loading' ? (
        <p
          role="status"
          className="type-caption mt-2 text-[var(--text-muted)]"
          data-testid={`${testId}-notes-loading`}
        >
          Checking review notes on the latest films…
        </p>
      ) : notes?.status === 'error' ? (
        <p
          role="alert"
          className="type-caption mt-2 flex flex-wrap items-center gap-2"
          data-testid={`${testId}-notes-error`}
        >
          <span className="ui-status-danger">
            Couldn’t check the review notes on the latest films — any there are not listed.
          </span>
          <Button
            size="sm"
            variant="ghost"
            data-testid={`${testId}-notes-retry`}
            onClick={notes.retry}
          >
            Try again
          </Button>
        </p>
      ) : null}
    </div>
  );
}
