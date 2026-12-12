'use client';

/**
 * The Storage page's calls (Settings → Storage) and the low-space warning's. Nothing here names
 * an account, a folder or a path: the server decides whose files count from the session.
 */
import type { CachePreview, StorageCacheId, StorageClearJob } from './cache-clear';
import type { LowSpaceCheck, StorageUsageView } from './usage';
import type { StorageScanJob } from './usage-job-server';

export type StorageUsageAnswer = { job: StorageScanJob | null; usage: StorageUsageView | null };

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) {
    throw new Error(body?.error || `The server answered ${response.status}.`);
  }
  return body;
}

/** The last scan as this account may see it, and the scan going on. Never scans. */
export async function fetchStorageUsage(): Promise<StorageUsageAnswer> {
  return readJson<StorageUsageAnswer>(
    await fetch('/api/storage/usage', { cache: 'no-store', credentials: 'same-origin' })
  );
}

/** Start a scan on the server (it carries on if the page closes). */
export async function requestStorageScan(): Promise<StorageScanJob> {
  const { job } = await readJson<{ job: StorageScanJob }>(
    await fetch('/api/storage/usage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action: 'scan' }),
    })
  );
  return job;
}

export type SpaceCheckAnswer = LowSpaceCheck & { disk: 'data' | 'comfy'; label: string };

/** The low-space warning's check (warn only). Null: couldn't ask — nothing is said then. */
export async function checkLowSpace(
  estimateBytes: number,
  purpose: 'run' | 'export'
): Promise<SpaceCheckAnswer[] | null> {
  try {
    const { checks } = await readJson<{ checks: SpaceCheckAnswer[] }>(
      await fetch('/api/storage/space-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ estimateBytes, purpose }),
      })
    );
    return Array.isArray(checks) ? checks : null;
  } catch {
    return null;
  }
}

export type StorageClearAnswer = { job: StorageClearJob | null; canClear: boolean };

/** Whether this account may clear the caches, and the clear going on or the last one. */
export async function fetchStorageClear(): Promise<StorageClearAnswer> {
  return readJson<StorageClearAnswer>(
    await fetch('/api/storage/clear', { cache: 'no-store', credentials: 'same-origin' })
  );
}

async function postClear<T>(body: unknown): Promise<T> {
  return readJson<T>(
    await fetch('/api/storage/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    })
  );
}

/** What a clear would remove now (the sizes shown before the confirm). Removes nothing. */
export async function previewStorageClear(): Promise<CachePreview[]> {
  const { caches } = await postClear<{ caches: CachePreview[] }>({ action: 'preview' });
  return caches;
}

/** Start the clear on the server, after the person confirmed (it picks again when it runs). */
export async function requestStorageClear(caches: StorageCacheId[]): Promise<StorageClearJob> {
  const { job } = await postClear<{ job: StorageClearJob }>({ action: 'clear', caches });
  return job;
}
