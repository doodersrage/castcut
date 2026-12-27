/**
 * Adult marks tied to a picture's content, not its file name (2026-12-06, the user).
 *
 * A mark lives on a Gallery entry that points at a ComfyUI file by name. After ComfyUI's output
 * folder is cleaned its counter restarts, so a new picture can carry an old take's name. A mark
 * therefore records the sha256 of the bytes it is about (`adultCheck.sha256`): when a file is
 * read and its bytes don't match, the mark is not about it — it is a new picture and goes through
 * the gate (pending until the Gallery's re-check looks at it).
 *
 * Marks from before this have no hash. They are sealed by one pass after the upgrade (server-side
 * over the server's Gallery rows — adult-seal-server.ts — and in the page for entries only the
 * page has in full), using the rule here:
 *  - The file compared is the take's ComfyUI file (its first output, by name, as /api/comfyui/view
 *    serves it) — not the app's kept copy: the name is what ComfyUI can reuse, and the name is
 *    what every mark-by-address lookup follows. A kept copy lives under the entry's own id and is
 *    written by the app, so its modified time says when it was copied, not when it was made.
 *  - Unchanged since the mark (modified at or before the mark's time, within a clock tolerance):
 *    hashed now, the mark kept.
 *  - Modified after the mark: treated as a new picture — pending, re-checked.
 *  - Missing: the mark is left as it is; when the file is read again it is hashed and judged by
 *    the same rule.
 *
 * The mark's time is the later of `adultCheck.at` and the entry's `completedAt`: a mark set when
 * the job was queued (the gate's pending, an inherited one) is about the file the job wrote when
 * it finished, so a file written then is not "modified after the mark".
 *
 * Where modified times can't be trusted — a copied or restored output folder (Docker volume
 * copied across, a backup restored), where every file gets the copy's time — the pass would read
 * every take as changed. adultSealFolderLooksCopied spots that (most files share one modified
 * second, or every file is newer than every mark) and the safe default then gates everything that
 * would have been sealed by time (pending + re-check). CASTCUT_ADULT_ROLLOUT_TRUST_MTIMES=1 makes
 * the pass trust the times anyway (adult-seal-server.ts).
 */

import {
  normalizeAdultSha256,
  type GalleryAdultCheck,
  type GalleryAdultCheckState,
} from './adult-check';

/**
 * How far a file's modified time may be after its mark's time and still count as unchanged: the
 * app and ComfyUI can run on different machines (Docker on another host) with clocks a little
 * apart, and an HTTP Last-Modified is whole seconds.
 */
export const ADULT_SEAL_CLOCK_TOLERANCE_MS = 2 * 60_000;

/** A take's pictures read in one seal round (a batch has fewer). */
export const ADULT_SEAL_PICTURES_MAX = 16;

export type AdultSealCase =
  /** Already has its hash: nothing to do. */
  | 'already'
  /** No mark, not finished, or no file named: nothing to seal. */
  | 'skipped'
  /** Unchanged since the mark: hashed, mark kept. */
  | 'sealed'
  /** Modified after the mark: a new picture — pending, re-checked. */
  | 'changed'
  /** The file isn't there: left as it is, judged when it is read again. */
  | 'missing';

/** An entry as the seal reads it. */
export type AdultSealEntry = {
  id: string;
  status?: string;
  completedAt?: number;
  adultCheck?: GalleryAdultCheck | null;
  images?: readonly { filename?: string; subfolder?: string; type?: string }[];
};

/** The file the seal compares: the entry's first output, as ComfyUI serves it. */
export function adultSealFile(
  entry: AdultSealEntry
): { filename: string; subfolder: string; type: string } | null {
  const first = entry.images?.[0];
  const filename = first?.filename?.trim();
  if (!filename) return null;
  return {
    filename,
    subfolder: first?.subfolder?.trim() ?? '',
    type: first?.type?.trim() || 'output',
  };
}

/** The time a mark is about (the later of when it was set and when the take finished). */
export function adultSealMarkTime(entry: AdultSealEntry): number {
  return Math.max(entry.adultCheck?.at ?? 0, entry.completedAt ?? 0);
}

/** Does this entry need sealing (a mark with no hash, a finished take with a file)? */
export function adultSealDue(entry: AdultSealEntry): boolean {
  const check = entry.adultCheck;
  if (!check || normalizeAdultSha256(check.sha256)) return false;
  if (entry.status !== 'completed') return false;
  return adultSealFile(entry) !== null;
}

/**
 * The case for one entry, given its file's modified time (null: the file is missing). `trustTimes`
 * false (a copied folder): a file that would be sealed by time is gated instead.
 */
export function adultSealCase(
  entry: AdultSealEntry,
  fileMtimeMs: number | null,
  options: { toleranceMs?: number; trustTimes?: boolean } = {}
): AdultSealCase {
  if (!entry.adultCheck) return 'skipped';
  if (normalizeAdultSha256(entry.adultCheck.sha256)) return 'already';
  if (!adultSealDue(entry)) return 'skipped';
  if (fileMtimeMs === null) return 'missing';
  // There, but with no modified time to read: it can't be shown unchanged — gated.
  if (!Number.isFinite(fileMtimeMs)) return 'changed';
  if (options.trustTimes === false) return 'changed';
  const tolerance = options.toleranceMs ?? ADULT_SEAL_CLOCK_TOLERANCE_MS;
  return fileMtimeMs <= adultSealMarkTime(entry) + tolerance ? 'sealed' : 'changed';
}

/** The mark kept, with the hash of its content. */
export function adultSealedCheck(check: GalleryAdultCheck, sha256: string): GalleryAdultCheck {
  return { ...check, sha256 };
}

/**
 * A new picture under a marked name (modified after the mark, or bytes that don't match): held for
 * the gate — the Gallery's re-check looks at it — with the hash of what it now is.
 */
export function adultChangedCheck(
  previous: GalleryAdultCheck | null | undefined,
  sha256: string | null,
  now = Date.now()
): GalleryAdultCheck {
  return {
    state: 'pending',
    sweep: true,
    reason: 'its file changed since it was checked',
    ...(previous?.strong ? { strong: true } : {}),
    ...(previous?.covered ? { covered: true } : {}),
    ...(sha256 ? { sha256 } : {}),
    at: now,
  };
}

/**
 * Read with a content hash (a file reader hashed what it served, or a seal): the mark as it now
 * stands. Same content: the mark (sealed if it had no hash and `fileMtimeMs` says unchanged).
 * Other content: a new picture — pending for the gate.
 */
export function adultCheckForContent(
  entry: AdultSealEntry,
  sha256: string,
  fileMtimeMs: number | null,
  now = Date.now(),
  options: { toleranceMs?: number; trustTimes?: boolean } = {}
): GalleryAdultCheck | null {
  const check = entry.adultCheck;
  if (!check) return null;
  const recorded = normalizeAdultSha256(check.sha256);
  if (recorded) return recorded === sha256 ? check : adultChangedCheck(check, sha256, now);
  const seal = adultSealCase(entry, fileMtimeMs, options);
  if (seal === 'sealed') return adultSealedCheck(check, sha256);
  if (seal === 'changed') return adultChangedCheck(check, sha256, now);
  return check;
}

export type AdultSealCounts = Record<AdultSealCase, number>;

export function emptyAdultSealCounts(): AdultSealCounts {
  return { already: 0, skipped: 0, sealed: 0, changed: 0, missing: 0 };
}

/**
 * Does the output folder look copied or restored (modified times not trustworthy)? At least
 * `minFiles` files, and either most of them (90 %) share one modified second, or every file is
 * newer than every mark it carries (nothing could have been checked after it was written).
 */
export function adultSealFolderLooksCopied(
  items: readonly { mtimeMs: number; markTime: number }[],
  minFiles = 20
): boolean {
  if (items.length < minFiles) return false;
  const seconds = new Map<number, number>();
  let newestMark = 0;
  let oldestFile = Infinity;
  for (const item of items) {
    const second = Math.floor(item.mtimeMs / 1000);
    seconds.set(second, (seconds.get(second) ?? 0) + 1);
    newestMark = Math.max(newestMark, item.markTime);
    oldestFile = Math.min(oldestFile, item.mtimeMs);
  }
  const most = Math.max(...seconds.values());
  if (most >= items.length * 0.9) return true;
  return oldestFile > newestMark + ADULT_SEAL_CLOCK_TOLERANCE_MS;
}

export type AdultSealPlanItem = { id: string; case: AdultSealCase; state?: GalleryAdultCheckState };

export type AdultSealPlan = {
  items: AdultSealPlanItem[];
  counts: AdultSealCounts;
  /** The folder looked copied: everything that would be sealed by time is gated instead. */
  copiedFolder: boolean;
};

/**
 * The rollout's counting, pure: each entry's case from its file's modified time (`statFile` →
 * null when missing). Writes nothing — the server pass and the dry-run script both use it.
 */
export function planAdultSeal(
  entries: readonly AdultSealEntry[],
  statFile: (file: { filename: string; subfolder: string; type: string }) => number | null,
  options: { toleranceMs?: number; trustTimes?: boolean } = {}
): AdultSealPlan {
  const stats = new Map<string, number | null>();
  const timed: { mtimeMs: number; markTime: number }[] = [];
  for (const entry of entries) {
    if (!adultSealDue(entry)) continue;
    const mtime = statFile(adultSealFile(entry)!);
    stats.set(entry.id, mtime);
    if (mtime !== null && Number.isFinite(mtime))
      timed.push({ mtimeMs: mtime, markTime: adultSealMarkTime(entry) });
  }
  const copiedFolder = options.trustTimes !== true && adultSealFolderLooksCopied(timed);
  const counts = emptyAdultSealCounts();
  const items: AdultSealPlanItem[] = [];
  for (const entry of entries) {
    const mtime = stats.has(entry.id) ? (stats.get(entry.id) ?? null) : null;
    const sealCase = adultSealCase(entry, mtime, {
      ...(options.toleranceMs !== undefined ? { toleranceMs: options.toleranceMs } : {}),
      trustTimes: !copiedFolder,
    });
    counts[sealCase] += 1;
    items.push({
      id: entry.id,
      case: sealCase,
      ...(entry.adultCheck ? { state: entry.adultCheck.state } : {}),
    });
  }
  return { items, counts, copiedFolder };
}

/** "Adult marks tied to their pictures: 120 sealed, 3 changed (re-checked), 2 missing." */
export function adultSealSummary(counts: AdultSealCounts, copiedFolder = false): string {
  const parts = [
    `${counts.sealed} unchanged since the mark (hashed, kept)`,
    `${counts.changed} changed after the mark (held for the adult check again)`,
    `${counts.missing} file missing (left; checked when it comes back)`,
  ];
  if (counts.already) parts.push(`${counts.already} already had one`);
  return (
    `Adult marks tied to each picture's content: ${parts.join(', ')}.` +
    (copiedFolder
      ? " ComfyUI's output folder looks copied or restored (its files' times can't be trusted), so every take is checked again."
      : '')
  );
}

/** One seal result the server keeps for the page to apply (kv `adult-seals`). */
export type AdultSealResult = {
  /** 'sealed': the mark kept with `h`; 'changed': pending for the gate (with `h` of the new bytes). */
  c: 'sealed' | 'changed' | 'missing';
  h?: string;
  t: number;
};

/**
 * The page's gallery with the server's seal results applied (by entry id): sealed marks get their
 * hash; changed ones become pending for the re-check. Same array back when nothing changes.
 */
export function applyAdultSeals<T extends AdultSealEntry>(
  entries: readonly T[],
  seals: Readonly<Record<string, AdultSealResult>>,
  now = Date.now()
): readonly T[] {
  let changed = false;
  const next = entries.map(entry => {
    const seal = seals[entry.id];
    const check = entry.adultCheck;
    if (!seal || !check || normalizeAdultSha256(check.sha256)) return entry;
    const h = normalizeAdultSha256(seal.h);
    if (seal.c === 'sealed' && h) {
      changed = true;
      return { ...entry, adultCheck: adultSealedCheck(check, h) };
    }
    // With no hash it is for the mark it was found for: a later one (this one's too) stands.
    if (seal.c === 'changed' && (h || check.at < seal.t)) {
      changed = true;
      return { ...entry, adultCheck: adultChangedCheck(check, h, h ? now : Math.max(now, seal.t)) };
    }
    return entry;
  });
  return changed ? next : entries;
}
