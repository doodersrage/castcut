'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Line 9 (docs/ui-clickables.md): the reason an inert control can't apply right now, shown on
 * hover, on keyboard focus and on tap. Not used directly: every look component wraps itself in
 * it when given `disabledReason`, and points `aria-describedby` at `id`, so a screen reader reads
 * the reason with the label.
 *
 * Hover and focus open it from CSS (`.ui-reason:hover`, `:focus-within`). A tap (touch or pen)
 * toggles it; a tap anywhere else, or Escape, closes it.
 */
export function ReasonTip({
  id,
  reason,
  className = '',
  children,
}: {
  id: string;
  reason: string;
  /** Layout classes of the control it wraps (margin, width, flex). */
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape') setOpen(false);
        return;
      }
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', close, true);
    };
  }, [open]);

  return (
    <span
      ref={wrapRef}
      className={`ui-reason ${className}`.trim()}
      data-open={open ? 'true' : undefined}
      onPointerUp={event => {
        if (event.pointerType === 'mouse') return;
        setOpen(value => !value);
      }}
    >
      {children}
      <span id={id} role="tooltip" className="ui-reason-tip" data-testid="reason-tip">
        {reason}
      </span>
    </span>
  );
}
