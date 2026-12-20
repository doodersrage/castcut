'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { SETTINGS_CACHE_UPDATED_EVENT } from '@/lib/settings/cache';
import { readGalleryTakeShots, type GalleryTakeShot } from '@/lib/gallery/stacks';
import {
  getGalleryStacksModeServer,
  loadGalleryStacksMode,
  subscribeGalleryStacks,
  type GalleryStacksMode,
} from '@/lib/gallery/stack-view';

/** The stacks view choice (stacked / flat), shared by every Gallery on the page. */
export function useGalleryStacksMode(): GalleryStacksMode {
  return useSyncExternalStore(
    subscribeGalleryStacks,
    loadGalleryStacksMode,
    getGalleryStacksModeServer
  );
}

/**
 * Every take's Shot now, read again whenever the settings cache changes (a take kept on the Shot
 * page, a Shot synced from another device). Null: the Shots would not read.
 */
export function useGalleryTakeShots(enabled: boolean): ReadonlyMap<string, GalleryTakeShot> | null {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const bump = () => setRevision(value => value + 1);
    window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, bump);
    return () => window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, bump);
  }, [enabled]);
  return useMemo(
    () => (enabled ? readGalleryTakeShots() : new Map<string, GalleryTakeShot>()),
    // `revision` re-reads the Shots after a settings change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, revision]
  );
}
