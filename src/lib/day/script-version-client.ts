/**
 * A script's new text saved with what hangs on its scenes (#934): the Shots, room pictures and
 * screen sides whose scene has another id now, then the script. Those go first and are put back
 * when the script can't be saved: a script with new ids over Shots with old ones sends the next
 * words to the wrong scene. The two are kept apart, so a browser closed between them, or another
 * one that has only the first, still sees one without the other.
 */
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { scriptChangedAt, type SavedScript } from './scene-scripts';
import { applySceneScriptsPatch, loadSceneScriptStore } from './scene-script-store-client';
import { normalizeSavedScenes, upsertScene, type SavedScene, type SceneToolCache } from './scenes';
import type { ScreenSide } from './screen-sides';
import { parseScript, type ParsedScript } from '../script/parse';
import { editedScript, withSceneSource } from './script-edit';
import {
  keptMoved,
  pairScenes,
  scenesInUse,
  scenesNotToldApart,
  shotsMoved,
  type KeptOnNewIds,
} from './script-pairing';

const reason = (error: unknown) => (error instanceof Error && error.message ? error.message : '');
const notSaved = (what: string, error: unknown) =>
  `Nothing is changed: ${what} could not be saved${reason(error) ? ` (${reason(error)})` : ''}. Try again.`;

type SceneTool = Pick<SceneToolCache, 'scenes' | 'scriptRooms' | 'scriptSides'>;
/** What was on the scenes' new ids already, by field: not the edit's, so not its Undo's either. */
type OnNewIds = {
  shots: ReadonlySet<string>;
  /** Where the edit put each Shot it moved. */
  put: ReadonlyMap<string, string>;
  rooms: KeptOnNewIds<string>;
  sides: KeptOnNewIds<ScreenSide>;
};

/** What went in, for its Undo. `map`: the scene ids it changed, old to new. */
export type ScriptVersionUndo = {
  before: SavedScript;
  applied: SavedScript;
  map?: ReadonlyMap<string, string>;
  onNewIds?: OnNewIds;
};

/**
 * Hands the page what was saved (useScenePage writeStored): for a while after an edit it still
 * has its older Shots, and its next save would put the old scene ids back.
 */
export type ShowStored = (scenes: SavedScene[], also: Omit<SceneTool, 'scenes'>) => void;

/** `script` saved, with the Shots, room pictures and sides of the scenes in `map` on their new ids. */
function saveVersion(
  script: SavedScript,
  map: ReadonlyMap<string, string>,
  show: ShowStored,
  undo?: OnNewIds
): OnNewIds | string {
  const stored: SceneTool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const scenes = normalizeSavedScenes(stored.scenes);
  const shots = shotsMoved(scenes, script.id, map, undo?.shots, undo?.put);
  const rooms = keptMoved(stored.scriptRooms, script.id, map, undo?.rooms);
  const sides = keptMoved(stored.scriptSides, script.id, map, undo?.sides);
  const also = {
    ...(rooms.moved ? { scriptRooms: rooms.moved } : {}),
    ...(sides.moved ? { scriptSides: sides.moved } : {}),
  };
  const next = (shots.moved ?? []).reduce<SavedScene[]>(upsertScene, scenes);
  const moved = Boolean(shots.moved || rooms.moved || sides.moved);
  if (moved) {
    try {
      saveToolSettings('scene', { scenes: next, ...also });
    } catch (error) {
      return notSaved('its Shots', error);
    }
  }
  try {
    applySceneScriptsPatch({
      scripts: loadSceneScriptStore().scripts.map(entry =>
        entry.id === script.id ? script : entry
      ),
    });
  } catch (error) {
    if (moved) {
      const { scriptRooms, scriptSides } = stored;
      const was = {
        ...(rooms.moved ? { scriptRooms } : {}),
        ...(sides.moved ? { scriptSides } : {}),
      };
      saveToolSettings('scene', { scenes: stored.scenes, ...was });
      show(scenes, was);
    }
    return notSaved('the script', error);
  }
  if (moved) show(next, also);
  return { shots: shots.there, put: shots.put, rooms: rooms.was, sides: sides.was };
}

/** A new version of a script, `map` saying which scene is which now: an error to say, or its Undo. */
export function saveScriptVersion(
  version: { before: SavedScript; applied: SavedScript; map: ReadonlyMap<string, string> },
  show: ShowStored
): ScriptVersionUndo | string {
  const onNewIds = saveVersion(version.applied, version.map, show);
  return typeof onNewIds === 'string' ? onNewIds : { ...version, onNewIds };
}

/** One scene's text saved from its place on the page; an error to say, or its Undo. */
export function saveSceneText(input: {
  script: SavedScript;
  parsed: ParsedScript;
  /** The scene's place in the script. */
  at: number;
  text: string;
  show: ShowStored;
}): ScriptVersionUndo | string {
  const { script, parsed, at } = input;
  const scenes = normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes);
  const source = withSceneSource(script.source, parsed.scenes[at]!, input.text);
  const inUse = scenesInUse(script, scenes);
  const pairing = pairScenes(parsed, parseScript(source), { known: at, inUse });
  if ('unsure' in pairing) return scenesNotToldApart(pairing);
  const { map } = pairing;
  const madeSceneIds = new Set(scenes.map(scene => scene.id));
  const applied = editedScript(script, parsed, source, {
    parse: parseScript,
    madeSceneIds,
    map,
  }).script;
  return saveScriptVersion({ before: script, applied, map }, input.show);
}

/**
 * The script as it was before, and what the edit moved back on the scene it hung on, with what was
 * made since: nothing else of a Shot, nothing the edit didn't move, and nothing another tab has put
 * back since.
 */
export function undoScriptVersion(
  { before, map, onNewIds }: ScriptVersionUndo,
  show: ShowStored
): string | null {
  const back = new Map([...(map ?? [])].map(([was, now]) => [now, was]));
  // Newer than the script as it is stored now, or the server's copy of the edit would win.
  const now = loadSceneScriptStore().scripts.find(script => script.id === before.id) ?? before;
  const undone = saveVersion({ ...before, updatedAt: scriptChangedAt(now) }, back, show, onNewIds);
  return typeof undone === 'string' ? undone : null;
}
