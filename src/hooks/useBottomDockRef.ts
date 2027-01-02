'use client';

import { useCallback, useRef } from 'react';

/**
 * Fixed bottom bars (mobile Queue bar, shell tab navs, gallery review bar) report their live
 * height here, published as `--bottom-dock-height` on <html>. The app's own tabs ('app') sit at
 * bottom 0 and publish `--app-dock-height`; a page's bar sits on top of them, so the two add up (a
 * page's bar at bottom 0 covered the tabs, or hid under them). The system tray floats just above it: a fixed 5.5rem lift covered the
 * Queue button whenever a tool put extra controls in its bar.
 *
 * A bar hidden by a breakpoint (`md:hidden`) measures 0, so desktop falls back to the corner.
 */
export const BOTTOM_DOCK_HEIGHT_VAR = '--bottom-dock-height';

/** The app's own tabs alone: where a page's fixed bar starts. */
export const APP_DOCK_HEIGHT_VAR = '--app-dock-height';

type BarKind = 'app' | 'page';
const heights = new Map<Element, { kind: BarKind; height: number }>();

function tallest(kind: BarKind): number {
  return Math.max(0, ...[...heights.values()].map(bar => (bar.kind === kind ? bar.height : 0)));
}

function publish(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const { style } = document.documentElement;
  const app = Math.round(tallest('app'));
  style.setProperty(APP_DOCK_HEIGHT_VAR, `${app}px`);
  style.setProperty(BOTTOM_DOCK_HEIGHT_VAR, `${app + Math.round(tallest('page'))}px`);
}

function measure(element: Element, kind: BarKind): void {
  heights.set(element, { kind, height: element.getBoundingClientRect().height });
  publish();
}

/**
 * Callback ref for a fixed bottom bar: 'app' for the app's own tabs (`fixed bottom-0`), else a
 * page's bar (`fixed bottom-[var(--app-dock-height,0px)]`).
 */
export function useBottomDockRef<T extends HTMLElement>(
  kind: BarKind = 'page'
): (element: T | null) => void {
  const observed = useRef<{ element: T; observer: ResizeObserver | null } | null>(null);

  return useCallback(
    (element: T | null) => {
      const previous = observed.current;
      if (previous) {
        previous.observer?.disconnect();
        heights.delete(previous.element);
        observed.current = null;
        publish();
      }
      if (!element) {
        return;
      }
      const observer =
        typeof ResizeObserver === 'undefined'
          ? null
          : new ResizeObserver(() => measure(element, kind));
      observer?.observe(element);
      observed.current = { element, observer };
      measure(element, kind);
    },
    [kind]
  );
}
