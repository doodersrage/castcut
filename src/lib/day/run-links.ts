/**
 * The run on Script (Script brief item 6, 2026-12-03): every run renders on the server, so its
 * panel lives on Script, and Shot shows only its own shot's place in it, with a link back. These
 * say where things are: a shot's status in the run, the next shot to check, the run's place on
 * Script, and a run from before (rendering in a browser tab) that has to finish there. Pure.
 */
import type { SceneRun } from './scene-run';

/** Script with the run's script open, at its run panel. */
export function runScriptHref(
  run: Pick<SceneRun, 'scriptId' | 'castId'>,
  castId?: string | null
): string {
  const params = new URLSearchParams();
  const cast = castId?.trim() || run.castId;
  if (cast) params.set('character', cast);
  if (run.scriptId) params.set('script', run.scriptId);
  const query = params.toString();
  return `/script${query ? `?${query}` : ''}#run`;
}

/** A run from before every run went to the server, rendering now in a browser tab (on Shot). */
export function runRendersInTab(
  run: Pick<SceneRun, 'state' | 'onServer'> | null | undefined
): boolean {
  return Boolean(run && run.state === 'running' && !run.onServer);
}

/** A run that is going, paused or ready: one the open script shows (or points to). */
export function runIsOpen(run: Pick<SceneRun, 'state'> | null | undefined): boolean {
  return Boolean(
    run && (run.state === 'running' || run.state === 'paused' || run.state === 'prepared')
  );
}

export type ShotRunStatus = {
  /** "Rendering now", "To check — …", "Done in the run", … */
  text: string;
  /** The run flagged it: it is on To check. */
  toCheck: boolean;
};

/** Where one shot (its Scene) is in the run; null when the run doesn't have it. */
export function shotRunStatus(
  run: Pick<SceneRun, 'items' | 'current' | 'outcomes' | 'flagged' | 'state'> | null | undefined,
  sceneId: string | null | undefined
): ShotRunStatus | null {
  if (!run || !sceneId) return null;
  if (!run.items.some(item => item.sceneId === sceneId && item.include)) return null;
  const flag = run.flagged?.[sceneId];
  if (flag) return { text: `To check — ${flag}`, toCheck: true };
  if (run.current?.sceneId === sceneId && run.state === 'running')
    return { text: 'Rendering now in the run', toCheck: false };
  const outcome = run.outcomes?.[sceneId];
  if (outcome === 'landed') return { text: 'Done in the run', toCheck: false };
  if (outcome === 'failed') return { text: 'Failed in the run', toCheck: false };
  if (outcome) return { text: 'Skipped by the run', toCheck: false };
  if (run.state === 'running') return { text: 'Waiting its turn in the run', toCheck: false };
  if (run.state === 'paused') return { text: 'In the run (paused)', toCheck: false };
  if (run.state === 'prepared') return { text: 'In the prepared run', toCheck: false };
  return { text: 'Not reached by the run', toCheck: false };
}

/**
 * The next shot to check after this one, in the run's order (round to the start); null when this
 * is the only one, or none are left.
 */
export function nextToCheck(
  run: Pick<SceneRun, 'items' | 'flagged'> | null | undefined,
  sceneId: string | null | undefined
): string | null {
  if (!run?.flagged) return null;
  const order = run.items.map(item => item.sceneId).filter(id => run.flagged?.[id]);
  if (!order.length) return null;
  const at = sceneId ? order.indexOf(sceneId) : -1;
  const next = order[(at + 1) % order.length];
  return next && next !== sceneId ? next : null;
}
