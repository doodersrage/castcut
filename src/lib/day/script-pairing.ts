/**
 * Which scene of the stored script is which in its new text (#934). Scenes are known by their
 * heading, and of two with the same one the second is only "the second": with the first removed,
 * moved or renamed, matchScenes takes it for the first, and its planned shots and Shots go to the
 * wrong scene. So an edited scene's place is used where it is known, and scenes with the same
 * heading are paired only when nothing can be mixed up. Pure.
 */
import { sceneHeadingKey, type ParsedScript, type ScriptScene } from '../script/parse';
import type { SavedScene } from './scenes';
import { matchScenes } from './script-reimport';

/**
 * Old scene id to new; or the scenes that can't be told apart, by number and heading. `shared`: two
 * of them are known by one id already, so their shots can't be told apart either.
 */
export type ScenePairing = { map: Map<string, string> } | ScenesUnsure;
export type ScenesUnsure = { unsure: string[]; shared?: true };

const wordsOf = (scene: ScriptScene) =>
  scene.elements.map(element => `${element.kind}:${element.text}`).join('\n');

/** The scenes of both versions with one heading, where either has it more than once. */
function sameHeadings(before: ParsedScript, after: ParsedScript): [ScriptScene[], ScriptScene[]][] {
  const count = (scenes: ScriptScene[], key: string) =>
    scenes.filter(scene => sceneHeadingKey(scene) === key).length;
  const twice = (key: string) => count(before.scenes, key) > 1 || count(after.scenes, key) > 1;
  // "KITCHEN" twice and "KITCHEN 2": the second and the third are known by the same id.
  const groupOf = (scene: ScriptScene) => {
    const key = sceneHeadingKey(scene);
    const root = key.replace(/-\d+$/, '');
    return root !== key && twice(root) ? root : key;
  };
  const keys = new Set([...before.scenes, ...after.scenes].map(groupOf));
  return [...keys]
    .map((key): [ScriptScene[], ScriptScene[]] => [
      before.scenes.filter(scene => groupOf(scene) === key),
      after.scenes.filter(scene => groupOf(scene) === key),
    ])
    .filter(([old, next]) => old.length > 1 || next.length > 1);
}

/**
 * `known`: the place of the one scene that was edited; its text may say anything. `inUse`: the
 * scene ids that planned shots or Shots hang on; what nothing hangs on can't be mixed up.
 */
export function pairScenes(
  before: ParsedScript,
  after: ParsedScript,
  options: { known?: number; inUse: ReadonlySet<string> }
): ScenePairing {
  const { known, inUse } = options;
  const byPlace =
    known !== undefined &&
    before.scenes.length === after.scenes.length &&
    before.scenes.every(
      (scene, at) =>
        at === known ||
        (scene.heading === after.scenes[at]!.heading &&
          wordsOf(scene) === wordsOf(after.scenes[at]!))
    );
  const pairs: [ScriptScene, ScriptScene][] = [];
  const unsure: ScriptScene[] = [];
  if (byPlace) before.scenes.forEach((scene, at) => pairs.push([scene, after.scenes[at]!]));
  else {
    const settled = new Set<ScriptScene>();
    for (const [old, next] of sameHeadings(before, after)) {
      const changed = old.filter((scene, at) => next[at] && wordsOf(scene) !== wordsOf(next[at]!));
      if (old.length === next.length && changed.length < 2) {
        old.forEach((scene, at) => pairs.push([scene, next[at]!]));
        for (const scene of [...old, ...next]) settled.add(scene);
      } else if (old.some(scene => inUse.has(scene.id))) unsure.push(...old);
    }
    for (const [from, to] of matchScenes(before, after)) {
      const old = before.scenes.find(scene => scene.id === from)!;
      const next = after.scenes.find(scene => scene.id === to)!;
      if (!settled.has(old) && !settled.has(next)) pairs.push([old, next]);
    }
  }
  // An id two scenes share ("KITCHEN" twice and "KITCHEN 2") can't lead to both.
  for (const [old, next] of pairs) {
    const other = pairs.some(
      ([from, to]) =>
        (from.id === old.id) !== (to.id === next.id) && (inUse.has(from.id) || inUse.has(old.id))
    );
    if (other) unsure.push(old);
  }
  const map = new Map(pairs.map(([old, next]) => [old.id, next.id]));
  if (!unsure.length) return { map };
  const places = [...new Set(unsure.map(scene => before.scenes.indexOf(scene)))].sort(
    (a, b) => a - b
  );
  const shared = new Set(unsure.map(scene => scene.id)).size < places.length;
  return {
    unsure: places.map(at => `${at + 1} (${before.scenes[at]!.heading})`),
    ...(shared ? { shared } : {}),
  };
}

/** The scenes planned shots or Shots of this script hang on. */
export function scenesInUse(
  script: { id: string; shots?: ReadonlyArray<{ sceneId: string }> },
  scenes: readonly SavedScene[]
): Set<string> {
  return new Set([
    ...(script.shots ?? []).map(shot => shot.sceneId),
    ...scenes.flatMap(scene =>
      scene.fromScript?.scriptId === script.id ? scene.fromScript.sceneId : []
    ),
  ]);
}

/** The new ids of the scenes that have another one now. */
const changedIds = (map: ReadonlyMap<string, string>) =>
  new Map([...map].filter(([was, now]) => was !== now));

/**
 * The Shots of this script that hang on another scene id now, moved; null when none does. `there`:
 * those that were on a new id already, left by a scene removed earlier: Undo gives them as `stay`.
 * `put`: where each moved one is now. Undo gives it back, and one that isn't there any more stays:
 * another tab put it back since. One made since the edit still goes by its scene id.
 */
export function shotsMoved(
  scenes: readonly SavedScene[],
  scriptId: string,
  map: ReadonlyMap<string, string>,
  stay?: ReadonlySet<string>,
  put?: ReadonlyMap<string, string>
): { moved: SavedScene[] | null; there: Set<string>; put: Map<string, string> } {
  const ids = changedIds(map);
  const newIds = new Set(ids.values());
  const there = new Set<string>();
  const moved = scenes.flatMap(scene => {
    const link = scene.fromScript;
    if (link?.scriptId !== scriptId || stay?.has(scene.id)) return [];
    if (put?.has(scene.id) && put.get(scene.id) !== link.sceneId) return [];
    const to = ids.get(link.sceneId);
    if (!to && newIds.has(link.sceneId)) there.add(scene.id);
    return to ? [{ ...scene, fromScript: { ...link, sceneId: to } }] : [];
  });
  return {
    moved: moved.length ? moved : null,
    there,
    put: new Map(moved.map(scene => [scene.id, scene.fromScript.sceneId])),
  };
}

/** Kept for the scenes of every script, by `script|scene`: their room pictures, screen sides. */
export type ByScene<T> = Readonly<Record<string, T>>;
/**
 * What was on the new ids already: still `there`, or `replaced` by the scene's own. `before`: what
 * the old and the new ids held, when the edit moved something.
 */
export type KeptOnNewIds<T> = {
  there: ReadonlySet<string>;
  replaced: ByScene<T>;
  before: Readonly<Record<string, T | undefined>>;
};

/**
 * The same for what is kept by scene: every new key worked out from the old ones, so two scenes
 * can change places. `undo`: what the edit found on the new ids stays, and comes back;
 * nothing moves when all of them hold what they did before the edit: another tab put them back.
 */
export function keptMoved<T>(
  kept: ByScene<T> | undefined,
  scriptId: string,
  map: ReadonlyMap<string, string>,
  undo?: KeptOnNewIds<T>
): { moved: Record<string, T> | null; was: KeptOnNewIds<T> } {
  const keys = new Map(
    [...changedIds(map)].map(([was, now]) => [`${scriptId}|${was}`, `${scriptId}|${now}`])
  );
  const were = Object.entries(undo?.before ?? {});
  const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);
  if (were.length && were.every(([key, value]) => same(kept?.[key], value)))
    return { moved: null, was: { there: new Set(), replaced: {}, before: {} } };
  const entries = Object.entries(kept ?? {});
  const moving = new Map(
    entries.flatMap(([key]) =>
      keys.has(key) && !undo?.there.has(key) ? [[key, keys.get(key)!]] : []
    )
  );
  const taken = new Set(moving.values());
  const replaced = entries.filter(([key]) => taken.has(key) && !moving.has(key));
  const newKeys = new Set(keys.values());
  const there = entries.flatMap(([key]) =>
    newKeys.has(key) && !moving.has(key) && !taken.has(key) ? [key] : []
  );
  const back = Object.entries(undo?.replaced ?? {}).filter(([key]) => !taken.has(key));
  const moved =
    moving.size || back.length
      ? Object.fromEntries([
          ...back,
          ...entries
            .filter(([key]) => moving.has(key) || !taken.has(key))
            .map(([key, value]): [string, T] => [moving.get(key) ?? key, value]),
        ])
      : null;
  const before = moved ? [...keys].flat().map(key => [key, kept?.[key]]) : [];
  return {
    moved,
    was: {
      there: new Set(there),
      replaced: Object.fromEntries(replaced),
      before: Object.fromEntries(before),
    },
  };
}

/** Said where such an edit or a new version is refused. */
export const scenesNotToldApart = ({ unsure, shared }: ScenesUnsure) =>
  shared
    ? `Scenes ${unsure.join(', ')} have nearly the same heading and share their planned shots, so it isn’t clear whose they are. Nothing is changed. You can change their words, but not their headings or their order.`
    : `Scenes ${unsure.join(', ')} have the same heading, or would be mixed up with another, and their shots could go to the wrong one. Nothing is changed. Give each a heading of its own first: Edit this scene, one at a time, the last one first. Then try again with those headings.`;
