'use client';

import Link from 'next/link';
import { useId, useRef, type ReactNode } from 'react';
import { ReasonTip } from './ReasonTip';
import { describedBy, isInert, nextTabIndex, swallowInertClick } from './inert';

/**
 * Line 8 (docs/ui-clickables.md): tabs switch what a page or section shows. Text items on a
 * full-width rule; the picked one is bolder with an accent bar under it. No fill, border or pill,
 * so a tab is never read as a button (lines 2–3) or a chip (line 7).
 *
 * One Tab stop (roving tabindex); ←/→ move and pick, Home/End go to the ends. A tab that can't
 * be picked right now is greyed with its reason (line 9) and is reached by the arrows, never
 * picked.
 *
 * Two views of the same thing (Cards / Shot list) are tabs at `size="sm"`. A choice that is kept
 * and changes the result (Draft / Full, Time of day) is a value picker, not tabs.
 */
export type TabOption<T extends string> = {
  value: T;
  label: ReactNode;
  /** Shown after the label, muted ("Shots · 4"). */
  count?: number;
  disabledReason?: string | null;
  testId?: string;
};

export function Tabs<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  panelId,
  className = '',
  testId,
  'aria-label': ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<TabOption<T>>;
  size?: 'md' | 'sm';
  /** The id of the panel the tabs control (aria-controls). */
  panelId?: string;
  /** Layout only. */
  className?: string;
  testId?: string;
  'aria-label': string;
}) {
  const baseId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(
    0,
    options.findIndex(option => option.value === value)
  );

  const focusAt = (index: number) => {
    refs.current[index]?.focus();
    const option = options[index];
    if (option && !isInert(option.disabledReason) && option.value !== value) onChange(option.value);
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-testid={testId}
      data-size={size}
      className={`ui-tabs ${className}`.trim()}
    >
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        const inert = isInert(option.disabledReason);
        const reasonId = `${baseId}-reason-${index}`;
        const tab = (
          <button
            key={option.value}
            ref={node => {
              refs.current[index] = node;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={panelId}
            aria-disabled={inert || undefined}
            aria-describedby={describedBy(inert && reasonId)}
            tabIndex={selected ? 0 : -1}
            data-testid={option.testId}
            data-active={selected ? 'true' : 'false'}
            data-clickable="tab"
            className="ui-tab ui-clickable ui-focus ui-hit"
            onClick={event => {
              if (swallowInertClick(event, inert)) return;
              if (!selected) onChange(option.value);
            }}
            onKeyDown={event => {
              const next = nextTabIndex(event.key, index, options.length);
              if (next === null) return;
              event.preventDefault();
              focusAt(next);
            }}
          >
            {option.label}
            {typeof option.count === 'number' ? (
              <span className="ui-tab-count"> · {option.count}</span>
            ) : null}
          </button>
        );
        return inert ? (
          <ReasonTip key={option.value} id={reasonId} reason={option.disabledReason as string}>
            {tab}
          </ReasonTip>
        ) : (
          tab
        );
      })}
    </div>
  );
}

/**
 * Tabs whose items are each their own address (phone Gallery's Stills / By film / Watch): the
 * same look, as links in a <nav>, the current one `aria-current="page"`.
 */
export function TabLinks({
  links,
  size = 'md',
  className = '',
  testId,
  'aria-label': ariaLabel,
}: {
  links: ReadonlyArray<{ href: string; label: ReactNode; current: boolean; testId?: string }>;
  size?: 'md' | 'sm';
  className?: string;
  testId?: string;
  'aria-label': string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      data-testid={testId}
      data-size={size}
      className={`ui-tabs ${className}`.trim()}
    >
      {links.map(link => (
        <Link
          key={link.href}
          href={link.href}
          aria-current={link.current ? 'page' : undefined}
          data-active={link.current ? 'true' : 'false'}
          data-testid={link.testId}
          data-clickable="tab"
          className="ui-tab ui-clickable ui-focus ui-hit"
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}

/** Wraps a tab's panel: role, label and the id the tabs point at. */
export function TabPanel({
  id,
  label,
  className = '',
  children,
}: {
  id: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div id={id} role="tabpanel" aria-label={label} className={className || undefined}>
      {children}
    </div>
  );
}
