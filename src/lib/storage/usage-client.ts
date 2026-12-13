'use client';

/**
 * The Storage page's calls (Settings → Storage) and the low-space warning's. Nothing here names
 * an account, a folder or a path: the server decides whose files count from the session.
 */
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
