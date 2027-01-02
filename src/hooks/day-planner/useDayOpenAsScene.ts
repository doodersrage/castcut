'use client';

import { useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { CharacterRecord } from '@/lib/character/os';
import { DEFAULT_SCENE_TOOL_CACHE, type DayToolCache } from '@/lib/play/settings';
import type { DaySlot, DaySlotId, DaySlotStill } from '@/lib/day/planner';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { loadDayBoard } from '@/lib/day/day-board-client';
import { normalizeSavedScenes, SAVED_SHOTS_UNREADABLE } from '@/lib/day/scenes';
import {
  ensureLinkedShortScript,
  linkAfterAsking,
  openDaySlotAsScene,
  saveDayAsShort,
  scenePagePath,
  shortMomentSceneOf,
} from '@/lib/day/scene-links';

/**
 * Short's "Open as Scene" (Scene brief item 3, 2026-12-03): a moment of a short opens as its own
 * Scene — the one its short keeps for it, one set of takes and one kept take, an edit in either
 * place the same shot — after the board's latest edit goes into it (Short's sync would a moment
 * later). A board with no short still gets a copy, as before. Undefined without a Cast lead.
 */
export function useDayOpenAsScene(input: {
  character: CharacterRecord | null | undefined;
  toolSettings: DayToolCache;
  slots: DaySlot[];
  stills: DaySlotStill[];
  setError: (message: string | null) => void;
}): ((slotId: DaySlotId) => Promise<void>) | undefined {
  const router = useRouter();
  const { character, toolSettings, slots, stills, setError } = input;
  const castId = character?.id;
  const leadName = character?.name ?? '';
  const openingRef = useRef(false);
  const open = useCallback(
    async (slotId: DaySlotId) => {
      if (!castId || openingRef.current) return;
      let day: DayToolCache = { ...toolSettings, slots, stills };
      const link = day.shortLink?.castId === castId ? day.shortLink : undefined;
      if (link) {
        openingRef.current = true;
        let checked: Awaited<ReturnType<typeof ensureLinkedShortScript>>;
        try {
          checked = await ensureLinkedShortScript(link, castId);
        } finally {
          openingRef.current = false;
        }
        if (!checked.ok) {
          setError(checked.error);
          return;
        }
        const activeNow = loadSettingsCache().shared.activeCharacterId?.trim() ?? '';
        if (activeNow && activeNow !== castId) return;
        if (checked.asked) day = loadDayBoard();
        // The board's latest edit into its short first, so the Scene opens as the card reads now.
        // (A missing or unloaded script was already handled above, #962.)
        let saved: ReturnType<typeof saveDayAsShort>;
        try {
          saved = saveDayAsShort({
            day,
            castId,
            leadName,
            ...linkAfterAsking(link, checked, day.shortLink, castId),
          });
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : 'The saved Shots can’t be read, so nothing was saved over them.'
          );
          return;
        }
        // An empty board or a run in flight: the moment still opens. Any other error: its Shot would
        // open without the card's last words.
        if ('error' in saved && !/^(Nothing to make|A run is) /.test(saved.error)) {
          setError(saved.error);
          return;
        }
        // The link as the board went in just now, kept: still ahead of its script, the board was
        // written again a moment later, over what was set on the Shot since (#907).
        if (
          !('error' in saved) &&
          (saved.link.scriptId !== link.scriptId || saved.link.fingerprint !== link.fingerprint)
        ) {
          saveToolSettings('day', { shortLink: saved.link });
          day = { ...day, shortLink: saved.link };
        }
        if ('link' in saved && saved.stills) {
          saveToolSettings('day', saved.stills);
          day = { ...day, ...saved.stills };
        }
        const scenes = normalizeSavedScenes(
          loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes
        );
        const own = shortMomentSceneOf(day, slotId, castId, scenes);
        if (own) {
          router.push(
            `${scenePagePath()}?${new URLSearchParams({ character: castId, scene: own.id }).toString()}`
          );
          return;
        }
      }
      let scene: ReturnType<typeof openDaySlotAsScene>;
      try {
        scene = openDaySlotAsScene({ day, slotId, castId });
      } catch (err) {
        setError(err instanceof Error ? err.message : SAVED_SHOTS_UNREADABLE);
        return;
      }
      if (!scene) {
        setError('Could not open that moment as a shot.');
        return;
      }
      router.push(scenePagePath());
    },
    [castId, leadName, router, setError, slots, stills, toolSettings]
  );
  return castId ? open : undefined;
}
