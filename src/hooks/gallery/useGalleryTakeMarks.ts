'use client';

import { useSyncExternalStore } from 'react';
import { SETTINGS_CACHE_UPDATED_EVENT } from '@/lib/settings/cache';
import {
  GALLERY_TAKE_MARKS_UNREADABLE,
  galleryTakeMarksOf,
  readGalleryTakeMarks,
  type GalleryTakeMarks,
} from '@/lib/gallery/take-marks';
import { pushAppToast } from '@/lib/app/toast';

/**
 * Every film take's marks (stars, Kept, Rejected, note) as the Gallery shows them (Gallery item 5,
 * PR 1 remainder), read again whenever the settings change (a Shot saved here, in another tab, or
 * pulled from the server). One read for all cards; each card looks its entry up.
 */
let cached: ReadonlyMap<string, GalleryTakeMarks> | null = null;
let stale = true;
let unreadableSaid = false;
const EMPTY: ReadonlyMap<string, GalleryTakeMarks> = new Map();

const listeners = new Set<() => void>();
let watching = false;

/** One window listener for the page's life: marks go stale on any settings change. */
function watch(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  const changed = () => {
    stale = true;
    for (const listener of listeners) listener();
  };
  window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, changed);
  window.addEventListener('storage', changed);
}

function subscribe(onChange: () => void): () => void {
  watch();
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The marks, or null while the Shots would not read (said once, as a notice). */
function snapshot(): ReadonlyMap<string, GalleryTakeMarks> | null {
  if (stale) {
    cached = readGalleryTakeMarks();
    stale = false;
    if (cached === null && !unreadableSaid) {
      unreadableSaid = true;
      queueMicrotask(() =>
        pushAppToast({ text: GALLERY_TAKE_MARKS_UNREADABLE, tone: 'warning', ttlMs: 0 })
      );
    }
    if (cached !== null) unreadableSaid = false;
  }
  return cached;
}

/** Read the marks again on the next render (after a change this page made). */
export function refreshGalleryTakeMarks(): void {
  stale = true;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SETTINGS_CACHE_UPDATED_EVENT));
}

/** Every take's marks; null while the Shots would not read. */
export function useGalleryTakeMarksMap(): ReadonlyMap<string, GalleryTakeMarks> | null {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}

/** The marks of the take `entry` is, or undefined when it is no take. */
export function useGalleryTakeMarks(entry: {
  id: string;
  promptId?: string | null;
}): GalleryTakeMarks | undefined {
  return galleryTakeMarksOf(entry, useGalleryTakeMarksMap());
}
