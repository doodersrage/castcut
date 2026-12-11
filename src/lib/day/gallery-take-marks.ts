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
import type {
  GalleryTakeChange,
  GalleryTakeChangeResult,
  GalleryTakeMarks,
  GalleryTakeRateResult,
} from '../gallery/take-marks';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import {
  keepSceneTake,
  normalizeSavedScenes,
  SCENE_TAKE_NOTE_MAX,
  setSceneTakeNotes,
  setSceneTakeReview,
  upsertScene,
  type SavedScene,
} from './scenes';
import type { SceneRun } from './scene-run';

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
        ...(take.note ? { note: take.note } : {}),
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
  const note = a.note ?? b.note;
  return {
    ...(stars ? { stars } : {}),
    ...(a.kept || b.kept ? { kept: true } : {}),
    ...(review ? { review } : {}),
    ...(note ? { note } : {}),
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

/** A note as setSceneTakeNotes stores it (spaces folded, trimmed, cut to its length). */
function storedNote(note: string | undefined): string {
  return (note ?? '').replace(/\s+/g, ' ').trim().slice(0, SCENE_TAKE_NOTE_MAX);
}

/**
 * A run on a Scene now (prepared, running, paused or handed, with the Scene in it): the same
 * "a run is on" as scene-links.ts and Short's animate.
 */
function runBusyOn(run: SceneRun | undefined, sceneId: string): boolean {
  if (!run || !['prepared', 'running', 'paused', 'handed'].includes(run.state)) return false;
  return run.items.some(item => item.include && item.sceneId === sceneId);
}

/**
 * `scenes` with one Gallery change made to every take answering to one of `keys`, each changed
 * Scene saved by upsertScene (its revision raised). All or none: a refusal on any take writes
 * nothing. `run`: the Scene run now — a note is refused on a Shot a run is working on, since the
 * run may write it and its write would meet yours. Pure.
 */
export function scenesWithTakeChange(
  scenes: readonly SavedScene[],
  keys: ReadonlySet<string>,
  change: GalleryTakeChange,
  options: { run?: SceneRun; now?: number } = {}
): { scenes: SavedScene[]; result: GalleryTakeChangeResult } {
  const now = options.now ?? Date.now();
  let list = [...scenes];
  let written = 0;
  for (const scene of scenes) {
    let next = scene;
    for (const take of scene.takes) {
      if (!takeKeys(take).some(key => keys.has(key))) continue;
      if (change.kind === 'note') {
        if (storedNote(take.note) !== storedNote(change.expected)) {
          return {
            scenes: [...scenes],
            result: { refused: 'note-changed', note: take.note ?? '' },
          };
        }
        if (runBusyOn(options.run, scene.id)) {
          return { scenes: [...scenes], result: { refused: 'run-busy' } };
        }
      }
      if (
        change.kind === 'review' &&
        change.review === 'rejected' &&
        scene.keptTakeId === take.id
      ) {
        return { scenes: [...scenes], result: { refused: 'kept' } };
      }
      const changed =
        change.kind === 'note'
          ? setSceneTakeNotes(next, take.id, { note: change.note }, now)
          : change.kind === 'keep'
            ? next.keptTakeId === take.id
              ? next
              : keepSceneTake(next, take.id, now, 'hand')
            : setSceneTakeReview(next, take.id, change.review, now);
      if (changed !== next) {
        written += 1;
        next = changed;
      }
    }
    if (next !== scene) list = upsertScene(list, next);
  }
  return { scenes: list, result: { written } };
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
  change: (keys: ReadonlySet<string>, change: GalleryTakeChange): GalleryTakeChangeResult => {
    const { cache, scenes } = savedScenes();
    const next = scenesWithTakeChange(scenes, keys, change, { run: cache.run });
    if ('written' in next.result && next.result.written > 0) {
      saveToolSettings('scene', { ...cache, scenes: next.scenes });
    }
    return next.result;
  },
};
