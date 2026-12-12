'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import type { SceneToolCache } from '@/lib/play/settings';
import { upsertScene, type SavedScene } from '@/lib/day/scenes';
import {
  STORY_STILL_KEEP_QUESTION,
  storyStillCheckState,
  withStoryStillChecking,
  type StoryStill,
  type StoryStillStatus,
} from '@/lib/day/story-stills';
import {
  fetchStoryStillStatuses,
  keepStoryStill,
  type StoryStillLookup,
} from '@/lib/day/story-still-keep';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';

export type StoryStillsView = {
  /** What the server knows of a still's picture (undefined: not looked up yet). */
  statusOf: (url: string) => StoryStillStatus | undefined;
  /** The lookup couldn't run: how many stills it couldn't say, and a way to look again. */
  lookupFailed: number;
  retryLookup: () => void;
  /** A waiting still's check couldn't run yet (it is tried again; never withheld for that). */
  couldntCheck: (checkingId: string) => boolean;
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
  const [lookupFailed, setLookupFailed] = useState(0);
  const [lookupTry, setLookupTry] = useState(0);
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [couldnt, setCouldnt] = useState<ReadonlySet<string>>(new Set());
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
    const asked = openRef.current;
    void fetchStoryStillStatuses(asked).then(found => {
      if (!live) return;
      if (!found) {
        setLookupFailed(asked.length);
        return;
      }
      setLookupFailed(0);
      setStatuses(previous => ({ ...previous, ...found }));
    });
    return () => {
      live = false;
    };
  }, [mounted, key, lookupTry]);
  const retryLookup = useCallback(() => setLookupTry(value => value + 1), []);

  // Which waiting stills' checks couldn't run yet, from the page's Gallery as it changes.
  const waitingIds = useMemo(
    () =>
      castScenes
        .flatMap(scene => scene.storyStills ?? [])
        .map(still => still.checkingId)
        .filter((id): id is string => Boolean(id))
        .sort()
        .join('\n'),
    [castScenes]
  );
  useEffect(() => {
    if (!mounted) return;
    const ids = waitingIds ? waitingIds.split('\n') : [];
    const read = () => {
      if (!ids.length) {
        setCouldnt(previous => (previous.size ? new Set() : previous));
        return;
      }
      const gallery = loadComfyGallery();
      const next = new Set(
        ids.filter(
          id =>
            storyStillCheckState(
              id,
              gallery.find(entry => entry.promptId?.trim() === id),
              gallery
            ) === 'couldnt-check'
        )
      );
      setCouldnt(next);
    };
    read();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, read);
    return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, read);
  }, [mounted, waitingIds]);

  const statusOf = useCallback((url: string) => statuses[url]?.status, [statuses]);
  const errorOf = useCallback((url: string) => errors[url], [errors]);
  const couldntCheck = useCallback((id: string) => couldnt.has(id), [couldnt]);

  const keep = useCallback(
    async (sceneId: string, still: StoryStill) => {
      if (busyUrl) return;
      const status = statuses[still.url]?.status;
      // Not offered before the lookup says what it is (StoryStillsFold): never guessed.
      if (!status || status === 'missing') return;
      const confirmed = await confirmAction({
        title: 'Check and keep this Story still?',
        body: STORY_STILL_KEEP_QUESTION[
          status === 'removed' || status === 'not-in-gallery' ? status : 'other'
        ],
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
        const now = Date.now();
        const storyStills =
          'checkingId' in result
            ? withStoryStillChecking(current.storyStills, still.url, result.checkingId, now)
            : current.storyStills?.map(entry =>
                entry.url === still.url ? { ...entry, outcome: 'missing' as const } : entry
              );
        // A save of the shot like any other (its revision rises — Scene revision design).
        write({
          scenes: upsertScene(scenesRef.current, {
            ...current,
            ...(storyStills?.length ? { storyStills } : {}),
            updatedAt: now,
          }),
        });
      } finally {
        setBusyUrl(null);
      }
    },
    [busyUrl, castId, statuses, write]
  );

  return {
    statusOf,
    lookupFailed,
    retryLookup,
    couldntCheck,
    keep,
    busyUrl,
    errorOf,
  };
}
