'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import type { SceneToolCache } from '@/lib/play/settings';
import { upsertScene, type SavedScene } from '@/lib/day/scenes';
import {
  STORY_STILL_KEEP_QUESTION,
  withStoryStillChecking,
  type StoryStill,
  type StoryStillStatus,
} from '@/lib/day/story-stills';
import {
  fetchStoryStillStatuses,
  keepStoryStill,
  type StoryStillLookup,
} from '@/lib/day/story-still-keep';

export type StoryStillsView = {
  /** What the server knows of a still's picture (undefined: not looked up yet). */
  statusOf: (url: string) => StoryStillStatus | undefined;
  /** Check and keep: asks first, then makes the new entry held for the check. */
  keep: (sceneId: string, still: StoryStill) => Promise<void>;
  /** The still being kept now, by address. */
  busyUrl: string | null;
  /** A keep that failed, by address: said under that still. */
  errorOf: (url: string) => string | undefined;
};

/**
 * Story stills beside their shots (story-stills.ts), for the Shot page and its Script section:
 * what the server knows of each picture, and Check and keep through the page's own Scene writes.
 * Settling a pass is the page's check pass (useScenePage settleChecks).
 */
export function useStoryStills(input: {
  mounted: boolean;
  castId: string;
  castScenes: readonly SavedScene[];
  scenes: readonly SavedScene[];
  write: (patch: Partial<SceneToolCache>) => void;
}): StoryStillsView {
  const { mounted, castId, castScenes, scenes, write } = input;
  const [statuses, setStatuses] = useState<Record<string, StoryStillLookup>>({});
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const scenesRef = useRef(scenes);
  useEffect(() => {
    scenesRef.current = scenes;
  }, [scenes]);

  const open = useMemo(
    () =>
      castScenes.flatMap(scene =>
        (scene.storyStills ?? []).filter(still => !still.outcome && !still.checkingId)
      ),
    [castScenes]
  );
  const key = useMemo(
    () =>
      open
        .map(still => still.url)
        .sort()
        .join('\n'),
    [open]
  );
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    if (!mounted || !key) return;
    let live = true;
    void fetchStoryStillStatuses(openRef.current).then(found => {
      if (live) setStatuses(previous => ({ ...previous, ...found }));
    });
    return () => {
      live = false;
    };
  }, [mounted, key]);

  const statusOf = useCallback((url: string) => statuses[url]?.status, [statuses]);
  const errorOf = useCallback((url: string) => errors[url], [errors]);

  const keep = useCallback(
    async (sceneId: string, still: StoryStill) => {
      if (busyUrl) return;
      const status = statuses[still.url]?.status;
      const confirmed = await confirmAction({
        title: 'Check and keep this Story still?',
        body: STORY_STILL_KEEP_QUESTION[status === 'not-in-gallery' ? 'not-in-gallery' : 'removed'],
        confirmLabel: 'Check and keep',
        testId: 'story-still-keep-confirm',
      });
      if (!confirmed) return;
      setBusyUrl(still.url);
      setErrors(({ [still.url]: _gone, ...rest }) => rest);
      try {
        const result = await keepStoryStill({ still, castId });
        if ('error' in result) {
          setErrors(previous => ({ ...previous, [still.url]: result.error }));
          return;
        }
        // The latest list: the page may have moved on while the server answered.
        const current = scenesRef.current.find(scene => scene.id === sceneId);
        if (!current) return;
        const storyStills =
          'checkingId' in result
            ? withStoryStillChecking(current.storyStills, still.url, result.checkingId)
            : current.storyStills?.map(entry =>
                entry.url === still.url ? { ...entry, outcome: 'missing' as const } : entry
              );
        // A save of the shot like any other (its revision rises — Scene revision design).
        write({
          scenes: upsertScene(scenesRef.current, {
            ...current,
            ...(storyStills?.length ? { storyStills } : {}),
            updatedAt: Date.now(),
          }),
        });
      } finally {
        setBusyUrl(null);
      }
    },
    [busyUrl, castId, statuses, write]
  );

  return { statusOf, keep, busyUrl, errorOf };
}
