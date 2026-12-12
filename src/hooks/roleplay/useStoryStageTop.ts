'use client';

import { useEffect, type RefObject } from 'react';

/** Where the stage's picture starts on the page (px from the document's top), on the stage. */
export const STORY_STAGE_TOP_VAR = '--story-stage-top';
/**
 * The pinned panel's height with Story options closed. The picture is sized from this, not
 * from the panel's current height (--sticky-bottom-height): opening the options must not
 * shrink the picture (they pass over it, as the panel does when scrolled).
 */
export const STORY_PANEL_REST_VAR = '--story-panel-rest';

/**
 * The panel's height while Story options is closed, or null while it's open (then the last
 * closed height is kept). Measured, not computed from the open region: opening it can rewrap
 * the panel's rows, so subtracting the region's height drifts by a few pixels.
 */
function panelRestHeight(panel: HTMLElement): number | null {
  if (panel.querySelector('[data-testid="story-options"]')) return null;
  return Math.round(panel.getBoundingClientRect().height);
}

/**
 * Desk Story's newest picture fits whole between where it starts and the pinned "What happens
 * next?" panel, as the page opens (owner's UI brief, 2026-12-11). The frame's width is capped
 * from this (RoleplayStoryBeatCard). Measured, not guessed: what sits above the stage (a notice,
 * the first-cut card, Retry flagged) changes it. Set on `ref`'s element, read by its children.
 */
export function useStoryStageTop(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return;
    let frame = 0;
    let watchedPanel: HTMLElement | null = null;
    const measure = () => {
      frame = 0;
      const top = node.getBoundingClientRect().top + window.scrollY;
      node.style.setProperty(STORY_STAGE_TOP_VAR, `${Math.max(0, Math.round(top))}px`);
      const panel = document.querySelector<HTMLElement>('[data-testid="story-beat-picker"]');
      const pinned =
        panel &&
        (getComputedStyle(panel).position === 'sticky' ||
          getComputedStyle(panel).position === 'fixed');
      if (panel && pinned) {
        if (panel !== watchedPanel) {
          if (watchedPanel) resize?.unobserve(watchedPanel);
          resize?.observe(panel);
          watchedPanel = panel;
        }
        const rest = panelRestHeight(panel);
        if (rest !== null) node.style.setProperty(STORY_PANEL_REST_VAR, `${rest}px`);
        else if (!node.style.getPropertyValue(STORY_PANEL_REST_VAR)) {
          // Opened before any closed measurement (the ending opens it by itself): fall back to
          // the current height less the region, once.
          const region = panel.querySelector<HTMLElement>('[data-testid="story-options"]');
          const height = panel.getBoundingClientRect().height - (region?.offsetHeight ?? 0);
          node.style.setProperty(STORY_PANEL_REST_VAR, `${Math.max(0, Math.round(height))}px`);
        }
      } else {
        node.style.removeProperty(STORY_PANEL_REST_VAR);
      }
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    // Content above the stage grows or shrinks the page: re-measure then (the picture's own
    // size doesn't move its top, so this settles).
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(document.body);
    // The body keeps its size when a notice above the stage goes away (it has a min height), so
    // watch the page's content too, all but the measure's own writes on the stage.
    const mutation =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(records => {
            if (records.some(record => record.target !== node)) schedule();
          });
    mutation?.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    window.addEventListener('resize', schedule);
    // The page slides in (.page-enter) and notices fold away with transitions: a measure taken
    // mid-way is off by the slide, and nothing else fires when it ends.
    document.addEventListener('animationend', schedule, true);
    document.addEventListener('transitionend', schedule, true);
    measure();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation?.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('animationend', schedule, true);
      document.removeEventListener('transitionend', schedule, true);
      node.style.removeProperty(STORY_STAGE_TOP_VAR);
      node.style.removeProperty(STORY_PANEL_REST_VAR);
    };
  }, [ref, active]);
}
