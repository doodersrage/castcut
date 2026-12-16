'use client';

import { useId, useRef, type ReactNode } from 'react';
import { ReasonTip } from './ReasonTip';
import { describedBy, isInert, nextTabIndex, swallowInertClick } from './inert';

/**
 * A value picker (docs/ui-clickables.md, "Outside the rule"): pick exactly one of a few values
 * that are kept and change the result (Rating, People, Time of day, Draft / Full). It works like
 * a form field, a select drawn as a row: role=radiogroup, one Tab stop, ←/→ (and ↑/↓) move and
 * pick, Home/End go to the ends.
 *
 * The picked option is a raised segment with semibold text and a border, never a solid accent
 * fill, so the page keeps one solid button (line 2). Not tabs (line 8: those switch what is
 * shown) and not chips (line 7: several chips can be on at once).
 */
export type ChoiceOption<T extends string> = {
  value: T;
  label: ReactNode;
  disabledReason?: string | null;
  testId?: string;
  /** Accessible name when the label is not plain words (an icon, a short form). */
  ariaLabel?: string;
  /** What picking it does, on hover. */
  title?: string;
};

const ARROWS: Record<string, string> = { ArrowDown: 'ArrowRight', ArrowUp: 'ArrowLeft' };

export function Choice<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  busy = false,
  className = '',
  testId,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<ChoiceOption<T>>;
  size?: 'md' | 'sm';
  /** Something is working: every value waits (disabled) until it is done. */
  busy?: boolean;
  /** Layout only. */
  className?: string;
  testId?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}) {
  const baseId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const pickedIndex = options.findIndex(option => option.value === value);
  // One Tab stop: the picked option, or the first one when nothing is picked.
  const stopIndex = pickedIndex >= 0 ? pickedIndex : 0;

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      data-testid={testId}
      data-size={size}
      className={`ui-pick ${className}`.trim()}
    >
      {options.map((option, index) => {
        const picked = index === pickedIndex;
        const inert = isInert(option.disabledReason);
        const reasonId = `${baseId}-reason-${index}`;
        const item = (
          <button
            key={option.value}
            ref={node => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={picked}
            aria-label={option.ariaLabel}
            title={option.title}
            disabled={busy}
            aria-disabled={inert || undefined}
            aria-describedby={describedBy(inert && reasonId)}
            tabIndex={index === stopIndex ? 0 : -1}
            data-testid={option.testId}
            data-active={picked ? 'true' : 'false'}
            data-clickable="choice"
            className="ui-pick-item ui-clickable ui-focus ui-hit"
            onClick={event => {
              if (swallowInertClick(event, inert)) return;
              if (!picked) onChange(option.value);
            }}
            onKeyDown={event => {
              const next = nextTabIndex(ARROWS[event.key] ?? event.key, index, options.length);
              if (next === null) return;
              event.preventDefault();
              refs.current[next]?.focus();
              const target = options[next];
              if (target && !isInert(target.disabledReason) && target.value !== value) {
                onChange(target.value);
              }
            }}
          >
            {option.label}
          </button>
        );
        return inert ? (
          <ReasonTip key={option.value} id={reasonId} reason={option.disabledReason as string}>
            {item}
          </ReasonTip>
        ) : (
          item
        );
      })}
    </div>
  );
}
