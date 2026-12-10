/**
 * The Storage page (Settings → Storage, App-wide item 3 option A): where the disk went, read only.
 * Nothing here deletes anything.
 *
 * A scan (storage/usage-scan-server.ts) runs as a server job and is kept on disk; the page never
 * scans on load. What a scan holds is for the whole install; what a person is shown is decided
 * here, on the server, from who is asking (the owner rule, comfyui/file-access-server.ts) —
 * never from anything the page sends:
 *
 * | who asks                              | shown                                                 |
 * |---------------------------------------|-------------------------------------------------------|
 * | sign-in off (the one local user)      | the whole install, and their films and Cast           |
 * | the operator's token (no user)        | the whole install, and the films and Cast of sign-in-off work |
 * | the install's admin (signed in)       | the whole install, and their own films and Cast       |
 * | any other signed-in user              | their own films and Cast only                         |
 *
 * "The whole install" is the kinds of file (caches, temp, the database, ComfyUI's folders), free
 * disk space, files no account can be traced to, and the copies of no account. A size that could
 * not be read is said so ("couldn't read"), never 0 B. Pure: shared by the server and the page.
 */

/** A measured size; `unreadable` when the folder could not be read (never reported as 0 B). */
export type StorageSize =
  | {
      bytes: number;
      files: number;
      /** The folder isn't there (nothing made yet): a true 0. */
      absent?: boolean;
      /** Folders inside it that couldn't be read: the size is at least this much. */
      skipped?: number;
    }
  | { unreadable: string };

export function isReadableSize(
  size: StorageSize | undefined | null
): size is Extract<StorageSize, { bytes: number }> {
  return Boolean(size && 'bytes' in size);
}

export const EMPTY_SIZE: StorageSize = { bytes: 0, files: 0 };

/** Two sizes added; unreadable when either is. */
export function addSizes(a: StorageSize, b: StorageSize): StorageSize {
  if (!isReadableSize(a)) return a;
  if (!isReadableSize(b)) return b;
  const skipped = (a.skipped ?? 0) + (b.skipped ?? 0);
  return { bytes: a.bytes + b.bytes, files: a.files + b.files, ...(skipped ? { skipped } : {}) };
}

/** One film or one Cast member: its files in ComfyUI's folders and the Gallery's copies. */
export type StorageUsageGroup = {
  id: string;
  name: string;
  /** Its files in ComfyUI's output and input folders (unreadable when those can't be read). */
  comfy: StorageSize;
  /** The Gallery's own copies of its renders (gallery-media/). */
  copies: StorageSize;
};

/** One account's files (sign-in off: the one local user's, key ''). */
export type StorageOwnerUsage = {
  films: StorageUsageGroup[];
  casts: StorageUsageGroup[];
  /**
   * Their files no film or Cast member names yet (the matching is incomplete for now): never
   * dropped, shown with their size.
   */
  notMatched: { comfy: StorageSize; copies: StorageSize };
  /** Every file of theirs counted above, each once. */
  total: { comfy: StorageSize; copies: StorageSize };
};

export type StorageKindGroup = 'comfy' | 'data' | 'temp' | 'installs';

export type StorageKind = {
  id: string;
  label: string;
  group: StorageKindGroup;
  size: StorageSize;
};

export type StorageDisk = {
  id: 'data' | 'comfy';
  label: string;
  /** Null: couldn't read. */
  freeBytes: number | null;
  totalBytes: number | null;
  /** Why it couldn't be read. */
  unreadable?: string;
};

/** How ComfyUI's folders were read: the Castcut node pack, the local disk, or not at all. */
export type StorageComfySource = {
  via: 'node-pack' | 'disk' | 'none';
  /** Said on the page, for everyone (no path). */
  how: string;
  /** The folder read (admin only). */
  root?: string;
};

export type StorageUsageScan = {
  version: 1;
  startedAt: number;
  finishedAt: number;
  /** Sign-in at scan time: owner keys are user ids when on, '' when off. */
  authEnabled: boolean;
  comfy: StorageComfySource;
  install: {
    disks: StorageDisk[];
    kinds: StorageKind[];
    /** ComfyUI files no account is on record for (the admin's, under the owner rule). */
    untraced: StorageSize;
    /** ComfyUI files of work no one owns (sign-in off, a scheduled batch): every account's. */
    shared: StorageSize;
    /** Gallery copies in folders of no account the install knows. */
    copiesNoAccount: StorageSize;
  };
  owners: Record<string, StorageOwnerUsage>;
};

/** Who is asking, as the server decided it (never from the page). */
export type StorageViewer =
  { kind: 'local' } | { kind: 'operator' } | { kind: 'user'; id: string; admin: boolean };

/** What one person is shown of a scan. */
export type StorageUsageView = {
  scannedAt: number;
  /** Sign-in at scan time (the shared line only means something with it on). */
  authEnabled: boolean;
  comfy: { via: StorageComfySource['via']; how: string; root?: string };
  /** Their own films and Cast (empty when the scan found nothing of theirs). */
  mine: StorageOwnerUsage;
  /** The whole install: only for the local user, the operator and the admin. */
  install?: StorageUsageScan['install'] & {
    /** Work of sign-in off kept on an install that later turned sign-in on (admin only). */
    sharedOwner?: StorageOwnerUsage;
  };
};

export function emptyOwnerUsage(comfy: StorageSize = EMPTY_SIZE): StorageOwnerUsage {
  return {
    films: [],
    casts: [],
    notMatched: { comfy, copies: EMPTY_SIZE },
    total: { comfy, copies: EMPTY_SIZE },
  };
}

function seesWholeInstall(viewer: StorageViewer): boolean {
  return viewer.kind !== 'user' || viewer.admin;
}

/**
 * What a viewer is shown of a scan (the table at the top). Another account's sizes are never in
 * it; the whole install only for those who see it.
 */
export function storageUsageView(scan: StorageUsageScan, viewer: StorageViewer): StorageUsageView {
  const ownKey = viewer.kind === 'user' ? viewer.id : '';
  // A scan made with sign-in off keys the local user's work ''; read with sign-in on, that work
  // is no one account's: a user never gets it as theirs.
  const ownerKeyValid = viewer.kind === 'user' ? scan.authEnabled : true;
  const comfyUnread: StorageSize =
    scan.comfy.via === 'none' ? { unreadable: scan.comfy.how } : EMPTY_SIZE;
  const mine = (ownerKeyValid ? scan.owners[ownKey] : undefined) ?? emptyOwnerUsage(comfyUnread);
  const whole = seesWholeInstall(viewer);
  return {
    scannedAt: scan.finishedAt,
    authEnabled: scan.authEnabled,
    comfy: {
      via: scan.comfy.via,
      how: scan.comfy.how,
      ...(whole && scan.comfy.root ? { root: scan.comfy.root } : {}),
    },
    mine,
    ...(whole
      ? {
          install: {
            ...scan.install,
            ...(viewer.kind === 'user' && scan.authEnabled && scan.owners['']
              ? { sharedOwner: scan.owners[''] }
              : {}),
          },
        }
      : {}),
  };
}

/* ------------------------------------ low-space warning ------------------------------------ */

/** Warn below this much free space, whatever the estimate (the reviewer's condition, 2026-12-10). */
export const LOW_SPACE_FLOOR_BYTES = 10e9;
/** …or below this many times the run's or export's estimate. */
export const LOW_SPACE_ESTIMATE_FACTOR = 2;

/**
 * Rough sizes for a run's estimate: a still as ComfyUI saves it plus the Gallery's copy and
 * thumbnail, and a clip the same way. Measured as typical, not exact; the warning says "about".
 */
export const STILL_BYTES_ESTIMATE = 8e6;
export const CLIP_BYTES_ESTIMATE = 40e6;

export type LowSpaceReason = 'floor' | 'estimate';

export type LowSpaceCheck = {
  /** low: warn; ok: enough; unknown: the free space couldn't be read (said, never assumed). */
  level: 'ok' | 'low' | 'unknown';
  estimateBytes: number;
  /** The line it warns below: the larger of the floor and twice the estimate. */
  thresholdBytes: number;
  reasons: LowSpaceReason[];
  freeBytes: number | null;
};

/** Warn only, never block: free space under 2× the estimate, or under 10 GB. */
export function lowSpaceCheck(input: {
  freeBytes: number | null;
  estimateBytes: number;
}): LowSpaceCheck {
  const estimateBytes =
    Number.isFinite(input.estimateBytes) && input.estimateBytes > 0 ? input.estimateBytes : 0;
  const twice = estimateBytes * LOW_SPACE_ESTIMATE_FACTOR;
  const thresholdBytes = Math.max(LOW_SPACE_FLOOR_BYTES, twice);
  const free =
    input.freeBytes !== null && Number.isFinite(input.freeBytes) && input.freeBytes >= 0
      ? input.freeBytes
      : null;
  if (free === null) {
    return { level: 'unknown', estimateBytes, thresholdBytes, reasons: [], freeBytes: null };
  }
  const reasons: LowSpaceReason[] = [];
  if (free < LOW_SPACE_FLOOR_BYTES) reasons.push('floor');
  if (estimateBytes > 0 && free < twice) reasons.push('estimate');
  return {
    level: reasons.length ? 'low' : 'ok',
    estimateBytes,
    thresholdBytes,
    reasons,
    freeBytes: free,
  };
}

/** A run's rough size: the takes still to render, and a clip for each when it animates. */
export function runSpaceEstimateBytes(input: { takes: number; animate: boolean }): number {
  const takes = Math.max(0, Math.floor(input.takes));
  return takes * (STILL_BYTES_ESTIMATE + (input.animate ? CLIP_BYTES_ESTIMATE : 0));
}

/** Bytes for people (the Settings → Models format). */
export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes <= 0) return '0 B';
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** A size as shown: "couldn't read" for an unreadable one, never 0 B. */
export function formatStorageSize(size: StorageSize): string {
  if (!isReadableSize(size)) return 'couldn’t read';
  if (size.skipped) return `at least ${formatStorageBytes(size.bytes)}`;
  return formatStorageBytes(size.bytes);
}

/** What the low-space warning says, with the numbers it is based on. */
export function lowSpaceLine(
  check: LowSpaceCheck,
  what: string,
  options: { diskLabel?: string } = {}
): string | null {
  if (check.level !== 'low') return null;
  const where = options.diskLabel ? ` on ${options.diskLabel}` : '';
  // The free space itself is left out for someone who doesn't see the whole install.
  const free =
    check.freeBytes !== null
      ? `${formatStorageBytes(check.freeBytes)} free${where}`
      : `Under ${formatStorageBytes(check.thresholdBytes)} free${where}`;
  const estimate =
    check.estimateBytes > 0
      ? `${what} needs about ${formatStorageBytes(check.estimateBytes)}`
      : `${what}’s size isn’t known`;
  const rule =
    check.reasons.includes('estimate') && check.estimateBytes > 0
      ? `under twice that (${formatStorageBytes(check.estimateBytes * LOW_SPACE_ESTIMATE_FACTOR)})`
      : `under ${formatStorageBytes(LOW_SPACE_FLOOR_BYTES)}`;
  return `${free}. ${estimate}; this warns ${rule}. It can still go ahead.`;
}
