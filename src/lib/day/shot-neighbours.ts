/**
 * The shots either side of a shot (Scene brief item 1, 2026-12-03): a take is chosen beside the
 * kept stills of the shot before and the shot after it, in its script's own order — the order Cut
 * plays it in (scriptScenesInOrder), a short's too (every short is a script). A loose shot (made
 * on Scene, no script) has none. Pure.
 */
import { keptTakeOf, scriptScenesInOrder, type SavedScene } from './scenes';

export type ShotNeighbour = {
  id: string;
  name: string;
  /** Its kept take's picture, else its newest take's; none when it has no take yet. */
  thumb?: string;
  kept: boolean;
};

export type ShotNeighbours = { before?: ShotNeighbour; after?: ShotNeighbour };

type ScriptLike = Parameters<typeof scriptScenesInOrder>[1];

const neighbourOf = (scene: SavedScene | undefined): ShotNeighbour | undefined => {
  if (!scene) return undefined;
  const kept = keptTakeOf(scene);
  const shown = kept ?? scene.takes.filter(take => take.review !== 'rejected').at(-1);
  const thumb = shown?.framedUrl || shown?.imageUrl;
  return { id: scene.id, name: scene.name, ...(thumb ? { thumb } : {}), kept: Boolean(kept) };
};

/** The shot's script order: the Scenes of its script as Cut plays them. Null for a loose shot. */
export function shotScriptOrder(
  shot: SavedScene | undefined,
  scenes: readonly SavedScene[],
  scripts: readonly ScriptLike[]
): SavedScene[] | null {
  const scriptId = shot?.fromScript?.scriptId;
  const script = scriptId ? scripts.find(entry => entry.id === scriptId) : undefined;
  if (!shot || !script) return null;
  const order = scriptScenesInOrder(
    scenes.filter(scene => scene.castId === shot.castId),
    script
  );
  return order.some(scene => scene.id === shot.id) ? order : null;
}

/** The shot before and after `shot` in its script's order; null for a loose shot. */
export function shotNeighbours(
  shot: SavedScene | undefined,
  scenes: readonly SavedScene[],
  scripts: readonly ScriptLike[]
): ShotNeighbours | null {
  const order = shotScriptOrder(shot, scenes, scripts);
  if (!order || !shot) return null;
  const at = order.findIndex(scene => scene.id === shot.id);
  const before = neighbourOf(order[at - 1]);
  const after = neighbourOf(order[at + 1]);
  return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}

/**
 * The shot after `shot`, as Shot's `]` key and Next shot step: its script's order (Cut's) for a
 * shot of a script or a short, else the Cast's shots in the order they were made. Undefined on
 * the last shot.
 */
export function nextShotOf(
  shot: SavedScene | undefined,
  castScenes: readonly SavedScene[],
  scripts: readonly ScriptLike[]
): SavedScene | undefined {
  if (!shot) return undefined;
  const order =
    shotScriptOrder(shot, castScenes, scripts) ??
    [...castScenes].sort((a, b) => a.createdAt - b.createdAt);
  const at = order.findIndex(scene => scene.id === shot.id);
  return at < 0 ? undefined : order[at + 1];
}
