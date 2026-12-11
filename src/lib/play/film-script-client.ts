/**
 * The film's script read from the browser's stores (Film item 3): the Cast's scripts, the Scene
 * tool's one run and its Scenes, the board's Short and the Cast, put through film-script.ts.
 * Read only — nothing is written. Null with no script (the Short's row), and on the server.
 */
import { CHARACTERS_UPDATED_EVENT, activeLook, loadCharacters } from '../character/os';
import { castLookOutfitLabel } from '../character/plate-thumb';
import { normalizeSceneRun } from '../day/scene-run';
import { loadSceneScriptStore } from '../day/scene-script-store-client';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '../day/scene-script-store';
import { normalizeSavedScenes } from '../day/scenes';
import { SETTINGS_CACHE_UPDATED_EVENT, loadToolSettings } from '../settings/cache';
import { BROWSER_STORAGE_HEALTH_EVENT } from '../storage/browser-storage';
import { SETTINGS_SYNCED_WITH_SERVER_EVENT } from '../settings/push-flush';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from './settings';
import { filmScriptSummary, pickFilmScript, type FilmScriptPerson } from './film-script';
import type { PlayFilmScript } from './step-machine';

/**
 * What changes the film's script: a script kept or changed, the run or a Scene, the Cast — and the
 * browser's store finishing its load (the scripts are not among the keys read first, so a page's
 * first read can come before them).
 */
export const FILM_SCRIPT_EVENTS = [
  BROWSER_STORAGE_HEALTH_EVENT,
  SCENE_SCRIPTS_CHANGED_EVENT,
  SETTINGS_CACHE_UPDATED_EVENT,
  SETTINGS_SYNCED_WITH_SERVER_EVENT,
  CHARACTERS_UPDATED_EVENT,
] as const;

/** The Cast as Who's who reads it, each dressed when their active look keeps an outfit. */
function castPeople(): FilmScriptPerson[] {
  return loadCharacters().map(character => {
    const look = activeLook(character);
    return {
      id: character.id,
      name: character.name,
      dressed: Boolean(castLookOutfitLabel(look.lockedWardrobeId, look.keptOutfit)),
    };
  });
}

function shortScriptIdOf(link: unknown): string {
  const id = (link as { scriptId?: unknown } | undefined)?.scriptId;
  return typeof id === 'string' ? id.trim() : '';
}

/**
 * The film's script, or `unread` when the stores could not be read (a broken stored value): the
 * Film page then keeps the Short's row and says the scripts could not be read, never a guess.
 */
export function readFilmScript(castId: string | null | undefined): {
  filmScript: PlayFilmScript | null;
  filmScriptUnread?: boolean;
} {
  try {
    return { filmScript: loadFilmScript(castId) };
  } catch {
    return { filmScript: null, filmScriptUnread: true };
  }
}

export function loadFilmScript(castId: string | null | undefined): PlayFilmScript | null {
  const id = castId?.trim() ?? '';
  if (!id || typeof window === 'undefined') return null;
  const scene = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const run = normalizeSceneRun(scene.run) ?? null;
  const script = pickFilmScript({
    castId: id,
    scripts: loadSceneScriptStore().scripts,
    run,
    // The board's Short (day/scene-links.ts DayShortLink), read as stored: only its script id.
    shortScriptId: shortScriptIdOf(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink),
  });
  if (!script) return null;
  return filmScriptSummary({
    script,
    run,
    scenes: normalizeSavedScenes(scene.scenes),
    cast: castPeople(),
  });
}
