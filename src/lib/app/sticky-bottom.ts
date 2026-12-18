/**
 * The bars a page keeps at the bottom of the screen (`data-sticky-bottom`: Short's board bar,
 * Shot's action bar, Outfit's try panel, Story's composer) and the room they take, measured.
 *
 * - `height`: the tallest such bar on the page. Keyboard focus and scrollIntoView stop this far
 *   above the bottom (globals.css `scroll-padding-bottom`); a fixed 7rem guess let a taller bar
 *   cover the focused control.
 * - `pinned`: how much of the screen above the bottom dock a bar takes right now, while it is
 *   pinned there (0 once its section has scrolled past and it sits in the page). Notices float
 *   this much higher, so they never sit on a bar's buttons.
 */
export type StickyBottomBar = {
  top: number;
  bottom: number;
  height: number;
  /** Its position is sticky or fixed (a breakpoint can make it an ordinary block). */
  pinnable: boolean;
};

export type StickyBottomSpace = { height: number; pinned: number };

/** How close to its pinned place a bar must sit to count as pinned there (px). */
const PINNED_SLACK = 16;

export function stickyBottomSpace(
  bars: readonly StickyBottomBar[],
  viewportHeight: number,
  dockHeight: number
): StickyBottomSpace {
  let height = 0;
  let pinned = 0;
  const floor = viewportHeight - Math.max(0, dockHeight);
  for (const bar of bars) {
    if (!(bar.height > 0) || !bar.pinnable) continue;
    height = Math.max(height, bar.height);
    // Pinned: its bottom sits at the dock (less its own small gap), not higher up the page.
    if (bar.bottom >= floor - PINNED_SLACK && bar.top < floor) {
      pinned = Math.max(pinned, floor - bar.top);
    }
  }
  return { height: Math.round(height), pinned: Math.round(Math.max(0, pinned)) };
}
