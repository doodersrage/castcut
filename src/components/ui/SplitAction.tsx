'use client';

import type { ReactNode } from 'react';

export type SplitActionOption = { value: string; label: string };

/**
 * One action and the choice that shapes it, drawn as one outlined control: the button on the left,
 * a native select joined to its right edge ("Render the short (4 shots) | Stills ▾", 2026-12-12).
 * Each half is its own control with its own focus ring (the button's from ui-btn-secondary, the
 * select's here) and keyboard: Tab reaches both, the select's arrow keys change it. On a phone the
 * control fills the row and both halves are at least 44 px tall. Outlined on purpose: the page's
 * one solid button is picked elsewhere (Short's short-main-action.ts). In a size container under
 * 18 rem (Short's desk page on a phone-wide window) the select narrows, and the label truncates
 * rather than push the select out of the row.
 */
export function SplitAction({
  children,
  onClick,
  disabled,
  title,
  testId,
  value,
  options,
  onChange,
  selectLabel,
  selectTestId,
  selectTitle,
}: {
  /** The button's label. */
  children: ReactNode;
  onClick: () => void;
  /** Both halves. */
  disabled?: boolean;
  title?: string;
  testId?: string;
  value: string;
  options: readonly SplitActionOption[];
  onChange: (value: string) => void;
  /** The select's accessible name: what the choice changes ("What Render the short makes"). */
  selectLabel: string;
  selectTestId?: string;
  selectTitle?: string;
}) {
  return (
    <span
      className="inline-flex items-stretch max-md:w-full"
      data-testid={testId && `${testId}-split`}
    >
      <button
        type="button"
        className="ui-btn-secondary ui-btn-sm relative min-w-0 rounded-r-none whitespace-nowrap focus-visible:z-10 max-md:!min-h-11 max-md:flex-1"
        disabled={disabled}
        title={title}
        data-testid={testId}
        onClick={onClick}
      >
        {/* Never wider than the row: an ellipsis before an overflow (a narrow desk page). */}
        <span className="min-w-0 truncate">{children}</span>
      </button>
      <select
        aria-label={selectLabel}
        className="relative -ml-px min-h-9 w-[8.5rem] cursor-pointer rounded-l-none rounded-r-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 text-[0.8125rem] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] focus-visible:z-10 focus-visible:shadow-[0_0_0_3px_var(--accent-ring)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 max-md:!min-h-11 max-md:w-[7.5rem] max-md:shrink-0 @max-[18rem]:w-[6.5rem]"
        value={value}
        disabled={disabled}
        title={selectTitle}
        data-testid={selectTestId}
        onChange={event => onChange(event.target.value)}
      >
        {options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}
