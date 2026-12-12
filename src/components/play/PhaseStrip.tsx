'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A film's phases inside one page (Short: Stills → Animate → Cut film → Save film; Story: the same
 * less Save), named for what they belong to ("This short"). Unnumbered, with arrows: numbered,
 * they read as a second set of Film's own steps (1. Cast · 2. Short · 3. Cut film) — two "3. Cut
 * film" on one page (UI audit 2026-11-12). The current phase tinted, done ones green.
 */
export default function PhaseStrip({
  scope,
  phases,
  activeIndex,
  details = {},
  testId,
}: {
  /** What the phases belong to: "This Day", "This Story". */
  scope: string;
  phases: ReadonlyArray<{ id: string; label: string; description: string }>;
  activeIndex: number;
  /** A count after a phase's name ("4/4"), by phase id. */
  details?: Record<string, string>;
  /** `day-play-phases` → the list; each chip `day-play-phase-<id>`. */
  testId: string;
}) {
  const activePhase = phases[activeIndex]?.id ?? '';
  // On a phone the strip scrolls sideways, and its chips aren't focusable: the strip itself is a
  // tab stop then, so the keyboard reaches it (axe scrollable-region-focusable, 2026-12-11), and
  // the arrow keys, Home and End scroll it (Chromium did not scroll it natively from the arrow
  // keys). Only while it overflows: wrapped (sm and up) it would be an empty tab stop.
  const stripRef = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => setScrolls(strip.scrollWidth > strip.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    // The strip's own width (rotation, a breakpoint) and its contents' (a count after a phase).
    observer.observe(strip);
    for (const child of strip.children) observer.observe(child);
    return () => observer.disconnect();
  }, [phases.length]);
  return (
    // One line on a phone too (it wrapped "4. Save film" under the rest): it scrolls sideways,
    // as Film's step strip does.
    <div
      ref={stripRef}
      data-testid={`${testId}-strip`}
      {...(scrolls
        ? { tabIndex: 0, role: 'region', 'aria-label': `${scope} — phases (scrolls sideways)` }
        : {})}
      onKeyDown={event => {
        if (!scrolls || event.target !== event.currentTarget) return;
        const strip = event.currentTarget;
        const step = Math.max(40, Math.round(strip.clientWidth * 0.4));
        const left =
          event.key === 'ArrowRight'
            ? strip.scrollLeft + step
            : event.key === 'ArrowLeft'
              ? strip.scrollLeft - step
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? strip.scrollWidth
                  : null;
        if (left === null) return;
        event.preventDefault();
        strip.scrollTo({ left });
      }}
      className="-mx-1 flex items-center gap-2 overflow-x-auto rounded-[var(--radius-md)] px-1 [scrollbar-width:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
    >
      <span className="type-caption shrink-0 text-[var(--text-muted)]">{scope}</span>
      <ol
        className="flex shrink-0 gap-2 sm:shrink sm:flex-wrap"
        data-testid={testId}
        data-active-phase={activePhase}
        aria-label={`${scope} — phases`}
      >
        {phases.map((phase, index) => {
          const done = index < activeIndex;
          const active = index === activeIndex;
          const detail = details[phase.id];
          return (
            <li key={phase.id} className="flex shrink-0 items-center gap-2">
              {index > 0 ? (
                <span aria-hidden className="type-caption text-[var(--text-muted)]">
                  →
                </span>
              ) : null}
              <span
                className={`rounded-[var(--radius-md)] border px-2.5 py-1 type-caption ${
                  active
                    ? 'border-[var(--accent-border)] bg-[var(--accent-muted)] text-[var(--accent-text)]'
                    : done
                      ? 'border-[var(--tint-success-border)] text-[var(--tint-success-text)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                }`}
                data-testid={`${testId.replace(/s$/, '')}-${phase.id}`}
                data-active={active ? 'true' : 'false'}
                data-done={done ? 'true' : 'false'}
                aria-current={active ? 'step' : undefined}
                title={phase.description}
              >
                {phase.label}
                {detail ? ` · ${detail}` : ''}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
