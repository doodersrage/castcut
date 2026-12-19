/**
 * Which kept Scenes a cut plays, and in what order (Scene brief item 4, cut-scripts.ts): the
 * picked scripts in their own order, the scenes added to the cut's script from others (Step 5e),
 * then the loose shots — or, for a cut an earlier release saved with no script choice for this
 * Cast, what v4.4.0 played. Lifted out of the Cut room (useCutRoom) so the Cut room and the
 * "no speech" count read a cut the same way. Pure.
 */
import type { CutToolCache } from './cut-room';
import {
  cutCastChoice,
  cutLooseScenes,
  cutSavedBeforeThisRelease,
  cutScriptsChoice,
  type CutCastChoice,
  type CutScriptsChoice,
} from './cut-scripts';
import { cutAddedSceneList, cutAddedScenesFor, normalizeCutAddedScenes } from './cut-added-scenes';
import { sceneCutShots, scriptScenesInOrder, type SavedScene } from '../day/scenes';
import type { SavedScript } from '../day/scene-scripts';
import type { DayShortLink } from '../day/scene-links';
import type { KeyedShot } from './cut-plan';

/** Scenes once each, in the order first listed (a scene added to a script's cut may be its own). */
export function uniqueScenes<T extends { id: string }>(scenes: readonly T[]): T[] {
  const seen = new Set<string>();
  return scenes.filter(scene => (seen.has(scene.id) ? false : (seen.add(scene.id), true)));
}

export type CutSceneSelection = {
  /** The Cast's own script choice in Cut (null: none kept for this Cast). */
  castChoice: CutCastChoice | null;
  /** A cut an earlier release saved, with no script choice for this Cast: it plays as v4.4.0 did. */
  legacy: boolean;
  /** The picks a change starts from: the Cast's own, else what the cut's old settings read as. */
  choice: CutCastChoice | CutScriptsChoice;
  pickedScripts: SavedScript[];
  /** One script's cut (an episode, a short): scenes added from other scripts belong to it. */
  scenesScript: SavedScript | undefined;
  /** v4.4.0: a Short played by Short's source wasn't also played among the Scenes. */
  legacyShortInByDay: string;
  /** Every scene added to a cut from another script, as stored (normalised). */
  scenesAddedAll: ReturnType<typeof normalizeCutAddedScenes>;
  /** Scenes added to this script's cut from other scripts. */
  scenesAdded: ReturnType<typeof cutAddedScenesFor>;
  /** The ids of the scenes added to this script's cut (not loose). */
  addedSceneIds: ReadonlySet<string>;
  /** The loose shots (not in a picked script, not added). */
  looseList: SavedScene[];
  /** The Scenes' shots the cut plays, in order (scenes.ts sceneCutShots), before any trim. */
  listed: KeyedShot[];
};

export function cutSceneSelection(input: {
  /** Cut's stored settings (or a version applied over them). */
  stored: CutToolCache;
  castId: string;
  scripts: readonly SavedScript[];
  scenes: readonly SavedScene[];
  /** The board's short (Short's link), whatever Cast it is for. */
  dayShort: DayShortLink | null | undefined;
}): CutSceneSelection {
  const { stored, scripts, scenes } = input;
  const castId = input.castId.trim();
  const dayShort = input.dayShort ?? null;
  const shortScriptId = dayShort?.castId === castId ? dayShort.scriptId : undefined;
  const castChoice = cutCastChoice({ stored, castId, scripts });
  const legacy = castChoice === null && cutSavedBeforeThisRelease(stored);
  const choice =
    castChoice ??
    cutScriptsChoice({
      stored,
      castId,
      ...(shortScriptId ? { shortScriptId } : {}),
      scripts,
      scenes,
    });
  const pickedScripts = legacy
    ? []
    : choice.scripts.flatMap(id => {
        const script = scripts.find(entry => entry.id === id);
        return script ? [script] : [];
      });
  const legacyScenesScriptId = stored.scenesScriptId?.trim() || '';
  const legacyScenesScript = legacy
    ? scripts.find(script => script.id === legacyScenesScriptId && script.castId === castId)
    : undefined;
  const scenesScript = legacy
    ? legacyScenesScript
    : pickedScripts.length === 1
      ? pickedScripts[0]
      : undefined;
  const legacyShortInByDay =
    legacy && dayShort?.castId === castId && (!stored.sources || stored.sources.includes('day'))
      ? dayShort.scriptId
      : '';
  const scenesAddedAll = normalizeCutAddedScenes(stored.scenesAdded);
  const scenesAdded = cutAddedScenesFor(scenesAddedAll, scenesScript?.id || undefined);
  const added = scenesScript
    ? cutAddedSceneList({
        added: scenesAdded,
        scenes,
        scripts,
        ownScriptId: scenesScript.id,
      })
    : [];
  const addedSceneIds = new Set(!legacy && scenesScript ? added.map(scene => scene.id) : []);
  const looseList = legacy
    ? []
    : cutLooseScenes({
        scenes,
        castId,
        scripts,
        choice: castChoice ?? { ...choice, picked: choice.scripts },
      }).filter(scene => !addedSceneIds.has(scene.id));
  const listed = legacy
    ? // As v4.4.0 listed them: its Scenes script in order, else every kept Scene, oldest first.
      scenesScript
      ? sceneCutShots([...scriptScenesInOrder(scenes, scenesScript), ...added], castId, 3, true)
      : sceneCutShots(
          legacyShortInByDay
            ? scenes.filter(scene => scene.fromScript?.scriptId !== legacyShortInByDay)
            : scenes,
          castId
        )
    : sceneCutShots(
        uniqueScenes([
          ...pickedScripts.flatMap(script => scriptScenesInOrder(scenes, script)),
          ...added,
          ...looseList,
        ]),
        castId,
        3,
        true
      );
  return {
    castChoice,
    legacy,
    choice,
    pickedScripts,
    scenesScript,
    legacyShortInByDay,
    scenesAddedAll,
    scenesAdded,
    addedSceneIds,
    looseList,
    listed,
  };
}
