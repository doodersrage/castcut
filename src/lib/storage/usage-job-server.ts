/**
 * The Storage page's scan as a server job (App-wide item 2 rule: a long job runs on the server):
 * started by the page's Scan button, it carries on when the page is closed, one at a time. Its
 * result is kept in the data folder (storage-usage/last-scan.json) and read back by the page —
 * the page never scans on load. The job is journaled (sqlite/server-jobs.ts) so one asked about
 * after a restart says it stopped. Read only: the scan deletes nothing.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAuthEnabled, listUsers } from '@/lib/auth/store';
import { installAdministratorId } from '@/lib/comfyui/file-access-server';
import { resolveComfyUiRoot } from '@/lib/comfyui/comfy-asset-paths';
import { resolvePromptDataDir } from '@/lib/prompt/data-paths';
import { allComfyFileOwners } from '@/lib/sqlite/comfy-file-owners';
import { journalServerJob, listServerJobs } from '@/lib/sqlite/server-jobs';
import { scanStorageUsage, type StorageAttribution } from './usage-scan-server';
import type { StorageUsageScan } from './usage';

export type StorageScanJob = {
  id: string;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  /** Files looked at so far. */
  files: number;
  error?: string;
};

const LAST_SCAN_FILE = path.join('storage-usage', 'last-scan.json');

type Held = { job: StorageScanJob; promise: Promise<void> | null };

function held(): { current: Held | null } {
  const flag = globalThis as { __castcutStorageScan?: { current: Held | null } };
  return (flag.__castcutStorageScan ??= { current: null });
}

function lastScanPath(dataDir = resolvePromptDataDir()): string {
  return path.join(/* turbopackIgnore: true */ dataDir, LAST_SCAN_FILE);
}

/** The last finished scan (null: none yet, or unreadable). */
export async function readLastStorageScan(
  dataDir = resolvePromptDataDir()
): Promise<StorageUsageScan | null> {
  try {
    const parsed = JSON.parse(
      await fs.readFile(/* turbopackIgnore: true */ lastScanPath(dataDir), 'utf8')
    ) as StorageUsageScan;
    return parsed && parsed.version === 1 && parsed.owners && parsed.install ? parsed : null;
  } catch {
    return null;
  }
}

async function writeLastScan(scan: StorageUsageScan, dataDir: string): Promise<void> {
  const target = lastScanPath(dataDir);
  await fs.mkdir(/* turbopackIgnore: true */ path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(/* turbopackIgnore: true */ temp, JSON.stringify(scan));
  await fs.rename(/* turbopackIgnore: true */ temp, target);
}

/** The scan going on, or the last one this server knows of (a restart's reads as stopped). */
export function currentStorageScanJob(): StorageScanJob | null {
  const now = held().current;
  if (now) return { ...now.job };
  return listServerJobs<StorageScanJob>('storage-scan')[0] ?? null;
}

/** Who reads the films and Cast (Play), given by the route that starts the scan. */
export type StartStorageScanOptions = {
  attribute?: StorageAttribution;
  /** Tests: a data folder and ComfyUI folder of their own. */
  dataDir?: string;
  comfyRoot?: string | null;
};

/**
 * Start a scan unless one is going on (then that one is returned). Never waits for it: the job
 * runs on in the server.
 */
export function startStorageScan(options: StartStorageScanOptions = {}): StorageScanJob {
  const state = held();
  if (state.current && state.current.job.status === 'running') return { ...state.current.job };
  const job: StorageScanJob = {
    id: randomUUID(),
    status: 'running',
    startedAt: Date.now(),
    files: 0,
  };
  const entry: Held = { job, promise: null };
  state.current = entry;
  journalServerJob('storage-scan', job);
  entry.promise = (async () => {
    try {
      const dataDir = options.dataDir ?? resolvePromptDataDir();
      const resolved =
        options.comfyRoot !== undefined
          ? { root: options.comfyRoot, source: options.comfyRoot ? 'env' : 'none' }
          : resolveComfyUiRoot();
      const authEnabled = isAuthEnabled();
      const ownerKeys = authEnabled
        ? listUsers()
            .filter(user => user.enabled)
            .map(user => user.id)
        : [''];
      if (authEnabled) ownerKeys.push('');
      let fileOwners = new Map<string, string[]>();
      try {
        fileOwners = allComfyFileOwners();
      } catch (error) {
        console.warn('[storage-usage] owner records not read:', error);
      }
      const scan = await scanStorageUsage({
        dataDir,
        comfy: { root: resolved.root },
        tempDirs: [
          {
            id: 'film-temp',
            label: 'Film encode scratch (temp)',
            dir: path.join(os.tmpdir(), 'prompt-studio-film'),
          },
          {
            id: 'view-cache-temp',
            label: 'Thumbnail cache (temp)',
            dir: path.join(os.tmpdir(), 'comfyui-prompt-studio-view-cache'),
          },
        ],
        authEnabled,
        ownerKeys,
        adminId: authEnabled ? installAdministratorId() : null,
        fileOwners,
        attribute: options.attribute,
        onProgress: async files => {
          job.files = files;
          // Let the server answer other requests while a large folder is walked.
          await new Promise(resolve => setImmediate(resolve));
        },
      });
      await writeLastScan(scan, dataDir);
      job.status = 'done';
      job.finishedAt = Date.now();
    } catch (error) {
      job.status = 'error';
      job.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      job.finishedAt = Date.now();
      console.warn('[storage-usage] scan failed:', error);
    } finally {
      journalServerJob('storage-scan', job);
      if (state.current === entry) state.current = { job, promise: null };
    }
  })();
  return { ...job };
}

/** Tests: wait for the scan going on. */
export async function storageScanSettled(): Promise<void> {
  await held().current?.promise;
}

/** Tests: forget the job held in memory. */
export function resetStorageScanForTest(): void {
  held().current = null;
}
