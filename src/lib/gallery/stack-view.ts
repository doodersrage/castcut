/**
 * The Gallery's stacks view choice (Gallery item 4): stacked, or flat (every file shown on its
 * own, as before stacks). A view preference of this browser and device only, kept in
 * localStorage under its own key — not synced, not in a saved view. A missing or unreadable value
 * reads as stacked.
 *
 * Also carries what the shown Gallery's stacks hide now, for the toggle's caption.
 */

export type GalleryStacksMode = 'stacked' | 'flat';

export const GALLERY_STACKS_KEY = 'gallery-stacks-v1';

export function normalizeGalleryStacksMode(value: unknown): GalleryStacksMode {
  return value === 'flat' ? 'flat' : 'stacked';
}

/** What the desk Gallery's stacks hold now (set by the panel, read by its toggle). */
export type GalleryStacksSummary = {
  /** Stacking applies here (the view, filters and page allow it). */
  active: boolean;
  hidden: number;
  stacks: number;
  /** The Shots would not read: takes stack by version only. */
  shotsUnreadable: boolean;
};

const EMPTY_SUMMARY: GalleryStacksSummary = {
  active: false,
  hidden: 0,
  stacks: 0,
  shotsUnreadable: false,
};

let mode: GalleryStacksMode | null = null;
let summary: GalleryStacksSummary = EMPTY_SUMMARY;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function loadGalleryStacksMode(): GalleryStacksMode {
  if (mode) return mode;
  if (typeof window === 'undefined') return 'stacked';
  try {
    mode = normalizeGalleryStacksMode(window.localStorage.getItem(GALLERY_STACKS_KEY));
  } catch {
    mode = 'stacked';
  }
  return mode;
}

export function saveGalleryStacksMode(next: GalleryStacksMode): void {
  mode = normalizeGalleryStacksMode(next);
  try {
    window.localStorage.setItem(GALLERY_STACKS_KEY, mode);
  } catch {
    // Private mode / storage full: the choice holds for this visit.
  }
  emit();
}

export function subscribeGalleryStacks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getGalleryStacksModeServer(): GalleryStacksMode {
  return 'stacked';
}

export function getGalleryStacksSummary(): GalleryStacksSummary {
  return summary;
}

export function getGalleryStacksSummaryServer(): GalleryStacksSummary {
  return EMPTY_SUMMARY;
}

export function setGalleryStacksSummary(next: GalleryStacksSummary): void {
  if (
    next.active === summary.active &&
    next.hidden === summary.hidden &&
    next.stacks === summary.stacks &&
    next.shotsUnreadable === summary.shotsUnreadable
  ) {
    return;
  }
  summary = next;
  emit();
}

/** Tests only: forget the cached choice. */
export function resetGalleryStacksModeCache(): void {
  mode = null;
  summary = EMPTY_SUMMARY;
}
