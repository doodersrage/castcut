/**
 * How far the checks on imported pictures have got (2026-12-07, the user): a large import (a
 * ComfyUI history import, uploads, a Gallery import, a Cast transfer) is checked in the
 * background — "Checking 120 imported pictures — 40 done". The count still to check is read off
 * the Gallery (imports still pending); the total is kept for the tab (sessionStorage) so a later
 * look still knows how many there were, and grows when more arrive mid-way.
 */

import { isGalleryEntryPendingImport } from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

export type ImportCheckProgress = { total: number; remaining: number };

/** Imports still held for their checks. */
export function pendingImportCount(
  entries: readonly Pick<ComfyGalleryEntry, 'adultCheck'>[]
): number {
  let count = 0;
  for (const entry of entries) if (isGalleryEntryPendingImport(entry)) count += 1;
  return count;
}

/**
 * The progress after a look that found `remaining` imports still held: null when none are (the
 * line goes). More than last time: that many more were brought in, added to the total.
 */
export function nextImportCheckProgress(
  previous: ImportCheckProgress | null,
  remaining: number
): ImportCheckProgress | null {
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  if (!previous || previous.remaining <= 0) return { total: remaining, remaining };
  const total =
    remaining > previous.remaining
      ? previous.total + (remaining - previous.remaining)
      : previous.total;
  return { total: Math.max(total, remaining), remaining };
}

/** "Checking 120 imported pictures — 40 done" (one: "Checking 1 imported picture"). */
export function importCheckProgressLine(
  progress: ImportCheckProgress | null,
  options: { waitingForRun?: boolean } = {}
): string | null {
  if (!progress || progress.remaining <= 0) return null;
  const noun = progress.total === 1 ? 'picture' : 'pictures';
  const done = progress.total - progress.remaining;
  const line = `Checking ${progress.total} imported ${noun} — ${done} done`;
  return options.waitingForRun ? `${line} (waiting for the run to finish)` : line;
}

const PROGRESS_KEY = 'castcut-import-check-progress-v1';

function readStored(): ImportCheckProgress | null {
  try {
    const raw = JSON.parse(window.sessionStorage.getItem(PROGRESS_KEY) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const { total, remaining } = raw as Record<string, unknown>;
    if (typeof total !== 'number' || typeof remaining !== 'number') return null;
    if (!(total >= remaining && remaining >= 0)) return null;
    return { total, remaining };
  } catch {
    return null;
  }
}

/** The progress for the Gallery as it is now, kept for the tab. Browser only. */
export function trackImportCheckProgress(
  entries: readonly Pick<ComfyGalleryEntry, 'adultCheck'>[]
): ImportCheckProgress | null {
  const next = nextImportCheckProgress(readStored(), pendingImportCount(entries));
  try {
    if (next) window.sessionStorage.setItem(PROGRESS_KEY, JSON.stringify(next));
    else window.sessionStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Storage off: counted from this look only.
  }
  return next;
}
