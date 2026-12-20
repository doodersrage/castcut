/**
 * A continuous take (the H3 brief, 2026-11-18: "independent by default, each shot from its own
 * approved keyframe; chain from the last frame only when I mark a shot as a continuous take").
 *
 * A shot marked `continuousTake` continues the shot before it in its script scene: its clip
 * starts on the sharpest of that clip's last frames (taken losslessly from the file) and ends on
 * the shot's own approved still — first and last frame — so every chained clip lands back on a
 * clean keyframe. The parent's clip is cut on that frame, so the join shows no jump. A chain
 * longer than CHAIN_MAX_DEPTH starts again from its own still (re-anchored). When the parent's
 * clip changes, the shot's clip no longer starts where the parent ends: it is stale, and is
 * animated again with the kept takes. Pure.
 */

import { FILM_FPS } from '../video/film-fps';
import {
  JOIN_NEXT_DROP_SEC,
  joinFrameEndSec,
  normalizeJoinFrame,
  type JoinFrame,
} from '../film/join-frame';
import { CHAIN_FRAME_WINDOW, sharpestFrameIndex } from '../clip/end-frame';

export { CHAIN_FRAME_WINDOW, sharpestFrameIndex };
import { sceneMasterGroup } from './scene-master';
import type { SavedScene, SceneTake } from './scenes';
import { clipLineStale, keptAsYours } from './take-made-from';

export type { SceneTakeChain } from './scenes';

/** Chained clips in a row before one starts again from its own still. */
export const CHAIN_MAX_DEPTH = 3;

const keptTake = (scene: SavedScene): SceneTake | undefined =>
  scene.takes.find(take => take.id === scene.keptTakeId);

/** Script order within a scene: 7B before 7C (the label in the name, as scene-master orders). */
const shotLabel = (scene: SavedScene) => scene.name.split(' ')[0] ?? scene.name;

/** The shot a shot comes after in its script scene; undefined for the first, or none. */
export function previousShotOf(
  scene: SavedScene,
  scenes: readonly SavedScene[]
): SavedScene | undefined {
  const group = sceneMasterGroup(scene);
  if (!group) return undefined;
  const ordered = scenes
    .filter(other => sceneMasterGroup(other) === group)
    .sort((a, b) => shotLabel(a).localeCompare(shotLabel(b), undefined, { numeric: true }));
  const at = ordered.findIndex(other => other.id === scene.id);
  return at > 0 ? ordered[at - 1] : undefined;
}

/**
 * Animate the previews and a continuous take (#217): a preview is never kept, and a chain starts
 * on the shot before's kept clip, so a marked shot's preview is animated from its own still. Said
 * in the run's log; null when there is nothing to say (not marked, or the first of its scene).
 */
export function previewChainNote(scene: SavedScene, scenes: readonly SavedScene[]): string | null {
  if (scene.continuousTake !== true) return null;
  const parent = previousShotOf(scene, scenes);
  if (!parent) return null;
  return `${scene.name}: a continuous take — its preview clip starts on its own still, not on the end of ${parent.name}’s clip (previews are never kept; the chain is made from kept clips)`;
}

/** How many continuous shots in a row end on this one (0: it isn't one). */
export function chainDepth(scene: SavedScene, scenes: readonly SavedScene[]): number {
  let depth = 0;
  let at: SavedScene | undefined = scene;
  while (at?.continuousTake === true && depth <= scenes.length) {
    depth += 1;
    at = previousShotOf(at, scenes);
  }
  return depth;
}

export type ChainPlan =
  | { chain: true; parent: SavedScene; parentClipUrl: string; parentEntryId?: string }
  | { chain: false; why?: 'not-marked' | 'first' | 'no-parent-clip' | 're-anchor' };

/**
 * Whether this shot's clip starts on its parent's last frame: marked, a shot before it, that
 * shot's kept clip there, and not past CHAIN_MAX_DEPTH (then its own still: re-anchored).
 */
export function chainPlanFor(scene: SavedScene, scenes: readonly SavedScene[]): ChainPlan {
  if (scene.continuousTake !== true) return { chain: false, why: 'not-marked' };
  const parent = previousShotOf(scene, scenes);
  if (!parent) return { chain: false, why: 'first' };
  if (chainDepth(scene, scenes) > CHAIN_MAX_DEPTH) return { chain: false, why: 're-anchor' };
  const kept = keptTake(parent);
  if (!kept?.clipUrl) return { chain: false, why: 'no-parent-clip' };
  return {
    chain: true,
    parent,
    parentClipUrl: kept.clipUrl,
    ...(kept.promptId ? { parentEntryId: kept.promptId } : {}),
  };
}

/**
 * Its clip no longer starts where its parent ends: the parent's kept clip changed since (a take
 * animated again, another take kept). A shot never chained, or chained to the clip there now, is
 * not stale.
 */
export function chainIsStale(scene: SavedScene, scenes: readonly SavedScene[]): boolean {
  const chain = keptTake(scene)?.chainFrom;
  if (!chain) return false;
  const parent = scenes.find(other => other.id === chain.sceneId);
  const parentClip = parent ? keptTake(parent)?.clipUrl : undefined;
  return parentClip !== chain.clipUrl;
}

/**
 * Where a parent shot's clip is cut in the film: just after the frame its continuation starts
 * on. Undefined when nothing continues it from its clip there now. (A chain saved with the frame's
 * index is cut by that index — sceneJoinOut; this is the cut by its time, as before.)
 */
export function chainCutSec(parent: SavedScene, scenes: readonly SavedScene[]): number | undefined {
  return sceneJoinOut(parent, scenes)?.endSec;
}

/**
 * How a shot's clip ends in the film when the next scene's clip was made from a frame of it — a
 * continuous take (its chain), or a Continue (continuesFrom): cut just after that frame, by the
 * frame's index when it was saved with one (film/join-frame.ts), else by its time as chains
 * always were (that frame plays at the end of the parent and the child opens on the same picture).
 * Undefined when nothing continues it from its clip there now.
 */
export function sceneJoinOut(
  parent: SavedScene,
  scenes: readonly SavedScene[]
): { endSec: number; byFrame: boolean } | undefined {
  const clipUrl = keptTake(parent)?.clipUrl;
  if (!clipUrl) return undefined;
  for (const scene of scenes) {
    const into = joinInto(scene, scenes);
    if (!into || into.parent.id !== parent.id) continue;
    return into.join
      ? { endSec: joinFrameEndSec(into.join), byFrame: true }
      : { endSec: Math.round((into.atSec! + 1 / FILM_FPS) * 1000) / 1000, byFrame: false };
  }
  return undefined;
}

/**
 * How a shot's clip starts in the film when it was made from a frame of the shot before's clip:
 * `dropSec` — its first frame, the copy of that frame, and the sound under it are left out — when
 * the join was saved with the frame's index; 0 for a chain saved by time alone (it opens on the
 * copy, as before). Undefined when it doesn't join on a frame of a clip there now.
 */
export function sceneJoinIn(
  scene: SavedScene,
  scenes: readonly SavedScene[]
): { dropSec: number } | undefined {
  const into = joinInto(scene, scenes);
  if (!into) return undefined;
  return { dropSec: into.join ? JOIN_NEXT_DROP_SEC : 0 };
}

/** The frame a scene's kept clip was made from, of a clip still kept before it; else undefined. */
function joinInto(
  scene: SavedScene,
  scenes: readonly SavedScene[]
): { parent: SavedScene; join?: JoinFrame; atSec?: number } | undefined {
  const kept = keptTake(scene);
  if (!kept?.clipUrl) return undefined;
  const chain = kept.chainFrom;
  if (scene.continuousTake === true && chain) {
    const parent = scenes.find(other => other.id === chain.sceneId);
    if (!parent || keptTake(parent)?.clipUrl !== chain.clipUrl) return undefined;
    const join = normalizeJoinFrame(chain.frame, chain.fps);
    return join ? { parent, join } : { parent, atSec: chain.atSec };
  }
  // A Continue: its clip is from the take that starts on the frame (not a later re-render of
  // another still), and the scene it continues still keeps that clip.
  const link = scene.continuesFrom;
  const join = normalizeJoinFrame(link?.frame, link?.fps);
  if (!link?.clipUrl || !join || kept.id !== link.startTakeId) return undefined;
  const parent = scenes.find(other => other.id === link.sceneId);
  if (!parent || keptTake(parent)?.clipUrl !== link.clipUrl) return undefined;
  return { parent, join };
}

/**
 * Its kept take wants a clip: none yet, or — a continuous take that can chain now — one that
 * doesn't start on the shot before's clip there now (that clip changed: stale; or the shot was
 * marked after it was animated on its own). Animate the kept takes animates these.
 */
export function keptClipNeeded(scene: SavedScene, scenes: readonly SavedScene[]): boolean {
  const kept = keptTake(scene);
  if (!kept) return false;
  // Its clip set aside (talked on every try): yours to choose on To check — use it anyway or make
  // another — never animated again by a run on its own (the user's decision, 2026-12-08).
  if (!kept.clipUrl) return !kept.rejectedClip;
  // Its clip says words you changed since (stale takes): it needs a new clip — when a run kept
  // the take. Yours (by hand, or kept before the keeper was recorded) is not animated over.
  if (clipLineStale(kept, scene) === true && !keptAsYours(scene)) return true;
  if (scene.continuousTake !== true) return false;
  const plan = chainPlanFor(scene, scenes);
  return plan.chain && kept.chainFrom?.clipUrl !== plan.parentClipUrl;
}
