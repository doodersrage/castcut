// Literal class names (Tailwind only ships classes it can see in the source).
const PHONE_COLS: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
  7: 'grid-cols-7',
  8: 'grid-cols-8',
};
const WIDE_COLS: Record<number, string> = {
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
  5: 'sm:grid-cols-5',
  6: 'sm:grid-cols-6',
  7: 'sm:grid-cols-7',
};

/**
 * One column per tab shown at each width. Below 640 px the dock holds the phone tabs (Film,
 * Short, Shot, Cut, Gallery) and More; from sm up it holds the film's steps (Film, Short, Outfit,
 * Story, Script, Shot, Cut) and More is hidden (it is in the header) — counting a hidden tab
 * there left an empty column and the tabs off center.
 */
export function dockGridColsClass(phoneCount: number, wideCount: number, hasMore: boolean): string {
  const clamp = (count: number, max: number) => Math.min(max, Math.max(2, count));
  // A tab added in film-dock-tabs.ts needs a class here, or it wraps.
  const phone = clamp(phoneCount + (hasMore ? 1 : 0), 8);
  const wide = clamp(wideCount, 7);
  return `${PHONE_COLS[phone]} ${WIDE_COLS[wide]}`;
}
