'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  galleryUsageIndex,
  type GalleryMatchableEntry,
  type GalleryUse,
} from '@/lib/gallery/usage';
import {
  getGalleryUsageState,
  refreshGalleryUsage,
  subscribeGalleryUsage,
  type GalleryUsageState,
} from '@/lib/gallery/usage-client';

const IDLE: GalleryUsageState = { status: 'idle' };

/** The last answer to "where are files used" (Gallery item 3); asks once when `active`. */
export function useGalleryUsageState(active: boolean): GalleryUsageState {
  const state = useSyncExternalStore(subscribeGalleryUsage, getGalleryUsageState, () => IDLE);
  useEffect(() => {
    if (active && state.status === 'idle') void refreshGalleryUsage();
  }, [active, state.status]);
  return state;
}

/** Each entry's uses (only entries used somewhere), or null until an answer is in. */
export function useGalleryUsageIndex(
  entries: readonly GalleryMatchableEntry[],
  state: GalleryUsageState
): Map<string, GalleryUse[]> | null {
  return useMemo(
    () => (state.status === 'ready' ? galleryUsageIndex(entries, state.records) : null),
    [entries, state]
  );
}
