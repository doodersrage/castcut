'use client';

import type { ReactNode } from 'react';
import { createContext, useEffect, useRef, useState } from 'react';
import { loadCollapsibleOpen, saveCollapsibleOpen } from '@/lib/app/collapsible-persist';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';

/**
 * The title of the CollapsibleSection a component sits in. A ToolSection inside one with the same
 * title leaves its own heading out, so the heading shows once (Cast bible, 2026-12-18).
 */
export const CollapsibleTitleContext = createContext<string | null>(null);

export function CollapsibleSection({
  title,
  summary,
  defaultOpen = true,
  persistKey,
  openSignal,
  testId,
  children,
  className = '',
}: {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  /** When set, open/closed state is remembered across sessions. */
  persistKey?: string;
  /** Increment to open this section (e.g. from an in-page jump link) without toggling it closed. */
  openSignal?: number;
  testId?: string;
  children: ReactNode;
  className?: string;
}) {
  const storageId = persistKey?.trim() || '';
  const initialSignal = openSignal ?? 0;
  const [open, setOpen] = useState(initialSignal > 0 ? true : defaultOpen);
  // A toggle made before the saved state is restored wins — the deferred restore used to fold
  // a section the user had just opened (and reset what was inside it).
  const toggledRef = useRef(initialSignal > 0);
  const lastSignalRef = useRef(initialSignal);

  useEffect(() => {
    if (!storageId) {
      return;
    }
    scheduleAfterCommit(() => {
      if (toggledRef.current) return;
      setOpen(loadCollapsibleOpen(storageId, defaultOpen));
    });
  }, [defaultOpen, storageId]);

  useEffect(() => {
    const next = openSignal ?? 0;
    if (next <= lastSignalRef.current) return;
    lastSignalRef.current = next;
    toggledRef.current = true;
    scheduleAfterCommit(() => {
      setOpen(true);
      if (storageId) {
        saveCollapsibleOpen(storageId, true);
      }
    });
  }, [openSignal, storageId]);

  return (
    <details
      open={open}
      data-testid={testId}
      // A named group: inside an open section, a closed nested one matched the parent's plain
      // `group` and showed its arrow flipped.
      className={`ui-collapsible group/collapsible ${className}`.trim()}
      onToggle={event => {
        const nextOpen = event.currentTarget.open;
        if (nextOpen !== open) toggledRef.current = true;
        setOpen(nextOpen);
        if (storageId) {
          saveCollapsibleOpen(storageId, nextOpen);
        }
      }}
    >
      <summary
        className="list-none marker:content-none [&::-webkit-details-marker]:hidden"
        onClick={event => {
          // Saved on the press too: the browser fires `toggle` only after it has drawn the change,
          // and a reload before then lost the state just chosen (#561).
          const details = event.currentTarget.parentElement;
          if (storageId && details instanceof HTMLDetailsElement) {
            saveCollapsibleOpen(storageId, !details.open);
          }
        }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <p className="type-heading">{title}</p>
            {summary ? <p className="type-caption">{summary}</p> : null}
          </div>
          <span
            aria-hidden
            className="type-caption mt-0.5 shrink-0 transition group-open/collapsible:rotate-180"
          >
            ▾
          </span>
        </div>
      </summary>
      <div className="ui-collapsible-body ui-block-group">
        <CollapsibleTitleContext.Provider value={title}>
          {children}
        </CollapsibleTitleContext.Provider>
      </div>
    </details>
  );
}
