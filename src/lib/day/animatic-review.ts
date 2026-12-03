/**
 * Short's review before animating: once a short's stills are kept, the talking animatic (Cut,
 * the lines read on the stills) is the next step, then the moments to animate are picked — with
 * how long animating takes. Pure.
 */
import { isH3Model } from '../engine/h3-renderer';
import { isLtx25Model } from '../video/ltx25-renderer';
import { episodeAnimates } from './episode-run';
import type { DaySlot } from './planner';
import type { SavedScene } from './scenes';

/** One shot of the short as the review sees it. */
export type AnimaticShot = {
  sceneId: string;
  /** Its moment on the board. */
  slotId: string;
  label: string;
  /** It has a line (a talking clip). */
  line: boolean;
  kept: boolean;
  clip: boolean;
};

/** The short's shots, in the board's order (several to a moment, in the order they were made). */
export function shortAnimaticShots(
  scenes: readonly SavedScene[],
  scriptId: string,
  slots: readonly Pick<DaySlot, 'id' | 'label'>[]
): AnimaticShot[] {
  const order = new Map<string, number>(slots.map((slot, index) => [slot.id, index]));
  return scenes
    .filter(scene => scene.fromScript?.scriptId === scriptId && !scene.slot.placeOnly)
    .map(scene => {
      const kept = scene.takes.find(take => take.id === scene.keptTakeId);
      const slotId = scene.fromDaySlot ?? '';
      return {
        sceneId: scene.id,
        slotId,
        label: slots.find(slot => slot.id === slotId)?.label || scene.name,
        line: episodeAnimates({ animate: true, animateOnly: 'lines' }, scene.slot),
        kept: Boolean(kept),
        clip: Boolean(kept?.clipUrl),
        createdAt: scene.createdAt,
      };
    })
    .sort(
      (a, b) =>
        (order.get(a.slotId) ?? 99) - (order.get(b.slotId) ?? 99) || a.createdAt - b.createdAt
    )
    .map(({ createdAt: _at, ...shot }) => shot);
}

/** Every shot has its kept still, and at least one still needs its clip. */
export function animaticReady(shots: readonly AnimaticShot[]): boolean {
  return shots.length > 0 && shots.every(shot => shot.kept) && shots.some(shot => !shot.clip);
}

export type AnimateEstimate = {
  lines: { count: number; sec: number };
  all: { count: number; sec: number };
};

/** How long animating takes: the shots with a line, or every shot — those with no clip yet. */
export function animateEstimate(
  shots: readonly AnimaticShot[],
  secondsFor: (shot: AnimaticShot) => number
): AnimateEstimate {
  const todo = shots.filter(shot => shot.kept && !shot.clip);
  const sum = (list: readonly AnimaticShot[]) =>
    Math.round(list.reduce((total, shot) => total + secondsFor(shot), 0));
  const lines = todo.filter(shot => shot.line);
  return {
    lines: { count: lines.length, sec: sum(lines) },
    all: { count: todo.length, sec: sum(todo) },
  };
}

/** The Scenes to animate: kept, no clip yet, and their moment not left as stills. */
export function chosenAnimateScenes(
  shots: readonly AnimaticShot[],
  stillsOnly: ReadonlySet<string>
): string[] {
  return shots
    .filter(shot => shot.kept && !shot.clip && !stillsOnly.has(shot.slotId))
    .map(shot => shot.sceneId);
}

/** A clip's typical time on an engine before one has rendered here (seconds; rough). */
export const CLIP_SECONDS_GUESS: Record<'h3' | 'ltx' | 'wan', number> = {
  h3: 150,
  ltx: 120,
  wan: 180,
};

/**
 * A clip's time on `engine`: the median of the last clips it finished on this machine, else
 * CLIP_SECONDS_GUESS for its family. Rough on purpose — "about 12 min", not a promise.
 */
export function clipSecondsOn(
  engine: string,
  finished: ReadonlyArray<{
    model?: string;
    status?: string;
    renderDurationMs?: number;
    completedAt?: number;
  }>
): number {
  const times = finished
    .filter(
      entry =>
        entry.model === engine && entry.status === 'completed' && (entry.renderDurationMs ?? 0) > 0
    )
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
    .slice(0, 12)
    .map(entry => entry.renderDurationMs! / 1000)
    .sort((a, b) => a - b);
  if (times.length) return times[Math.floor(times.length / 2)]!;
  if (isH3Model(engine)) return CLIP_SECONDS_GUESS.h3;
  if (isLtx25Model(engine)) return CLIP_SECONDS_GUESS.ltx;
  return CLIP_SECONDS_GUESS.wan;
}
