/**
 * The Scene takes' marks for the Gallery (gallery/take-marks.ts; Gallery item 5, PR 1): each
 * take's stars, Keep and Approve, by every id it answers to (its id, its prompt id, its clip's
 * prompt id), and a Gallery rating written to the take.
 *
 * The write goes through the Scene's own paths: the Scenes as saved now are read at the moment
 * of the rating (never a copy the Gallery holds), only the take's stars change
 * (setSceneTakeNotes: its note, review and the rest stay as they are), and the Scene is saved by
 * upsertScene, which raises its revision. A server run's patch that lands later is read against
 * the base it last sent (scenes.ts sceneFromServerRun): the Gallery's stars are yours and stay;
 * a note the run wrote is the run's and lands.
 */
import type { GalleryTakeMarks, GalleryTakeRateResult } from '../gallery/take-marks';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { normalizeSavedScenes, setSceneTakeNotes, upsertScene, type SavedScene } from './scenes';

/** The ids a take answers to: its id, prompt id and clip's prompt id (also stacks.ts's lookup). */
export function takeKeys(take: SavedScene['takes'][number]): string[] {
  return [take.id, take.promptId, take.clipPromptId].filter(
    (key): key is string => typeof key === 'string' && key.trim().length > 0
  );
}

/** Every take's marks by each id it answers to (pure). */
export function sceneTakeMarks(scenes: readonly SavedScene[]): Map<string, GalleryTakeMarks> {
  const out = new Map<string, GalleryTakeMarks>();
  for (const scene of scenes) {
    for (const take of scene.takes) {
      const marks: GalleryTakeMarks = {
        ...(take.stars ? { stars: take.stars } : {}),
        ...(scene.keptTakeId === take.id ? { kept: true } : {}),
        ...(take.review ? { review: take.review } : {}),
      };
      for (const key of takeKeys(take)) {
        // One id on two takes (a take copied to another Scene): a keeper on either keeps it.
        const have = out.get(key);
        out.set(key, have ? mergeMarks(have, marks) : marks);
      }
    }
  }
  return out;
}

function mergeMarks(a: GalleryTakeMarks, b: GalleryTakeMarks): GalleryTakeMarks {
  const stars = Math.max(a.stars ?? 0, b.stars ?? 0);
  const review =
    a.review === 'approved' || b.review === 'approved' ? 'approved' : (a.review ?? b.review);
  return {
    ...(stars ? { stars } : {}),
    ...(a.kept || b.kept ? { kept: true } : {}),
    ...(review ? { review } : {}),
  };
}

/**
 * `scenes` with the stars of every take answering to one of `keys` set (null clears), each
 * changed Scene saved by upsertScene (its revision raised). `written`: takes changed. Pure.
 */
export function scenesWithTakeStars(
  scenes: readonly SavedScene[],
  keys: ReadonlySet<string>,
  stars: number | null,
  now = Date.now()
): { scenes: SavedScene[]; written: number } {
  let list = [...scenes];
  let written = 0;
  for (const scene of scenes) {
    let next = scene;
    for (const take of scene.takes) {
      if (!takeKeys(take).some(key => keys.has(key))) continue;
      const rated = setSceneTakeNotes(next, take.id, { stars }, now);
      if (rated !== next) {
        written += 1;
        next = rated;
      }
    }
    if (next !== scene) list = upsertScene(list, next);
  }
  return { scenes: list, written };
}

/** The Scenes as saved in this browser now. */
function savedScenes(): { cache: ReturnType<typeof loadSceneCache>; scenes: SavedScene[] } {
  const cache = loadSceneCache();
  return { cache, scenes: normalizeSavedScenes(cache.scenes) };
}

function loadSceneCache() {
  return loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
}

/** The registered source (play/features.ts). */
export const playGalleryTakeSource = {
  marks: (): ReadonlyMap<string, GalleryTakeMarks> => sceneTakeMarks(savedScenes().scenes),
  rate: (keys: ReadonlySet<string>, stars: number | null): GalleryTakeRateResult => {
    const { cache, scenes } = savedScenes();
    const next = scenesWithTakeStars(scenes, keys, stars);
    if (next.written > 0) saveToolSettings('scene', { ...cache, scenes: next.scenes });
    return { written: next.written };
  },
};
