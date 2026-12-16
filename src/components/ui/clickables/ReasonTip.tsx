'use client';

import { useCallback, useEffect, useRef, type ReactNode } from 'react';

/** Gap between the control and its tip, and the least room kept at the viewport's edges (px). */
const GAP = 6;
const EDGE = 8;

/**
 * Where the tip goes: above the control, left edges lined up, kept inside the viewport (below the
 * control when there is no room above). Pure, for tests.
 */
export function placeReasonTip(
  control: { left: number; top: number; bottom: number },
  tip: { width: number; height: number },
  viewport: { width: number; height: number }
): { left: number; top: number } {
  const maxLeft = Math.max(EDGE, viewport.width - tip.width - EDGE);
  const left = Math.min(Math.max(control.left, EDGE), maxLeft);
  let top = control.top - tip.height - GAP;
  if (top < EDGE) top = control.bottom + GAP;
  const maxTop = Math.max(EDGE, viewport.height - tip.height - EDGE);
  return { left, top: Math.min(Math.max(top, EDGE), maxTop) };
}

/**
 * Line 9 (docs/ui-clickables.md): the reason an inert control can't apply right now, shown on
 * hover, on keyboard focus and on tap. Not used directly: every look component wraps itself in
 * it when given `disabledReason`, and points `aria-describedby` at `id`, so a screen reader reads
 * the reason with the label.
 *
 * The tip is a manual popover in the top layer, placed from the control's box and kept inside the
 * viewport, so a scrolling row, an overflow-hidden card or a screen edge can't clip it. Hover and
 * keyboard focus show it; a tap (touch or pen) toggles it; a tap anywhere else closes it, and
 * Escape closes it however it was opened.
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
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const why = useRef({ hover: false, focus: false, tap: false });

  const place = useCallback(() => {
    const wrap = wrapRef.current;
    const tip = tipRef.current;
    if (!wrap || !tip) return;
    const box = wrap.getBoundingClientRect();
    const at = placeReasonTip(
      box,
      { width: tip.offsetWidth, height: tip.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight }
    );
    tip.style.left = `${at.left}px`;
    tip.style.top = `${at.top}px`;
  }, []);

  const update = useCallback(() => {
    const wrap = wrapRef.current;
    const tip = tipRef.current;
    if (!wrap || !tip || typeof tip.showPopover !== 'function') return;
    const show = why.current.hover || why.current.focus || why.current.tap;
    const shown = tip.matches(':popover-open');
    if (why.current.tap) wrap.dataset.open = 'true';
    else delete wrap.dataset.open;
    if (show && !shown) tip.showPopover();
    if (!show && shown) tip.hidePopover();
    if (show) place();
  }, [place]);

  useEffect(() => {
    const onMove = () => {
      if (tipRef.current?.matches(':popover-open')) place();
    };
    const onOutside = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        // Escape closes it however it was opened, until the next pointer enter or focus.
        if (event.key !== 'Escape' || !tipRef.current?.matches(':popover-open')) return;
        why.current = { hover: false, focus: false, tap: false };
        update();
        return;
      }
      if (!why.current.tap || wrapRef.current?.contains(event.target as Node)) return;
      why.current.tap = false;
      update();
    };
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onOutside, true);
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onOutside, true);
    };
  }, [place, update]);

  return (
    <span
      ref={wrapRef}
      className={`ui-reason ${className}`.trim()}
      onPointerEnter={event => {
        if (event.pointerType !== 'mouse') return;
        why.current.hover = true;
        update();
      }}
      onPointerLeave={event => {
        if (event.pointerType !== 'mouse') return;
        why.current.hover = false;
        update();
      }}
      onFocus={() => {
        why.current.focus = true;
        update();
      }}
      onBlur={() => {
        why.current.focus = false;
        update();
      }}
      onPointerUp={event => {
        if (event.pointerType === 'mouse') return;
        why.current.tap = !why.current.tap;
        update();
      }}
    >
      {children}
      <span
        ref={tipRef}
        id={id}
        role="tooltip"
        popover="manual"
        className="ui-reason-tip"
        data-testid="reason-tip"
      >
        {reason}
      </span>
    </span>
  );
}
