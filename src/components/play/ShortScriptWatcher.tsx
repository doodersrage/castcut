'use client';

import { useEffect } from 'react';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '@/lib/day/scene-script-store';
import { SETTINGS_CACHE_UPDATED_EVENT } from '@/lib/settings/cache';

/** How long settings are left alone before a board ahead of its short is written into it. */
const AFTER_MS = 1500;

/**
 * A short's board edits made away from Short — Send to Short slot, a pose from Pose, an outfit
 * from Fitting — go into its script a moment later, wherever you are (short-write-through.ts).
 * Short does it itself while open.
 */
export default function ShortScriptWatcher() {
  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void import('@/lib/day/short-write-through')
          .then(({ writeBoardIntoShort, writeParkedBoardsIntoShorts }) => {
            if (cancelled) return;
            try {
              writeBoardIntoShort();
              // Every Cast's parked Short too, so none waits for its board to be opened.
              writeParkedBoardsIntoShorts();
            } catch {
              /* the next change tries again; Short writes it when opened */
            }
          })
          .catch(() => {
            /* the next change tries again */
          });
      }, AFTER_MS);
    };
    window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, later);
    // The scripts land after the settings on a browser that never opened Castcut: a board
    // waiting for its short goes in then (short-write-through.ts shortIsHere).
    window.addEventListener(SCENE_SCRIPTS_CHANGED_EVENT, later);
    // Once as the app opens too: a short left behind its board by an earlier release (an edit
    // made away from Short, or a choice never made) is written in without waiting for an edit.
    later();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, later);
      window.removeEventListener(SCENE_SCRIPTS_CHANGED_EVENT, later);
    };
  }, []);
  return null;
}
