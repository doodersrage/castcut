'use client';

import { useEffect, type RefObject } from 'react';

/** Where the stage's picture starts on the page (px from the document's top), on the stage. */
export const STORY_STAGE_TOP_VAR = '--story-stage-top';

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
    const measure = () => {
      frame = 0;
      const top = node.getBoundingClientRect().top + window.scrollY;
      node.style.setProperty(STORY_STAGE_TOP_VAR, `${Math.max(0, Math.round(top))}px`);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    // Content above the stage grows or shrinks the page: re-measure then (the picture's own
    // size doesn't move its top, so this settles).
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resize?.observe(document.body);
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resize?.disconnect();
      window.removeEventListener('resize', schedule);
      node.style.removeProperty(STORY_STAGE_TOP_VAR);
    };
  }, [ref, active]);
}
