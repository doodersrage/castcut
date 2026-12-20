/**
 * ComfyUI jobs a Scene run on this server is waiting on that aren't in its saved record — a cut
 * from the wide (the crop, the detail pass) — so the Queue page's "Interrupt queue" question can
 * name them and say what the run does if one is stopped (GET /api/comfyui/interrupt). Kept in
 * memory only, while the run waits on the job: nothing is stored, and a server restart forgets
 * them (the run, picked up again, queues its cut again). One map per process, on globalThis: the
 * run service and the route are bundled apart.
 */
import type { InterruptRunNext } from '../comfyui/interrupt-confirm';

export type RunUtilityJob = { next: InterruptRunNext; label?: string };

const STORE_KEY = '__castcutRunUtilityJobs';

function store(): Map<string, RunUtilityJob> {
  const holder = globalThis as Record<string, unknown>;
  holder[STORE_KEY] ??= new Map<string, RunUtilityJob>();
  return holder[STORE_KEY] as Map<string, RunUtilityJob>;
}

export function noteRunUtilityJob(promptId: string, job: RunUtilityJob): void {
  const id = promptId.trim();
  if (id) store().set(id, job);
}

export function forgetRunUtilityJob(promptId: string): void {
  store().delete(promptId.trim());
}

export function runUtilityJob(promptId: string): RunUtilityJob | null {
  return store().get(promptId.trim()) ?? null;
}

/**
 * Runs `work`, naming each job it queues (`onQueued`) as the run's `job` while it runs, and
 * forgetting them when it ends — landed, failed or stopped (a throw included).
 */
export async function withNamedRunJobs<T>(
  job: RunUtilityJob,
  work: (onQueued: (promptId: string) => void) => Promise<T>
): Promise<T> {
  const ids: string[] = [];
  try {
    return await work(promptId => {
      ids.push(promptId);
      noteRunUtilityJob(promptId, job);
    });
  } finally {
    ids.forEach(forgetRunUtilityJob);
  }
}
