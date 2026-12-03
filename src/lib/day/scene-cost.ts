/**
 * What a script will cost to render (Script brief item 5, 2026-12-03): each scene's master and the
 * shots cut from it marked, a time per scene and for the script — the stills, the cuts from a
 * master with their detail passes, the clips — and "Fit to a time budget": the nice-to-have shots
 * to leave out, scene by scene, for you to accept. Never a must-have, never a scene's master.
 *
 * Masters are what runs shoot from today (Short item 5, decided 2026-12-03): a covered moment's
 * wide — a scene with a `cover` shot — and its other shots cut from it, on a Final run. A scene
 * written on Script, with no covered shot, has no master: each of its shots renders on its own.
 * Pure: the page gives the times this machine takes (queue history).
 */
import { MASTER_CUT_SECONDS_GUESS } from './scene-run';
import { shotsForScene, type PlannedShot } from './script-shots';

export type SceneMasterMarks = {
  /** The master shot (a covered scene's first full shot). */
  master: string;
  /** The shots cut from it. */
  cuts: Set<string>;
};

/**
 * Each covered scene's master and the shots cut from it, by scene id (as coveredMasterCuts reads
 * them, before any Shot is made): the first full shot, and the others — a moment's own card
 * (its Scene a card, `isCard`) is never cut.
 */
export function scriptMasterMarks(
  shots: readonly PlannedShot[] | undefined,
  isCard: (shot: PlannedShot) => boolean = () => false
): Map<string, SceneMasterMarks> {
  const out = new Map<string, SceneMasterMarks>();
  const covered = [...new Set((shots ?? []).filter(shot => shot.cover).map(shot => shot.sceneId))];
  for (const sceneId of covered) {
    const list = shotsForScene(shots, sceneId);
    const wide = list.find(shot => shot.framing === 'full');
    if (!wide) continue;
    out.set(sceneId, {
      master: wide.id,
      cuts: new Set(list.filter(shot => shot !== wide && !isCard(shot)).map(shot => shot.id)),
    });
  }
  return out;
}

export type CostAnimate = 'none' | 'lines' | 'all';

export type ShotCost = {
  shotId: string;
  kind: 'still' | 'cut';
  /** Rendering it: a still, or a cut and its detail pass. */
  pictureSec: number;
  /** Animating it (0 when it isn't). */
  clipSec: number;
};

export type SceneCost = {
  sceneId: string;
  stills: number;
  cuts: number;
  clips: number;
  /** Shots done already (a kept take): nothing to render. */
  done: number;
  seconds: number;
  shots: ShotCost[];
};

/**
 * The time each scene's shots still take: a still each (stillSec), a cut and its detail pass for
 * a shot cut from its master (MASTER_CUT_SECONDS_GUESS), a clip each that is animated (the shots
 * with a line, or every shot — clipSec for its engine). A shot with a kept take costs nothing.
 */
export function scriptCost(input: {
  sceneIds: readonly string[];
  shots: readonly PlannedShot[] | undefined;
  masters: ReadonlyMap<string, SceneMasterMarks>;
  /** Shots done: their Shot has a kept take. */
  done: (shot: PlannedShot) => boolean;
  stillSec: number;
  clipSec: (shot: PlannedShot) => number;
  animate: CostAnimate;
}): { scenes: SceneCost[]; seconds: number } {
  const scenes = input.sceneIds.map((sceneId): SceneCost => {
    const marks = input.masters.get(sceneId);
    const costs: ShotCost[] = [];
    let done = 0;
    for (const shot of shotsForScene(input.shots, sceneId)) {
      if (input.done(shot)) {
        done += 1;
        continue;
      }
      const cut = Boolean(marks?.cuts.has(shot.id));
      const animated = input.animate === 'all' || (input.animate === 'lines' && Boolean(shot.line));
      costs.push({
        shotId: shot.id,
        kind: cut ? 'cut' : 'still',
        pictureSec: cut ? MASTER_CUT_SECONDS_GUESS : Math.max(5, input.stillSec),
        clipSec: animated ? Math.max(0, input.clipSec(shot)) : 0,
      });
    }
    return {
      sceneId,
      stills: costs.filter(cost => cost.kind === 'still').length,
      cuts: costs.filter(cost => cost.kind === 'cut').length,
      clips: costs.filter(cost => cost.clipSec > 0).length,
      done,
      seconds: Math.round(costs.reduce((sum, cost) => sum + cost.pictureSec + cost.clipSec, 0)),
      shots: costs,
    };
  });
  return { scenes, seconds: scenes.reduce((sum, scene) => sum + scene.seconds, 0) };
}

export type BudgetProposal = {
  /** The shots to leave out, by scene, in script order. */
  drop: Array<{ sceneId: string; shotIds: string[]; savedSec: number }>;
  savedSec: number;
  /** The time left after them. */
  seconds: number;
  /** Whether it fits now. */
  fits: boolean;
  /** Nice-to-have shots there are to leave out at all (0: mark some to fit). */
  candidates: number;
};

/**
 * Fit to a time budget: leave out nice-to-have shots not made yet — never a must-have, a shot with
 * no priority said, a master, or one done — from the scene that costs most first, one shot at a
 * time (the dearest first), until the script fits. What it proposes, not what it does.
 */
export function fitToBudget(input: {
  cost: { scenes: readonly SceneCost[]; seconds: number };
  shots: readonly PlannedShot[] | undefined;
  masters: ReadonlyMap<string, SceneMasterMarks>;
  budgetSec: number;
}): BudgetProposal {
  const byId = new Map((input.shots ?? []).map(shot => [shot.id, shot]));
  const masterIds = new Set([...input.masters.values()].map(marks => marks.master));
  const left = new Map(input.cost.scenes.map(scene => [scene.sceneId, scene.seconds]));
  const pool = input.cost.scenes.flatMap(scene =>
    scene.shots
      .filter(cost => {
        const shot = byId.get(cost.shotId);
        return shot?.priority === 'nice' && !shot.madeSceneId && !masterIds.has(shot.id);
      })
      .map(cost => ({ sceneId: scene.sceneId, cost }))
  );
  let seconds = input.cost.seconds;
  const dropped = new Map<string, { shotIds: string[]; savedSec: number }>();
  const remaining = [...pool];
  while (seconds > input.budgetSec && remaining.length) {
    // The scene costing most now, its dearest nice-to-have shot.
    remaining.sort(
      (a, b) =>
        (left.get(b.sceneId) ?? 0) - (left.get(a.sceneId) ?? 0) ||
        b.cost.pictureSec + b.cost.clipSec - (a.cost.pictureSec + a.cost.clipSec)
    );
    const next = remaining.shift()!;
    const saved = next.cost.pictureSec + next.cost.clipSec;
    seconds -= saved;
    left.set(next.sceneId, (left.get(next.sceneId) ?? 0) - saved);
    const entry = dropped.get(next.sceneId) ?? { shotIds: [], savedSec: 0 };
    entry.shotIds.push(next.cost.shotId);
    entry.savedSec += saved;
    dropped.set(next.sceneId, entry);
  }
  const order = input.cost.scenes.map(scene => scene.sceneId);
  const drop = order
    .filter(sceneId => dropped.has(sceneId))
    .map(sceneId => ({ sceneId, ...dropped.get(sceneId)! }));
  return {
    drop,
    savedSec: Math.round(input.cost.seconds - seconds),
    seconds: Math.round(seconds),
    fits: seconds <= input.budgetSec,
    candidates: pool.length,
  };
}

/** "about 1 h 20 min", "about 12 min", "under a minute". */
export function costClock(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `about ${hours} h${rest ? ` ${rest} min` : ''}`;
}
