/**
 * Which Shot each take is on, for the Gallery's stacks (gallery/stacks.ts; Gallery item 4): by
 * every id a take answers to (the same keys as its marks, gallery-take-marks.ts), the Shot's id,
 * its name and whether the take is the Shot's kept take. Read from the Shots as saved in this
 * browser now; nothing is written.
 *
 * One take on two Shots (a take copied to another Shot): the Shot that keeps it wins, else the
 * Shot made first (then the first in the saved list).
 */
import type { GalleryTakeShot } from '../gallery/stacks';
import { loadToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { normalizeSavedScenes, type SavedScene } from './scenes';
import { takeKeys } from './gallery-take-marks';

/** Every take's Shot by each id it answers to (pure). */
export function sceneTakeShots(scenes: readonly SavedScene[]): Map<string, GalleryTakeShot> {
  const ordered = scenes
    .map((scene, index) => ({ scene, index }))
    .sort((a, b) => (a.scene.createdAt ?? 0) - (b.scene.createdAt ?? 0) || a.index - b.index);
  const out = new Map<string, GalleryTakeShot>();
  for (const { scene } of ordered) {
    for (const take of scene.takes) {
      const shot: GalleryTakeShot = {
        shotId: scene.id,
        shotName: scene.name,
        kept: scene.keptTakeId === take.id,
      };
      for (const key of takeKeys(take)) {
        const have = out.get(key);
        // Earlier Shots come first; a later Shot wins only when it keeps the take and they don't.
        if (!have || (shot.kept && !have.kept)) out.set(key, shot);
      }
    }
  }
  return out;
}

/** The registered source (play/features.ts). */
export function playGalleryTakeShots(): Map<string, GalleryTakeShot> {
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  return sceneTakeShots(normalizeSavedScenes(cache.scenes));
}
