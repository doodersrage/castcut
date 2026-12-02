'use client';

import { useCallback } from 'react';
import type { useCutPreview } from '@/hooks/useCutPreview';
import { cutClipPoint, cutShotRange, cutSplitPoint, cutStepKey } from '@/lib/film/cut-transport';

type CutPreview = ReturnType<typeof useCutPreview>;

/**
 * The Cut room's transport: the shot under the playhead, its loop range, where in its clip the
 * playhead is (S split, I / O trim, F freeze), and picking a shot or stepping to the one
 * before / after (cut-transport.ts).
 */
export function useCutTransport(preview: CutPreview) {
  const activeKey = preview.keyAt(preview.time);
  const loaded = preview.loaded;
  /** The shot under the playhead, as a loop range. */
  const shotRange = loaded && activeKey ? cutShotRange(loaded, activeKey) : null;
  // Split at the playhead: the clip under it, where in its file the playhead is.
  const splitAt = loaded && activeKey ? cutSplitPoint(loaded, activeKey, preview.time) : null;
  // Where the playhead is in the clip under it (for I / O: trim in / out there).
  const clipPoint = loaded && activeKey ? cutClipPoint(loaded, activeKey, preview.time) : null;
  const pick = useCallback(
    (key: string) => {
      preview.seekToKey(key);
      document
        .querySelector(`[data-testid="cut-shot-${CSS.escape(key)}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    [preview]
  );
  /** The shot before / after the one under the playhead (left-out shots skipped). */
  const step = useCallback(
    (delta: -1 | 1) => {
      const next = cutStepKey(preview.loaded?.keys ?? [], activeKey, delta);
      if (next) preview.seekToKey(next);
    },
    [activeKey, preview]
  );
  return {
    activeKey,
    shotRange,
    splitAt,
    clipPoint,
    activeIsClip: clipPoint !== null,
    pick,
    step,
  };
}

export type CutTransport = ReturnType<typeof useCutTransport>;
