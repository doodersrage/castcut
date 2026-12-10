/**
 * Settings → Storage → Clear caches as a server job (App-wide item 2 rule): started after the
 * person confirms the sizes, it carries on when the page closes, one at a time, and is journaled
 * (sqlite/server-jobs.ts) so one asked about after a restart says it stopped. What it may remove:
 * storage/cache-clear.ts.
 */
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runningClipJob } from '@/lib/clip/clip-jobs-server';
import { clearViewDiskCache, measureViewDiskCache } from '@/lib/comfyui/view-cache';
import { resolvePromptDataDir } from '@/lib/prompt/data-paths';
import { activeServerJobKinds, journalServerJob, listServerJobs } from '@/lib/sqlite/server-jobs';
import { filmAssembleBusy } from '@/lib/video/assemble-jobs';
import type { StorageCacheId, StorageClearJob } from './cache-clear';
import { clearCaches, type CacheClearDeps } from './cache-clear-server';
import { heldWorkFolders, isWorkFolderHeld } from './work-folders-server';

/**
 * Why work folders and temp files must stay now: an encode holding a folder, a film encode or a
 * clip job running, or any other long job recorded as running in this server. "Couldn't check"
 * keeps them too.
 */
export function workFoldersBusy(): string | null {
  if (heldWorkFolders().length > 0 || filmAssembleBusy()) return 'a film encode is running';
  if (runningClipJob()) return 'a clip job is running';
  const kinds = activeServerJobKinds(['storage-scan', 'storage-clear']);
  if (kinds === null) return 'couldn’t check whether a job is running';
  if (kinds.length > 0) return 'a job is running';
  return null;
}

/** Cut's render queue, which is Play's: the route that starts a clear gives it. */
export type CutRendersForClear = CacheClearDeps['cutRenders'];

export function defaultCacheClearDeps(cutRenders: CutRendersForClear): CacheClearDeps {
  return {
    dataDir: resolvePromptDataDir(),
    filmTempDir: path.join(/* turbopackIgnore: true */ os.tmpdir(), 'prompt-studio-film'),
    viewCache: { measure: measureViewDiskCache, clear: clearViewDiskCache },
    cutRenders,
    busy: workFoldersBusy,
    isHeld: isWorkFolderHeld,
  };
}

type Held = { job: StorageClearJob; promise: Promise<void> | null };

function held(): { current: Held | null } {
  const flag = globalThis as { __castcutStorageClear?: { current: Held | null } };
  return (flag.__castcutStorageClear ??= { current: null });
}

/** The clear going on, or the last one this server knows of (a restart's reads as stopped). */
export function currentStorageClearJob(): StorageClearJob | null {
  const now = held().current;
  if (now) return { ...now.job };
  return listServerJobs<StorageClearJob>('storage-clear')[0] ?? null;
}

/** Start a clear unless one is going on (then that one is returned). Never waits for it. */
export function startStorageClear(
  ids: readonly StorageCacheId[],
  deps: CacheClearDeps
): StorageClearJob {
  const state = held();
  if (state.current && state.current.job.status === 'running') return { ...state.current.job };
  const job: StorageClearJob = {
    id: randomUUID(),
    status: 'running',
    startedAt: Date.now(),
    caches: [...ids],
  };
  const entry: Held = { job, promise: null };
  state.current = entry;
  journalServerJob('storage-clear', job);
  entry.promise = (async () => {
    try {
      job.results = await clearCaches(ids, deps);
      job.status = 'done';
    } catch (error) {
      job.status = 'error';
      job.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      console.warn('[storage-clear] failed:', error);
    } finally {
      job.finishedAt = Date.now();
      journalServerJob('storage-clear', job);
      if (state.current === entry) state.current = { job, promise: null };
    }
  })();
  return { ...job };
}

/** Tests: wait for the clear going on. */
export async function storageClearSettled(): Promise<void> {
  await held().current?.promise;
}

/** Tests: forget the job held in memory. */
export function resetStorageClearForTest(): void {
  held().current = null;
}
