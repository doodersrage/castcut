'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  CUT_MONITOR_HEIGHT_MAX,
  CUT_MONITOR_HEIGHT_MIN,
  CUT_MONITOR_HEIGHT_STEP,
  clampCutMonitorHeight,
} from '@/lib/film/cut-layout-prefs';

/** The monitor picture's height as drawn now (px), whether set here or the page's default. */
function pictureHeightNow(): number {
  const canvas = document.querySelector<HTMLElement>('[data-testid="cut-preview-canvas"]');
  return Math.round(canvas?.getBoundingClientRect().height ?? 300);
}

/**
 * The divider between Cut's monitor and its timeline (owner 2026-12-11): drag it, or focus it and
 * use ↑/↓ (Shift: four steps, Home/End: the limits), to make the monitor taller or shorter;
 * double-click or Enter puts it back to the page's default. The height is kept on this device.
 * ↑/↓ are not Cut's shortcuts (←/→ are), and the keys stop here while it has focus.
 */
export default function CutMonitorDivider({
  height,
  onChange,
  onReset,
}: {
  /** The height set with the divider; null while the page's default is used. */
  height: number | null;
  onChange: (height: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
  const clamp = (value: number) => clampCutMonitorHeight(value, window.innerHeight);
  const current = height ?? null;
  // The picture's height as drawn (the default's too), for the separator's value.
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="cut-preview-canvas"]');
    if (!canvas) return;
    const read = () => setShown(Math.round(canvas.getBoundingClientRect().height));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = CUT_MONITOR_HEIGHT_STEP * (event.shiftKey ? 4 : 1);
    const base = current ?? pictureHeightNow();
    let next: number | null = null;
    if (event.key === 'ArrowUp') next = base - step;
    else if (event.key === 'ArrowDown') next = base + step;
    else if (event.key === 'Home') next = CUT_MONITOR_HEIGHT_MIN;
    else if (event.key === 'End') next = Number.MAX_SAFE_INTEGER;
    else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      onReset();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    onChange(clamp(next));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startY: event.clientY, startHeight: current ?? pictureHeightNow() };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onChange(clamp(drag.current.startHeight + event.clientY - drag.current.startY));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Monitor height: drag, or ↑ and ↓; Enter puts it back"
      aria-valuemin={CUT_MONITOR_HEIGHT_MIN}
      aria-valuemax={CUT_MONITOR_HEIGHT_MAX}
      aria-valuenow={current ?? shown ?? CUT_MONITOR_HEIGHT_MIN}
      aria-valuetext={`${current ?? shown ?? ''} pixels${current ? '' : ' (the default)'}`}
      tabIndex={0}
      title="Drag to make the monitor taller or shorter · double-click: back to the default"
      className="group relative z-[1] hidden h-3 cursor-row-resize touch-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] xl:-my-[calc(var(--section-gap,1.5rem)-0.25rem)] xl:flex"
      data-testid="cut-monitor-divider"
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onReset}
    >
      <span className="h-1 w-16 rounded-full bg-[var(--border-strong,var(--border-subtle))] transition group-hover:bg-[var(--accent)] group-focus-visible:bg-[var(--accent)]" />
    </div>
  );
}
