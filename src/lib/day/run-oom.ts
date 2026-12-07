/**
 * A run's takes that ComfyUI ran out of GPU memory on (the user's decision, 2026-12-06): the LLM
 * is unloaded and the take tried once more — once per take — and the run says how often in What
 * it did. The LLM stays loaded for the whole run (run-hold.ts) and ComfyUI's peak was at the
 * card's limit in nearly every job of the benchmark, so this counts whether that starts to fail.
 * Pure; client and server.
 */

import type { SceneRun } from './scene-run';

/** What a run counted: takes that ran out of memory, and how many of their retries landed. */
export type RunOutOfMemory = {
  takes: number;
  recovered: number;
  /** The takes being tried again now (a still's Scene id, a clip's `clip:` + Scene id). */
  retrying?: string[];
  /**
   * Other models on the LLM server — loaded by hand or by another app, never unloaded by the run
   * — when a retry ran out of memory again: said in What it did and on the take (2026-12-07).
   */
  alsoLoaded?: string[];
};

const ALSO_LOADED_MAX = 10;

/** Said on a take whose retry ran out of memory again with other models loaded. */
export function alsoLoadedNote(models: string[]): string {
  if (!models.length) return '';
  const verb = models.length === 1 ? 'is' : 'are';
  return `out of memory; ${models.join(', ')} ${verb} also loaded and ${verb} taking room`;
}

/** A retry ran out of memory again with these other models loaded: remembered for What it did. */
export function withOomAlsoLoaded(run: SceneRun, models: string[]): SceneRun {
  if (!models.length) return run;
  const now = run.outOfMemory ?? empty;
  const merged = [...new Set([...(now.alsoLoaded ?? []), ...models])].slice(0, ALSO_LOADED_MAX);
  return { ...run, outOfMemory: { ...now, alsoLoaded: merged } };
}

const RETRYING_MAX = 50;

/**
 * ComfyUI's out-of-memory error, from a take's failure text: torch.OutOfMemoryError ("Allocation
 * on device 0 would exceed allowed memory. (out of memory)"), "CUDA out of memory. Tried to
 * allocate …", "HIP out of memory", CUDA_ERROR_OUT_OF_MEMORY. Not other CUDA errors (an illegal
 * memory access is not a full card).
 */
export function isComfyOutOfMemory(message: string | null | undefined): boolean {
  const text = message?.trim();
  if (!text) return false;
  return /out[\s_-]*of[\s_-]*memory|OutOfMemoryError|allocation on device|would exceed allowed memory/i.test(
    text
  );
}

/** A clip's key in `retrying` (a still's is its Scene id). */
export const clipOomKey = (sceneId: string) => `clip:${sceneId}`;

const empty: RunOutOfMemory = { takes: 0, recovered: 0 };

/**
 * A take of the run failed out of memory. `retry`: try it again once (the models the run loaded
 * unloaded first — never one loaded by hand or by another app: run-hold-server.ts);
 * false when this was already its retry — then it fails as any take does. Counted once per take.
 */
export function withOomFailure(run: SceneRun, key: string): { run: SceneRun; retry: boolean } {
  const now = run.outOfMemory ?? empty;
  const retrying = now.retrying ?? [];
  if (retrying.includes(key)) {
    return {
      run: {
        ...run,
        outOfMemory: withRetrying(
          now,
          retrying.filter(k => k !== key)
        ),
      },
      retry: false,
    };
  }
  return {
    run: {
      ...run,
      outOfMemory: withRetrying(
        { ...now, takes: now.takes + 1 },
        [...retrying, key].slice(-RETRYING_MAX)
      ),
    },
    retry: true,
  };
}

/** A take settled (landed, or failed some other way): its retry, if it was one, counted. */
export function withOomSettled(run: SceneRun, key: string, landed: boolean): SceneRun {
  const now = run.outOfMemory;
  if (!now?.retrying?.includes(key)) return run;
  return {
    ...run,
    outOfMemory: withRetrying(
      { ...now, recovered: now.recovered + (landed ? 1 : 0) },
      now.retrying.filter(k => k !== key)
    ),
  };
}

function withRetrying(oom: RunOutOfMemory, retrying: string[]): RunOutOfMemory {
  const { retrying: _old, ...rest } = oom;
  return retrying.length ? { ...rest, retrying } : rest;
}

/** Said in What it did, or '' when no take ran out of memory. */
export function outOfMemoryLine(oom: RunOutOfMemory | undefined): string {
  if (!oom?.takes) return '';
  const takes = `${oom.takes} ${oom.takes === 1 ? 'take' : 'takes'}`;
  const each = oom.takes === 1 ? 'it was' : 'each';
  const line = `Out of memory: ${takes} — the LLM was unloaded and ${each} retried once (${oom.recovered} recovered).`;
  const also = oom.alsoLoaded?.length ? alsoLoadedNote(oom.alsoLoaded) : '';
  return also ? `${line} Still ${also}.` : line;
}

/** As stored: absent on runs before 2026-12-06 and when none ran out of memory. */
export function normalizeRunOutOfMemory(value: unknown): RunOutOfMemory | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const count = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 100_000) : 0;
  const takes = count(raw.takes);
  if (!takes) return undefined;
  const retrying = Array.isArray(raw.retrying)
    ? raw.retrying
        .filter((key): key is string => typeof key === 'string' && Boolean(key.trim()))
        .map(key => key.slice(0, 200))
        .slice(-RETRYING_MAX)
    : [];
  const alsoLoaded = Array.isArray(raw.alsoLoaded)
    ? [
        ...new Set(
          raw.alsoLoaded
            .filter((name): name is string => typeof name === 'string' && Boolean(name.trim()))
            .map(name => name.trim().slice(0, 120))
        ),
      ].slice(0, ALSO_LOADED_MAX)
    : [];
  return {
    takes,
    recovered: Math.min(count(raw.recovered), takes),
    ...(retrying.length ? { retrying } : {}),
    ...(alsoLoaded.length ? { alsoLoaded } : {}),
  };
}
