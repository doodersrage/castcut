/**
 * The Shots and scripts for the Gallery's By film view (gallery/film-tree.ts; Gallery item 2):
 * read from the Shots as saved in this browser now and the scripts' store, nothing written. Each
 * script is read into its scenes by `parseScript`, kept per script id and last change.
 */
import {
  type FilmTreeScript,
  type GalleryFilmSource,
  type FilmTreeShot,
} from '../gallery/film-tree';
import { parseScript } from '../script/parse';
import { loadToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { normalizeSavedScenes, type SavedScene } from './scenes';
import type { SavedScript } from './scene-scripts';
import { scriptsCacheOf } from './scene-script-store';
import { loadSceneScriptStore } from './scene-script-store-client';

const sceneCache = new Map<string, { updatedAt: number; scenes: FilmTreeScript['scenes'] }>();

/** A Shot as the tree reads it (pure). */
export function filmTreeShotOf(scene: SavedScene): FilmTreeShot {
  return {
    id: scene.id,
    name: scene.name,
    castId: scene.castId,
    ...(scene.fromScript
      ? {
          scriptId: scene.fromScript.scriptId,
          scriptSceneId: scene.fromScript.sceneId,
          plannedShotId: scene.fromScript.shotId,
        }
      : {}),
    ...(scene.keptTakeId ? { keptTakeId: scene.keptTakeId } : {}),
    takes: scene.takes.map(take => ({
      id: take.id,
      ...(take.promptId ? { promptId: take.promptId } : {}),
      ...(take.clipPromptId ? { clipPromptId: take.clipPromptId } : {}),
      ...(take.clipUrl ? { clipUrl: take.clipUrl } : {}),
      ...(take.stars ? { stars: take.stars } : {}),
      ...(take.review ? { review: take.review } : {}),
      at: take.at,
    })),
    createdAt: scene.createdAt ?? 0,
  };
}

/** A script as the tree reads it (pure; `scenes` is parsed once per script change). */
export function filmTreeScriptOf(
  script: SavedScript,
  madeShotIds?: ReadonlySet<string>
): FilmTreeScript {
  let cached = sceneCache.get(script.id);
  if (!cached || cached.updatedAt !== script.updatedAt) {
    cached = {
      updatedAt: script.updatedAt,
      scenes: parseScript(script.source).scenes.map(scene => ({
        id: scene.id,
        heading: scene.heading || scene.place || 'Scene',
      })),
    };
    sceneCache.set(script.id, cached);
  }
  const shots = script.shots ?? [];
  const notMade: Record<string, number> = {};
  for (const shot of shots) {
    const made = shot.madeSceneId || madeShotIds?.has(shot.id);
    if (!made) notMade[shot.sceneId] = (notMade[shot.sceneId] ?? 0) + 1;
  }
  return {
    id: script.id,
    castId: script.castId,
    name: script.name,
    scenes: cached.scenes,
    plannedShotIds: shots.map(shot => shot.id),
    notMade,
  };
}

/** The registered source (play/features.ts). */
export const playGalleryFilmSource: GalleryFilmSource = () => {
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const scenes = normalizeSavedScenes(cache.scenes);
  const scripts = scriptsCacheOf(loadSceneScriptStore()).scripts;
  const made = new Set(
    scenes.flatMap(scene => (scene.fromScript ? [scene.fromScript.shotId] : []))
  );
  return {
    shots: scenes.map(filmTreeShotOf),
    scripts: scripts
      .filter(script => !script.archivedAt)
      .map(script => filmTreeScriptOf(script, made)),
  };
};
