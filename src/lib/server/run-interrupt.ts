/**
 * A going Scene run's job on ComfyUI, for the Queue page's "Interrupt queue" question (GET
 * /api/comfyui/interrupt): which shot it is ("Shot · ‹name›", as the Queue page labels a Shot's
 * job, queue/job-context.ts — a server run's take reaches the page's Gallery only once it lands)
 * and what the run does next if it is stopped. Read from the server's working copy of each run
 * (sqlite/scene-run-patches.ts), raw: the runs' own types are Play's, which this shared module
 * doesn't import (docs/architecture-boundaries.md). Pure.
 *
 * What the run does is run-loop-server.ts's (checked 2026-12-15):
 * - its take (`current`, or the next shot's queued `ahead`): ComfyUI reports it failed, the run
 *   records the shot failed and pauses ("…’s take failed — the run stopped there"). It never
 *   queues the same shot again by itself; Resume does.
 * - one of a shot's two takes (`secondTakes`, first → second): the other is still waited for and
 *   checked; it stands if it passes; if it failed too or can't be shown, the shot is failed and
 *   the run pauses — never rendered again at once (#382).
 * - its clip (`clipPromptId` on the card's still, or on a take): the clip is marked failed on
 *   its take, said in What it did, and the run goes on to the next shot.
 *
 * A cut from the wide's jobs are in no saved record: the run service names them in memory while
 * it waits (run-utility-jobs.ts). Not marked: the partner's and the lead's Face finish and the
 * marks repair — the take goes on as it landed (or its miss stands), so no run line yet.
 */
import type { InterruptRunNext } from '../comfyui/interrupt-confirm';

type RawRun = {
  state?: unknown;
  current?: { sceneId?: unknown; promptId?: unknown };
  ahead?: { sceneId?: unknown; promptId?: unknown };
};

type RawScene = { id?: unknown; name?: unknown; takes?: Array<{ clipPromptId?: unknown }> };

type RawState = {
  sceneTool?: {
    run?: RawRun;
    scenes?: RawScene[];
    stills?: Array<{ clipPromptId?: unknown }>;
    activeSceneId?: unknown;
  };
  secondTakes?: Record<string, unknown>;
};

export type RunJob = {
  next: InterruptRunNext;
  /** "Shot · ‹name›" (" · clip" for its clip), when its shot has a name. */
  label?: string;
};

const same = (value: unknown, promptId: string) =>
  typeof value === 'string' && value.trim() === promptId;

const LABEL_MAX = 200;

/** The going run's job `promptId` is, and what the run does next if it's stopped; null: none's. */
export function goingRunJob(states: unknown[], promptId: string): RunJob | null {
  const id = promptId.trim();
  if (!id) return null;
  for (const raw of states) {
    if (!raw || typeof raw !== 'object') continue;
    const state = raw as RawState;
    const run = state.sceneTool?.run;
    if (!run || run.state !== 'running') continue;
    const scenes = Array.isArray(state.sceneTool?.scenes) ? state.sceneTool.scenes : [];
    const labelOf = (sceneId: unknown, clip = false): string | undefined => {
      const scene = scenes.find(entry => typeof sceneId === 'string' && entry?.id === sceneId);
      const name = typeof scene?.name === 'string' ? scene.name.trim() : '';
      if (!name) return undefined;
      return ['Shot', name, clip ? 'clip' : null].filter(Boolean).join(' · ').slice(0, LABEL_MAX);
    };
    const job = (next: InterruptRunNext, sceneId: unknown, clip = false): RunJob => {
      const label = labelOf(sceneId, clip);
      return label ? { next, label } : { next };
    };
    // The shot a take of the run's is on: its own (current or ahead), or its pair's first's.
    const sceneOfTake = (takeId: string): unknown =>
      same(run.current?.promptId, takeId)
        ? run.current?.sceneId
        : same(run.ahead?.promptId, takeId)
          ? run.ahead?.sceneId
          : undefined;
    const pairs =
      state.secondTakes && typeof state.secondTakes === 'object' ? state.secondTakes : {};
    for (const [first, second] of Object.entries(pairs)) {
      if (first.trim() === id || same(second, id)) return job('other-take', sceneOfTake(first));
    }
    if (same(run.current?.promptId, id) || same(run.ahead?.promptId, id)) {
      return job('pauses', sceneOfTake(id));
    }
    const stills = Array.isArray(state.sceneTool?.stills) ? state.sceneTool.stills : [];
    // The card's still is the shot being animated (run-loop-server.ts sets it active first).
    if (stills.some(still => same(still?.clipPromptId, id))) {
      return job('next-shot', state.sceneTool?.activeSceneId, true);
    }
    const onTake = scenes.find(
      scene => Array.isArray(scene?.takes) && scene.takes.some(take => same(take?.clipPromptId, id))
    );
    if (onTake) return job('next-shot', onTake.id, true);
  }
  return null;
}
