'use client';

import { useEffect } from 'react';
import { stickyBottomSpace } from '@/lib/app/sticky-bottom';

/** The tallest bar kept at the bottom (`data-sticky-bottom`), for scroll-padding-bottom. */
export const STICKY_BOTTOM_HEIGHT_VAR = '--sticky-bottom-height';
/** The room a bar pinned at the bottom takes right now (0 when none is), for notices. */
export const STICKY_BOTTOM_PINNED_VAR = '--sticky-bottom-pinned';

/**
 * Measures the page's bottom bars (lib/app/sticky-bottom.ts) and publishes their room on <html>:
 * bars come and go with the page, change height with their contents, and pin or unpin as their
 * section scrolls, so all three are watched. One instance, in the app shell.
 */
export function useStickyBottomBars(): void {
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    const resize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule());
    let watched: Element[] = [];

    const measure = () => {
      frame = 0;
      const bars = [...document.querySelectorAll('[data-sticky-bottom]')];
      if (resize && (bars.length !== watched.length || bars.some((bar, i) => bar !== watched[i]))) {
        resize.disconnect();
        for (const bar of bars) resize.observe(bar);
        watched = bars;
      }
      const dock = parseFloat(getComputedStyle(root).getPropertyValue('--bottom-dock-height')) || 0;
      const space = stickyBottomSpace(
        bars.map(bar => {
          const rect = bar.getBoundingClientRect();
          const position = getComputedStyle(bar).position;
          return {
            top: rect.top,
            bottom: rect.bottom,
            height: rect.height,
            pinnable: position === 'sticky' || position === 'fixed',
          };
        }),
        window.innerHeight,
        dock
      );
      root.style.setProperty(STICKY_BOTTOM_HEIGHT_VAR, `${space.height}px`);
      root.style.setProperty(STICKY_BOTTOM_PINNED_VAR, `${space.pinned}px`);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };

    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-sticky-bottom', 'class', 'open'],
    });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      mutations.disconnect();
      resize?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      root.style.removeProperty(STICKY_BOTTOM_HEIGHT_VAR);
      root.style.removeProperty(STICKY_BOTTOM_PINNED_VAR);
    };
  }, []);
}

/** Mount once: measures the bottom bars (see useStickyBottomBars). */
export function StickyBottomBars(): null {
  useStickyBottomBars();
  return null;
}
