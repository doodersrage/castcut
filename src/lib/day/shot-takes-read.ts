/**
 * Saved Shots as they are read from the settings (issue #752): one with no list of takes reads as
 * a Shot with none. Every release writes the list, so only a damaged or hand-edited backup lacks
 * it, and each reader of `scene.takes` then threw. Reading is all this does: nothing is dropped
 * or cleaned, and every other field (one this release doesn't know, too) stays as saved. The full
 * clean is `normalizeSavedScenes` (scenes.ts).
 */
import type { SceneToolCache } from './scenes';

/** The last reading of each stored list, so the same list reads as the same object. */
const read = new WeakMap<object, unknown[]>();

const lacksTakes = (shot: unknown): shot is object =>
  Boolean(shot) && typeof shot === 'object' && !Array.isArray((shot as { takes?: unknown }).takes);

/** Scene's settings with a list of takes on every Shot (the same object when all have one). */
export function sceneToolWithTakeLists<T extends SceneToolCache | undefined>(tool: T): T {
  const stored: unknown = tool?.scenes;
  if (!Array.isArray(stored) || !stored.some(lacksTakes)) return tool;
  let scenes = read.get(stored);
  if (!scenes) {
    scenes = stored.map(shot => (lacksTakes(shot) ? { ...shot, takes: [] } : shot));
    read.set(stored, scenes);
  }
  return { ...tool, scenes } as T;
}
