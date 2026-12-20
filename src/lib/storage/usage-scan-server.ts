/**
 * The Storage page's scan (storage/usage.ts): the size of each kind of file, free space on the
 * data folder's disk and on ComfyUI's, and each account's files by film and by Cast member. Read
 * only: it lists and stats, never opens, moves or deletes a file. Symlinks are not followed.
 *
 * ComfyUI's folders are read from the local disk when ComfyUI's folder is set on this server
 * (COMFYUI_ROOT, the Switching ComfyUI assistant, or the install found on this machine). The
 * Castcut node pack has no size listing, so a ComfyUI on another machine or in a Docker volume
 * reads "couldn't read", never 0 B.
 *
 * A ComfyUI file is an account's when the owner record says so (sqlite/comfy-file-owners.ts);
 * a film or Cast member counts a file it names only when the owner rule would serve it to that
 * account (comfyFileAllowed) — writing another account's file name into your data doesn't make
 * it count. The Gallery's copies are an account's by their folder (gallery-media/<account>/).
 *
 * Everything the scan needs comes in through {@link StorageScanInput}, so tests give a folder
 * tree and owner records of their own.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { comfyFileAllowed, type ComfyRequester } from '@/lib/comfyui/file-access-server';
import {
  COMFY_OWNER_ADMIN,
  COMFY_OWNER_SHARED,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import {
  addSizes,
  EMPTY_SIZE,
  type StorageComfySource,
  type StorageDisk,
  type StorageKind,
  type StorageKindGroup,
  type StorageOwnerUsage,
  type StorageSize,
  type StorageUsageGroup,
  type StorageUsageScan,
} from './usage';

/** The files one film or Cast member names, from an account's saved data. */
export type StorageGroupRefs = {
  id: string;
  name: string;
  /** ComfyUI files it names. */
  comfy: ComfyFileRef[];
  /** Gallery entry ids whose kept copy it uses (gallery-media/<account>/<id>/). */
  copies: string[];
};

/** Films and Cast members of one account (Play registers who reads them: film/storage-usage-server.ts). */
export type StorageAttribution = (ownerKey: string) => {
  films: StorageGroupRefs[];
  casts: StorageGroupRefs[];
};

export type StorageScanInput = {
  dataDir: string;
  /** ComfyUI's folder on this disk, and why there is none. */
  comfy: { root: string | null; missingWhy?: string };
  /** Temp folders outside the data folder (encode scratch, the thumbnail cache). */
  tempDirs: Array<{ id: string; label: string; dir: string }>;
  authEnabled: boolean;
  /** Accounts to report: user ids with sign-in on, '' with it off. */
  ownerKeys: string[];
  /** The install's administrator (owns untraced files under the owner rule); null: none. */
  adminId: string | null;
  /** Owners on record, by file key (sqlite/comfy-file-owners.ts allComfyFileOwners). */
  fileOwners: Map<string, string[]>;
  attribute?: StorageAttribution;
  now?: () => number;
  /** Yield now and then on a large folder (the server keeps answering). */
  onProgress?: (files: number) => void | Promise<void>;
};

/* ----------------------------------------- walking ----------------------------------------- */

type Walked = { bytes: number; files: number; skipped: number };

function errorWhy(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EACCES' || code === 'EPERM') return 'no permission';
  if (code === 'ENOENT') return 'not found';
  if (code === 'ENOTDIR') return 'not a folder';
  return code ? `error ${code}` : 'error';
}

/**
 * Every file under `dir` (symlinks not followed), each passed to `onFile` with its folder
 * relative to `dir`. Throws only when `dir` itself can't be read; folders inside it that can't be
 * read are counted in `skipped`.
 */
async function walk(
  dir: string,
  onFile: ((relDir: string, name: string, bytes: number) => void) | null,
  progress: { files: number; tick?: (files: number) => void | Promise<void> },
  relDir = ''
): Promise<Walked> {
  const out: Walked = { bytes: 0, files: 0, skipped: 0 };
  const handle = await fs.opendir(/* turbopackIgnore: true */ dir);
  for await (const entry of handle) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      try {
        const inner = await walk(
          full,
          onFile,
          progress,
          relDir ? `${relDir}/${entry.name}` : entry.name
        );
        out.bytes += inner.bytes;
        out.files += inner.files;
        out.skipped += inner.skipped;
      } catch {
        out.skipped += 1;
      }
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const stat = await fs.lstat(/* turbopackIgnore: true */ full);
      out.bytes += stat.size;
      out.files += 1;
      onFile?.(relDir, entry.name, stat.size);
    } catch {
      // gone between the listing and the stat
    }
    progress.files += 1;
    if (progress.tick && progress.files % 2000 === 0) await progress.tick(progress.files);
  }
  return out;
}

function sizeOf(walked: Walked): StorageSize {
  return {
    bytes: walked.bytes,
    files: walked.files,
    ...(walked.skipped ? { skipped: walked.skipped } : {}),
  };
}

/** A folder's size: absent (a true 0) when it isn't there, "couldn't read" when it can't be read. */
async function folderSize(
  dir: string,
  progress: { files: number; tick?: (files: number) => void | Promise<void> },
  onFile: ((relDir: string, name: string, bytes: number) => void) | null = null,
  missing: 'absent' | 'unreadable' = 'absent'
): Promise<StorageSize> {
  try {
    return sizeOf(await walk(dir, onFile, progress));
  } catch (error) {
    const why = errorWhy(error);
    if (why === 'not found' && missing === 'absent') return { bytes: 0, files: 0, absent: true };
    return { unreadable: why };
  }
}

async function diskOf(id: StorageDisk['id'], label: string, dir: string | null, why?: string) {
  const disk: StorageDisk = { id, label, freeBytes: null, totalBytes: null };
  if (!dir) return { ...disk, unreadable: why ?? 'not on this server' };
  try {
    const stats = await fs.statfs(/* turbopackIgnore: true */ dir);
    return {
      ...disk,
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
      totalBytes: Number(stats.blocks) * Number(stats.bsize),
    };
  } catch (error) {
    return { ...disk, unreadable: errorWhy(error) };
  }
}

/* ------------------------------------ the data folder ------------------------------------- */

/** The data folder's top-level entries, by kind. Anything else is "Other", never dropped. */
const DATA_KINDS: Array<{ id: string; label: string; group: StorageKindGroup; names: string[] }> = [
  {
    id: 'gallery-media',
    label: 'Gallery copies of renders',
    group: 'data',
    names: ['gallery-media'],
  },
  {
    id: 'database',
    label: 'Database (studio.sqlite)',
    group: 'data',
    names: ['studio.sqlite', 'studio.sqlite-wal', 'studio.sqlite-shm'],
  },
  { id: 'film-output', label: 'Finished films', group: 'data', names: ['film-output'] },
  {
    id: 'cut-renders',
    label: 'Cut room renders (kept a week)',
    group: 'data',
    names: ['cut-renders'],
  },
  { id: 'comfy-inputs', label: 'Copies of ComfyUI inputs', group: 'data', names: ['comfy-inputs'] },
  { id: 'backups', label: 'Backups', group: 'data', names: ['backups'] },
  { id: 'users', label: 'Account folders (scheduled exports)', group: 'data', names: ['users'] },
  {
    id: 'lora',
    label: 'LoRA training (datasets and results)',
    group: 'data',
    names: ['lora-datasets', 'lora-output'],
  },
  { id: 'film-cache', label: 'Long-film piece cache', group: 'temp', names: ['film-cache'] },
  { id: 'film-work', label: 'Film encode work folders', group: 'temp', names: ['film-work'] },
  { id: 'view-cache', label: 'Thumbnail cache', group: 'temp', names: ['comfy-view-cache'] },
  {
    id: 'archive-jobs',
    label: 'Archive & purge jobs',
    group: 'temp',
    names: ['gallery-archive-jobs'],
  },
  {
    id: 'engines',
    label: 'Installed engines and models',
    group: 'installs',
    names: ['llm', 'voice-engine', 'diffusers-engine', 'models'],
  },
];

const SAFE_OWNER_DIR = /^[A-Za-z0-9._-]{1,128}$/;

/** The Gallery copy folder of an account ('' → _global, as media-cleanup-server.ts names it). */
export function galleryMediaDirName(ownerKey: string): string {
  const raw = ownerKey.trim() || '_global';
  return SAFE_OWNER_DIR.test(raw) && raw !== '.' && raw !== '..' ? raw : '_global';
}

/* ---------------------------------------- the scan ---------------------------------------- */

type ComfyFile = { bytes: number; owners: string[] };

function comfyHow(input: StorageScanInput['comfy']): StorageComfySource {
  if (input.root) {
    return {
      via: 'disk',
      how: 'Read from ComfyUI’s folder on this server’s disk (the Castcut node pack has no size listing yet).',
      root: input.root,
    };
  }
  return {
    via: 'none',
    how:
      input.missingWhy ??
      'Couldn’t read: ComfyUI’s folder isn’t on this server (set COMFYUI_ROOT when it is), and the Castcut node pack has no size listing yet.',
  };
}

function requesterOf(ownerKey: string, authEnabled: boolean): ComfyRequester {
  return authEnabled && ownerKey ? { kind: 'user', id: ownerKey } : { kind: 'local' };
}

export async function scanStorageUsage(input: StorageScanInput): Promise<StorageUsageScan> {
  const now = input.now ?? Date.now;
  const startedAt = now();
  const progress = { files: 0, tick: input.onProgress };
  let comfySource = comfyHow(input.comfy);

  // ComfyUI's folders: every output and input file with its owners on record.
  const comfyFiles = new Map<string, ComfyFile>();
  const record = (type: string) => (relDir: string, name: string, bytes: number) => {
    const key = adultFileKey({ filename: name, subfolder: relDir, type });
    if (!key) return;
    comfyFiles.set(key, { bytes, owners: input.fileOwners.get(key) ?? [] });
  };
  const comfyKinds: StorageKind[] = [];
  let comfyReadable = comfySource.via === 'disk';
  if (input.comfy.root) {
    const root = input.comfy.root;
    try {
      const stat = await fs.stat(/* turbopackIgnore: true */ root);
      if (!stat.isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
    } catch (error) {
      comfyReadable = false;
      comfySource = {
        via: 'none',
        how: `Couldn’t read ComfyUI’s folder from this server (${errorWhy(error)}): a ComfyUI on another machine or in a Docker volume? The Castcut node pack has no size listing yet.`,
        root,
      };
    }
    for (const [id, label, type] of [
      ['comfy-output', 'ComfyUI output (renders)', 'output'],
      ['comfy-input', 'ComfyUI input (uploaded pictures)', 'input'],
      ['comfy-temp', 'ComfyUI temp (previews)', null],
    ] as const) {
      const size = comfyReadable
        ? await folderSize(
            path.join(root, type ?? 'temp'),
            progress,
            type ? record(type) : null,
            type === 'output' ? 'unreadable' : 'absent'
          )
        : ({ unreadable: comfySource.how } as StorageSize);
      comfyKinds.push({ id, label, group: 'comfy', size });
    }
    // An output folder that can't be read: no account's ComfyUI totals are known.
    const output = comfyKinds[0]!.size;
    if (comfyReadable && !('bytes' in output)) {
      comfyReadable = false;
      comfySource = {
        via: 'none',
        how: `Couldn’t read ComfyUI’s output folder (${output.unreadable}).`,
        root,
      };
    }
  } else {
    for (const [id, label] of [
      ['comfy-output', 'ComfyUI output (renders)'],
      ['comfy-input', 'ComfyUI input (uploaded pictures)'],
      ['comfy-temp', 'ComfyUI temp (previews)'],
    ] as const) {
      comfyKinds.push({ id, label, group: 'comfy', size: { unreadable: comfySource.how } });
    }
  }
  const comfyUnreadable: StorageSize | null = comfyReadable
    ? null
    : { unreadable: comfySource.how };

  // The data folder, top level by kind; the Gallery's copies also by account and entry.
  const copies = new Map<string, Map<string, number>>();
  const dataKinds = new Map<string, StorageSize>();
  let other: StorageSize = EMPTY_SIZE;
  let dataReadable = true;
  let topLevel: string[] = [];
  try {
    topLevel = (await fs.readdir(/* turbopackIgnore: true */ input.dataDir)).sort();
  } catch (error) {
    if (errorWhy(error) !== 'not found') dataReadable = false;
  }
  const byName = new Map<string, string>();
  for (const kind of DATA_KINDS) for (const name of kind.names) byName.set(name, kind.id);
  for (const name of topLevel) {
    const full = path.join(input.dataDir, name);
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(/* turbopackIgnore: true */ full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    let size: StorageSize;
    if (stat.isDirectory()) {
      const onFile =
        name === 'gallery-media'
          ? (relDir: string, _file: string, bytes: number) => {
              const [owner, entry] = relDir.split('/');
              if (!owner) return;
              const byEntry = copies.get(owner) ?? new Map<string, number>();
              copies.set(owner, byEntry);
              const id = entry ?? '';
              byEntry.set(id, (byEntry.get(id) ?? 0) + bytes);
            }
          : null;
      size = await folderSize(full, progress, onFile);
    } else {
      size = { bytes: stat.size, files: 1 };
    }
    const kindId = byName.get(name);
    if (kindId) {
      const before = dataKinds.get(kindId);
      dataKinds.set(kindId, before ? addSizes(before, size) : size);
    } else {
      other = addSizes(other, size);
    }
  }
  const kinds: StorageKind[] = [...comfyKinds];
  for (const kind of DATA_KINDS) {
    kinds.push({
      id: kind.id,
      label: kind.label,
      group: kind.group,
      size: dataReadable
        ? (dataKinds.get(kind.id) ?? { bytes: 0, files: 0, absent: true })
        : { unreadable: 'couldn’t read the data folder' },
    });
  }
  kinds.push({
    id: 'other',
    label: 'Other files in the data folder',
    group: 'data',
    size: dataReadable ? other : { unreadable: 'couldn’t read the data folder' },
  });
  for (const temp of input.tempDirs) {
    // Inside the data folder already counted (the thumbnail cache, when PROMPT_DATA_DIR is set).
    const rel = path.relative(input.dataDir, temp.dir);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) continue;
    kinds.push({
      id: temp.id,
      label: temp.label,
      group: 'temp',
      size: await folderSize(temp.dir, progress),
    });
  }

  // ComfyUI files by account: untraced, shared, and each account's own.
  let untraced: StorageSize = EMPTY_SIZE;
  let shared: StorageSize = EMPTY_SIZE;
  const ownComfy = new Map<string, Set<string>>();
  for (const [key, file] of comfyFiles) {
    const owners = file.owners.filter(owner => owner !== COMFY_OWNER_ADMIN);
    if (owners.length === 0) {
      untraced = addSizes(untraced, { bytes: file.bytes, files: 1 });
      continue;
    }
    if (owners.includes(COMFY_OWNER_SHARED))
      shared = addSizes(shared, { bytes: file.bytes, files: 1 });
    for (const owner of new Set(owners)) {
      const set = ownComfy.get(owner) ?? new Set<string>();
      ownComfy.set(owner, set);
      set.add(key);
    }
  }

  const owners: Record<string, StorageOwnerUsage> = {};
  const reportedDirs = new Set<string>();
  for (const ownerKey of input.ownerKeys) {
    const requester = requesterOf(ownerKey, input.authEnabled);
    const dirName = galleryMediaDirName(ownerKey);
    reportedDirs.add(dirName);
    const ownCopies = copies.get(dirName) ?? new Map<string, number>();
    const own = ownComfy.get(ownerKey) ?? new Set<string>();
    const allowed = (key: string) =>
      comfyFileAllowed(
        requester,
        (comfyFiles.get(key)?.owners ?? []).map(owner => ({ owner })),
        input.adminId
      );
    const groups = input.attribute?.(ownerKey) ?? { films: [], casts: [] };
    const matchedComfy = new Set<string>();
    const matchedCopies = new Set<string>();
    const measure = (refs: StorageGroupRefs): StorageUsageGroup => {
      const keys = new Set<string>();
      for (const ref of refs.comfy) {
        const key = adultFileKey(ref);
        if (key && comfyFiles.has(key) && allowed(key)) keys.add(key);
      }
      let comfyBytes = 0;
      for (const key of keys) {
        comfyBytes += comfyFiles.get(key)!.bytes;
        matchedComfy.add(key);
      }
      let copyBytes = 0;
      let copyFiles = 0;
      for (const id of new Set(refs.copies)) {
        const bytes = ownCopies.get(id);
        if (bytes === undefined) continue;
        copyBytes += bytes;
        copyFiles += 1;
        matchedCopies.add(id);
      }
      return {
        id: refs.id,
        name: refs.name,
        comfy: comfyUnreadable ?? { bytes: comfyBytes, files: keys.size },
        copies: { bytes: copyBytes, files: copyFiles },
      };
    };
    const films = groups.films.map(measure);
    const casts = groups.casts.map(measure);
    const sumKeys = (keys: Iterable<string>): StorageSize => {
      let bytes = 0;
      let files = 0;
      for (const key of keys) {
        bytes += comfyFiles.get(key)?.bytes ?? 0;
        files += 1;
      }
      return comfyUnreadable ?? { bytes, files };
    };
    const sumCopies = (ids: Iterable<string>): StorageSize => {
      let bytes = 0;
      let files = 0;
      for (const id of ids) {
        bytes += ownCopies.get(id) ?? 0;
        files += 1;
      }
      return { bytes, files };
    };
    owners[ownerKey] = {
      films,
      casts,
      notMatched: {
        comfy: sumKeys([...own].filter(key => !matchedComfy.has(key))),
        copies: sumCopies([...ownCopies.keys()].filter(id => !matchedCopies.has(id))),
      },
      total: {
        comfy: sumKeys(new Set([...own, ...matchedComfy])),
        copies: sumCopies(ownCopies.keys()),
      },
    };
  }
  let copiesNoAccount: StorageSize = EMPTY_SIZE;
  for (const [dir, byEntry] of copies) {
    if (reportedDirs.has(dir)) continue;
    for (const bytes of byEntry.values())
      copiesNoAccount = addSizes(copiesNoAccount, { bytes, files: 1 });
  }

  const disks = await Promise.all([
    diskOf('data', 'the data folder’s disk', input.dataDir),
    diskOf('comfy', 'ComfyUI’s disk', comfyReadable ? input.comfy.root : null, comfySource.how),
  ]);

  return {
    version: 1,
    startedAt,
    finishedAt: now(),
    authEnabled: input.authEnabled,
    comfy: comfySource,
    install: {
      disks,
      kinds,
      untraced: comfyUnreadable ?? untraced,
      shared: comfyUnreadable ?? shared,
      copiesNoAccount,
    },
    owners,
  };
}
