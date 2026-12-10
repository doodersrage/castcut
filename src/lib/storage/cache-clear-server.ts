/**
 * Settings → Storage → Clear caches, on the server (the rule: storage/cache-clear.ts). Lists and
 * removes only inside the cache folders it is given — the data folder's `film-cache/` and
 * `film-work/`, the temp folder's `prompt-studio-film/`, the thumbnail cache and Cut's render queue
 * (through the queue itself). Nothing else is listed, so nothing else can go. Symlinks are never
 * followed: a link at the top of a folder is left alone, and a cache folder that is itself a link
 * is not cleared.
 *
 * A clear picks again when it runs (never from the preview the page showed): an encode that has
 * started since holds its folder, and its folder stays.
 *
 * Everything comes in through {@link CacheClearDeps}, so tests give folders of their own.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  STORAGE_CACHE_INFO,
  selectPieceCacheFiles,
  selectStaleWork,
  type CacheClearResult,
  type CachePreview,
  type StorageCacheId,
  type WorkEntry,
  type WorkSelection,
} from './cache-clear';

type Amount = { renders: number; bytes: number; files: number };

export type CacheClearDeps = {
  /** The data folder (`film-cache/`, `film-work/` inside it). */
  dataDir: string;
  /** The temp folder's `prompt-studio-film/`. */
  filmTempDir: string;
  /** The thumbnail cache (comfyui/view-cache.ts). */
  viewCache: { measure: () => number; clear: () => { freedBytes: number } };
  /** Cut's render queue; null where the app has none. */
  cutRenders: { pastWeek: () => Promise<Amount>; clearPastWeek: () => Promise<Amount> } | null;
  /** Why work folders and temp files must stay now (a job running); null: nothing runs. */
  busy: () => string | null;
  /** Held by an encode in this server (storage/work-folders-server.ts). */
  isHeld: (dir: string) => boolean;
  now?: () => number;
  minAgeMs?: number;
};

function errorWhy(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EACCES' || code === 'EPERM') return 'no permission';
  if (code === 'ENOTDIR') return 'not a folder';
  return code ? `error ${code}` : 'error';
}

/** The folder's own entries, or null when it isn't there; throws when it can't be read. */
async function topEntries(dir: string): Promise<import('node:fs').Dirent[] | null> {
  let stat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stat = await fs.lstat(/* turbopackIgnore: true */ dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw Object.assign(new Error('a link, not a folder'), { code: 'ELINK' });
  }
  if (!stat.isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
  return fs.readdir(/* turbopackIgnore: true */ dir, { withFileTypes: true });
}

/** Size, file count and newest change time of a folder's contents (links not followed). */
async function measureTree(
  dir: string
): Promise<{ bytes: number; files: number; newestMs: number }> {
  const own = await fs.lstat(/* turbopackIgnore: true */ dir);
  const out = { bytes: 0, files: 0, newestMs: own.mtimeMs };
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(/* turbopackIgnore: true */ dir, { withFileTypes: true });
  } catch {
    // Unreadable inside: read as changed now, so it stays.
    out.newestMs = Number.POSITIVE_INFINITY;
    return out;
  }
  for (const entry of entries) {
    const full = path.join(/* turbopackIgnore: true */ dir, entry.name);
    try {
      if (entry.isDirectory()) {
        const inner = await measureTree(full);
        out.bytes += inner.bytes;
        out.files += inner.files;
        out.newestMs = Math.max(out.newestMs, inner.newestMs);
      } else {
        const stat = await fs.lstat(/* turbopackIgnore: true */ full);
        out.bytes += stat.isFile() ? stat.size : 0;
        out.files += stat.isFile() ? 1 : 0;
        out.newestMs = Math.max(out.newestMs, stat.mtimeMs);
      }
    } catch {
      // Gone between the listing and the look.
    }
  }
  return out;
}

/** The top-level entries of a work folder, each with its size and newest change. */
async function listWork(dir: string, isHeld: (dir: string) => boolean): Promise<WorkEntry[]> {
  const entries = await topEntries(dir);
  if (!entries) return [];
  const out: WorkEntry[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const full = path.join(/* turbopackIgnore: true */ dir, entry.name);
    try {
      const measured = entry.isDirectory()
        ? await measureTree(full)
        : await fs.lstat(/* turbopackIgnore: true */ full).then(stat => ({
            bytes: stat.size,
            files: 1,
            newestMs: stat.mtimeMs,
          }));
      out.push({ name: entry.name, ...measured, held: isHeld(full) });
    } catch {
      // Gone meanwhile.
    }
  }
  return out;
}

async function listPieces(dir: string) {
  const entries = await topEntries(dir);
  if (!entries) return [];
  const out: Array<{ name: string; bytes: number; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const stat = await fs
      .lstat(/* turbopackIgnore: true */ path.join(dir, entry.name))
      .catch(() => null);
    if (stat?.isFile()) out.push({ name: entry.name, bytes: stat.size, mtimeMs: stat.mtimeMs });
  }
  return out;
}

type Plan = {
  id: StorageCacheId;
  clearable: { items: number; bytes: number };
  kept: WorkSelection['kept'];
  unreadable?: string;
  busy?: string;
  /** Remove what was picked; `stayed`: picked, then in use by the time it was reached. */
  run: () => Promise<{
    removed: number;
    freedBytes: number;
    failed: number;
    stayed?: { items: number; bytes: number };
  }>;
};

const nothing = async () => ({ removed: 0, freedBytes: 0, failed: 0 });

function unreadablePlan(id: StorageCacheId, error: unknown): Plan {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return {
    id,
    clearable: { items: 0, bytes: 0 },
    kept: [],
    unreadable: code === 'ELINK' ? 'the folder is a link: not cleared' : errorWhy(error),
    run: nothing,
  };
}

async function removeEach(
  dir: string,
  picked: ReadonlyArray<{ name: string; bytes: number }>,
  stillFree: (full: string) => boolean
) {
  let removed = 0;
  let freedBytes = 0;
  let failed = 0;
  const stayed = { items: 0, bytes: 0 };
  for (const item of picked) {
    const full = path.join(/* turbopackIgnore: true */ dir, item.name);
    // An encode or job that started since the pick: what it may use stays.
    if (!stillFree(full)) {
      stayed.items += 1;
      stayed.bytes += item.bytes;
      continue;
    }
    try {
      const stat = await fs.lstat(/* turbopackIgnore: true */ full);
      if (stat.isSymbolicLink()) continue;
      await fs.rm(/* turbopackIgnore: true */ full, { recursive: true, force: true });
      removed += 1;
      freedBytes += item.bytes;
    } catch {
      failed += 1;
    }
  }
  return { removed, freedBytes, failed, ...(stayed.items ? { stayed } : {}) };
}

async function workPlan(
  id: 'film-work' | 'film-temp',
  dir: string,
  deps: CacheClearDeps,
  now: number
): Promise<Plan> {
  let entries: WorkEntry[];
  try {
    entries = await listWork(dir, deps.isHeld);
  } catch (error) {
    return unreadablePlan(id, error);
  }
  const busy = deps.busy();
  const { selected, kept } = selectStaleWork(entries, { now, minAgeMs: deps.minAgeMs, busy });
  return {
    id,
    clearable: { items: selected.length, bytes: selected.reduce((sum, e) => sum + e.bytes, 0) },
    kept,
    ...(busy !== null ? { busy } : {}),
    run: () => removeEach(dir, selected, full => !deps.isHeld(full) && deps.busy() === null),
  };
}

async function plan(id: StorageCacheId, deps: CacheClearDeps): Promise<Plan> {
  const now = (deps.now ?? Date.now)();
  if (id === 'film-cache') {
    const dir = path.join(/* turbopackIgnore: true */ deps.dataDir, 'film-cache');
    let files: Awaited<ReturnType<typeof listPieces>>;
    try {
      files = await listPieces(dir);
    } catch (error) {
      return unreadablePlan(id, error);
    }
    const { selected, kept } = selectPieceCacheFiles(files, now);
    return {
      id,
      clearable: { items: selected.length, bytes: selected.reduce((sum, f) => sum + f.bytes, 0) },
      kept,
      run: () => removeEach(dir, selected, () => true),
    };
  }
  if (id === 'view-cache') {
    const bytes = deps.viewCache.measure();
    return {
      id,
      clearable: { items: bytes > 0 ? 1 : 0, bytes },
      kept: [],
      run: async () => {
        const { freedBytes } = deps.viewCache.clear();
        return { removed: freedBytes > 0 ? 1 : 0, freedBytes, failed: 0 };
      },
    };
  }
  if (id === 'cut-renders') {
    const queue = deps.cutRenders;
    if (!queue) return { id, clearable: { items: 0, bytes: 0 }, kept: [], run: nothing };
    try {
      const past = await queue.pastWeek();
      return {
        id,
        clearable: { items: past.renders, bytes: past.bytes },
        kept: [],
        run: async () => {
          const done = await queue.clearPastWeek();
          return { removed: done.renders, freedBytes: done.bytes, failed: 0 };
        },
      };
    } catch (error) {
      return unreadablePlan(id, error);
    }
  }
  if (id === 'film-work') {
    return workPlan(
      id,
      path.join(/* turbopackIgnore: true */ deps.dataDir, 'film-work'),
      deps,
      now
    );
  }
  return workPlan(id, deps.filmTempDir, deps, now);
}

function describe(p: Plan): Pick<CachePreview, 'id' | 'label' | 'note'> {
  return { id: p.id, ...STORAGE_CACHE_INFO[p.id] };
}

/** What a clear of each cache would remove now, and what would stay. Removes nothing. */
export async function previewCacheClear(
  ids: readonly StorageCacheId[],
  deps: CacheClearDeps
): Promise<CachePreview[]> {
  const out: CachePreview[] = [];
  for (const id of ids) {
    const p = await plan(id, deps);
    out.push({
      ...describe(p),
      clearable: p.clearable,
      kept: p.kept,
      ...(p.unreadable ? { unreadable: p.unreadable } : {}),
      ...(p.busy ? { busy: p.busy } : {}),
    });
  }
  return out;
}

/** Clear the caches named, each picked again now. */
export async function clearCaches(
  ids: readonly StorageCacheId[],
  deps: CacheClearDeps
): Promise<CacheClearResult[]> {
  const out: CacheClearResult[] = [];
  for (const id of ids) {
    const p = await plan(id, deps);
    const { stayed, ...done } = await p.run();
    const kept = [...p.kept];
    if (stayed) {
      const inUse = kept.find(entry => entry.reason === 'in-use');
      if (inUse) {
        inUse.items += stayed.items;
        inUse.bytes += stayed.bytes;
      } else kept.unshift({ reason: 'in-use', ...stayed });
    }
    out.push({
      id,
      label: STORAGE_CACHE_INFO[id].label,
      ...done,
      kept,
      ...(p.unreadable ? { unreadable: p.unreadable } : {}),
      ...(p.busy ? { busy: p.busy } : {}),
    });
  }
  return out;
}
