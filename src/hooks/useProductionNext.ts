'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useCachedSettings } from '@/hooks/useCachedSettings';
import { useSceneScripts } from '@/hooks/day-planner/useSceneScripts';
import { useLocations, useSharedLocations } from '@/components/location/useLocations';
import {
  findingDecisionMap,
  loadFindingDecisions,
  subscribeFindingDecisions,
  type FindingDecision,
} from '@/lib/checks/finding-decisions';
import { getCharacter, lookPlateKey } from '@/lib/character/os';
import { normalizeSavedScenes } from '@/lib/day/scenes';
import { normalizeSceneRun } from '@/lib/day/scene-run';
import { DEFAULT_CUT_TOOL_CACHE } from '@/lib/film/cut-room';
import { productionOverview } from '@/lib/film/production-overview';
import {
  nextProductionActions,
  type ProductionAction,
  type ProductionWaiting,
} from '@/lib/film/production-next';
import {
  clearSnoozes,
  readSnoozes,
  snoozeAction,
  withoutSnoozed,
  writeSnoozes,
  type ProductionSnoozes,
} from '@/lib/film/production-snooze';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  getGalleryCache,
  initGalleryStore,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';

const EMPTY_GALLERY: ComfyGalleryEntry[] = [];
const NO_DECISIONS: FindingDecision[] = [];

function subscribeGallery(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
  return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
}

let decisionsCache: { key: string; value: FindingDecision[] } | null = null;
function decisionsSnapshot(): FindingDecision[] {
  const value = loadFindingDecisions();
  const key = JSON.stringify(value);
  if (decisionsCache?.key !== key) decisionsCache = { key, value };
  return decisionsCache.value;
}

/**
 * One Cast's production as Film Director reads it (M5 W1): the overview of its shots, script,
 * jobs, findings and Cut, and the Shot page's run. `castId` undefined: the active Cast (Film
 * Director); the Film page passes its own.
 */
export function useProductionOverview(castIdIn?: string | null) {
  const sceneTool = useCachedSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const cut = useCachedSettings('cut', DEFAULT_CUT_TOOL_CACHE);
  const gallery = useSyncExternalStore(subscribeGallery, getGalleryCache, () => EMPTY_GALLERY);
  const decisions = useSyncExternalStore(
    subscribeFindingDecisions,
    decisionsSnapshot,
    () => NO_DECISIONS
  );
  useEffect(() => {
    void initGalleryStore();
  }, []);
  // The stored settings are read (they say who the Cast is and what was made).
  const mounted = sceneTool.mounted && cut.mounted;
  const castId = (castIdIn ?? sceneTool.shared.activeCharacterId ?? '').trim();
  const castRecord = castId ? getCharacter(castId) : null;
  const castName = castRecord?.name;
  const hasReference = Boolean(castRecord && lookPlateKey(castRecord));
  const settings = sceneTool.toolSettings;
  // Scripts keep their own store (M6 V6); any still in the settings move there.
  const { scripts } = useSceneScripts(sceneTool);
  const locations = useSharedLocations(useLocations());

  const overview = useMemo(() => {
    if (!castId) return null;
    return productionOverview({
      castId,
      scenes: normalizeSavedScenes(settings.scenes),
      activeSceneId: settings.activeSceneId,
      activeStillStatus: settings.stills?.[0]?.status,
      scripts,
      gallery,
      decisions: findingDecisionMap(decisions),
      cut: cut.toolSettings,
      locations,
    });
  }, [castId, cut.toolSettings, decisions, gallery, locations, scripts, settings]);

  // The Scene page's run (M5 W4), as recorded — what automation did, step by step (W5).
  const run = useMemo(() => {
    const stored = normalizeSceneRun(settings.run);
    return stored && stored.castId === castId ? stored : undefined;
  }, [castId, settings.run]);

  return {
    mounted,
    castId,
    castName,
    hasReference,
    overview,
    run,
    scenes: settings.scenes,
  };
}

/**
 * "What next" (Film item 2): the next actions of `base` (production-next.ts) with the running
 * clip jobs and open review notes, less what "Later" put off in this browser. Film Director and
 * the Film page both read it, so the two lists — and Later — are the same.
 */
export function useProductionNext(
  base: ReturnType<typeof useProductionOverview>,
  waiting: ProductionWaiting
) {
  const { mounted, castId, castName, hasReference, overview, run } = base;
  const { clipJobs, reviewNotes, notesHref } = waiting;
  const actions = useMemo(
    () =>
      overview
        ? nextProductionActions(
            overview,
            {
              ...(castName ? { name: castName } : {}),
              hasReference,
            },
            run,
            {
              ...(clipJobs ? { clipJobs } : {}),
              ...(reviewNotes ? { reviewNotes } : {}),
              ...(notesHref ? { notesHref } : {}),
            }
          )
        : [],
    [castName, clipJobs, hasReference, notesHref, overview, reviewNotes, run]
  );

  // "Later": put off for a day in this browser — read from the app's browser store once the
  // page is mounted (it is ready by then); a write draws the list again.
  const [, setSnoozeWrites] = useState(0);
  const snoozes: ProductionSnoozes = mounted ? readSnoozes() : {};
  const keepSnoozes = (next: ProductionSnoozes) => {
    writeSnoozes(next);
    setSnoozeWrites(count => count + 1);
  };
  const { shown: listed, snoozed } = withoutSnoozed(actions, snoozes, castId);
  const later = (action: ProductionAction) => keepSnoozes(snoozeAction(snoozes, castId, action));
  const showSnoozed = () => keepSnoozes(clearSnoozes(snoozes, castId));

  return {
    /** Every next action, put off or not. */
    actions,
    /** The actions not put off, most pressing first. */
    listed,
    snoozed,
    later,
    showSnoozed,
  };
}
