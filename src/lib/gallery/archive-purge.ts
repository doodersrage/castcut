/**
 * Client Archive & purge: server-staged single ZIP with progress, then purge.
 * Pending job state is stored in sessionStorage so a refresh can finish
 * download + purge instead of leaving the gallery full.
 */

import { loadCharacters, type CharacterRecord } from '../character/os';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  archivePictureUrls,
  toArchiveEntryDescriptor,
  type GalleryArchiveEntryDescriptor,
} from './archive-job-client';
import { partitionGalleryForArchivePurge } from './protected-ids';
import { adultEntryMayLeave, adultHeldLeftOutMessage, adultParentLookup } from './adult-check';

export type ArchiveThenPurgeResult = {
  archived: number;
  purged: number;
  kept: number;
  skipped: boolean;
  zipCount: number;
  message: string;
};

export type ArchiveThenPurgeProgress = {
  phase: 'start' | 'fetching' | 'zipping' | 'downloading' | 'purge';
  processed: number;
  total: number;
  progress: number;
  message: string;
};

/** Asked once the ZIP has downloaded, before anything is removed. */
export type ZipSavedQuestion = {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
};

type PurgeCallbacks = {
  removeEntries: (ids: string[]) => void;
  /** The Gallery and Cast as they are now, read again just before anything is removed. */
  readCurrent: () => { entries: ComfyGalleryEntry[]; characters: CharacterRecord[] };
  /** Asks whether the ZIP is saved. Without it nothing is removed. */
  confirmSaved?: (question: ZipSavedQuestion) => Promise<boolean>;
};

export type PendingArchivePurge = {
  jobId: string;
  purgeIds: string[];
  keptCount: number;
  /** Of those, the ones the adult check holds (said apart from the keepers). */
  heldCount?: number;
  downloadName: string;
  startedAt: number;
};

export const PENDING_ARCHIVE_PURGE_KEY = 'prompt-studio.gallery-archive-purge-pending';

type ArchiveJobStatusResponse = {
  jobId: string;
  status: string;
  phase: string;
  progress: number;
  processed: number;
  total: number;
  imageCount: number;
  message: string;
  error?: string | null;
  downloadName?: string;
  /** The takes whose every picture is in the ZIP. Missing: none may be removed. */
  purgeIds?: string[];
  /** The pictures each of those had when the ZIP was started. */
  purgePictures?: Record<string, string[]>;
  /** Not (all) in the ZIP, so they stay: which, and how many and why. */
  leftOutIds?: string[];
  leftOutMessage?: string;
};

export function readPendingArchivePurge(): PendingArchivePurge | null {
  if (typeof sessionStorage === 'undefined') {
    return null;
  }
  try {
    const raw = sessionStorage.getItem(PENDING_ARCHIVE_PURGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as PendingArchivePurge;
    if (
      !parsed?.jobId ||
      !Array.isArray(parsed.purgeIds) ||
      parsed.purgeIds.length === 0 ||
      typeof parsed.startedAt !== 'number'
    ) {
      return null;
    }
    // Drop stale pendings older than 6 hours.
    if (Date.now() - parsed.startedAt > 6 * 60 * 60_000) {
      clearPendingArchivePurge();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writePendingArchivePurge(pending: PendingArchivePurge): void {
  if (typeof sessionStorage === 'undefined') {
    return;
  }
  sessionStorage.setItem(PENDING_ARCHIVE_PURGE_KEY, JSON.stringify(pending));
}

export function clearPendingArchivePurge(): void {
  if (typeof sessionStorage === 'undefined') {
    return;
  }
  sessionStorage.removeItem(PENDING_ARCHIVE_PURGE_KEY);
}

/** What a route's error answer says, not its JSON. */
function errorText(body: string): string {
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    return typeof error === 'string' && error ? error : body;
  } catch {
    return body;
  }
}

async function pollArchiveJob(
  jobId: string,
  onProgress?: (progress: ArchiveThenPurgeProgress) => void
): Promise<ArchiveJobStatusResponse> {
  const started = Date.now();
  const timeoutMs = 45 * 60_000;
  let lastMessage = '';
  let lastSeenAt = Date.now();
  let busyTicks = 0;

  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`/api/gallery/archive/${encodeURIComponent(jobId)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(text || `Archive status HTTP ${response.status}`);
      }
      const status = (await response.json()) as ArchiveJobStatusResponse;
      if (status.status === 'error') {
        throw new Error(status.error || status.message || 'Archive failed.');
      }
      busyTicks = 0;
      if (status.message !== lastMessage) {
        lastMessage = status.message;
        lastSeenAt = Date.now();
      }
      const staleMs = Date.now() - lastSeenAt;
      const heartbeat =
        staleMs > 4_000
          ? ` (still working · ${Math.round(staleMs / 1000)}s since last change)`
          : '';
      onProgress?.({
        phase:
          status.phase === 'zipping'
            ? 'zipping'
            : status.phase === 'ready' || status.phase === 'downloaded'
              ? 'downloading'
              : 'fetching',
        processed: status.processed,
        total: status.total,
        progress: status.progress,
        message: `${status.message}${heartbeat}`,
      });
      if (status.status === 'ready' || status.status === 'downloaded') {
        return status;
      }
    } catch (error) {
      // Server may briefly block during heavy zip I/O, or a leave-dialog may
      // abort in-flight polls — keep UI alive and retry.
      if (
        error instanceof Error &&
        (error.name === 'TimeoutError' ||
          error.name === 'AbortError' ||
          /abort|timeout/i.test(error.message))
      ) {
        busyTicks += 1;
        onProgress?.({
          phase: 'zipping',
          processed: 0,
          total: 0,
          progress: 0.9,
          message: lastMessage
            ? `${lastMessage.replace(/\s*\(still working[^)]*\)\s*$/, '')} — server busy, still archiving…`
            : `Server busy archiving${'.'.repeat((busyTicks % 3) + 1)}`,
        });
      } else {
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  throw new Error('Archive timed out.');
}

/** A download with no news for this long has stopped (a large ZIP may take far longer in all). */
const DOWNLOAD_STALL_MS = 120_000;

const DOWNLOAD_STOPPED_MESSAGE =
  'The ZIP download stopped before it finished. Nothing was removed. Use Finish purge to download it again.';

class ArchiveDownloadStopped extends Error {
  /** `why`: the server's own reason. */
  constructor(why?: string) {
    super(why ? `${why} Nothing more was removed.` : DOWNLOAD_STOPPED_MESSAGE);
  }
}

type ArchiveDownloadResponse = {
  status: string;
  message: string;
  error?: string | null;
  download?: { state: string; sent: number; message?: string } | null;
};

async function downloadArchiveZip(jobId: string): Promise<void> {
  // Stream to disk via the browser — do not buffer the ZIP as a Blob in tab RAM.
  // This download's own id: an earlier download of the same ZIP says nothing about this one.
  const downloadId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
  const job = `/api/gallery/archive/${encodeURIComponent(jobId)}`;
  const anchor = document.createElement('a');
  anchor.href = `${job}/download?download=${downloadId}`;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  // Wait until the server has sent the whole of it.
  let sent = 0;
  let newsAt = Date.now();
  while (Date.now() - newsAt < DOWNLOAD_STALL_MS) {
    let response: Response | null = null;
    try {
      response = await fetch(`${job}?download=${downloadId}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // The server is busy or out of reach: no news.
    }
    if (response && !response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(errorText(text) || `Archive status HTTP ${response.status}`);
    }
    const status = (await response?.json().catch(() => null)) as ArchiveDownloadResponse | null;
    if (status?.status === 'error') {
      throw new Error(status.error || status.message || 'Archive download failed.');
    }
    if (status?.download?.state === 'done') {
      return;
    }
    if (status?.download?.state === 'stopped') {
      throw new ArchiveDownloadStopped(status.download.message);
    }
    if (status?.download && status.download.sent > sent) {
      sent = status.download.sent;
      newsAt = Date.now();
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw new ArchiveDownloadStopped();
}

function zipSavedQuestion(count: number, downloadName: string): ZipSavedQuestion {
  const takes = count === 1 ? 'this take' : `these ${count} takes`;
  return {
    title: 'Is the ZIP saved?',
    body: `Check that ${downloadName}.zip is in your downloads and opens. Then remove ${takes} from the Gallery. Only the newest 200 can be restored from Recently deleted.`,
    confirmLabel: `Remove ${count} ${count === 1 ? 'take' : 'takes'}`,
    cancelLabel: 'Keep them',
  };
}

async function finishDownloadAndPurge(
  input: {
    jobId: string;
    /** The page's own list. Of these, only what `ready` says is all in the ZIP is removed. */
    listedIds: string[];
    ready: ArchiveJobStatusResponse;
    /** Takes the page didn't send: its keepers, and the ones the adult check holds. */
    keptCount: number;
    heldCount: number;
    downloadName: string;
    imageCount: number;
    onProgress?: (progress: ArchiveThenPurgeProgress) => void;
    downloadArchive?: typeof downloadArchiveZip;
    resumed?: boolean;
    /** The user said the ZIP is already saved: once it has been sent whole, no download or question. */
    skipDownload?: boolean;
  } & PurgeCallbacks
): Promise<ArchiveThenPurgeResult> {
  const whole = new Set(input.ready.purgeIds ?? []);
  const leftOut = new Set(input.ready.leftOutIds ?? []);
  const confirmed = input.listedIds.filter(id => whole.has(id));
  const unconfirmed = input.listedIds.filter(id => !whole.has(id) && !leftOut.has(id)).length;
  const keepers = input.keptCount - input.heldCount;
  const stays = input.keptCount + unconfirmed + leftOut.size;

  /** Of the takes in the ZIP, the ones still free to go, and how many aren't any more. */
  const recheck = () => {
    const now = input.readCurrent();
    const inZip = new Set(confirmed);
    const present = now.entries.filter(entry => inZip.has(entry.id));
    const free = partitionGalleryForArchivePurge(present, now.characters).purgeable.filter(
      entry =>
        JSON.stringify(archivePictureUrls(entry.images)) ===
        JSON.stringify(input.ready.purgePictures?.[entry.id])
    );
    return { ids: free.map(entry => entry.id), changed: present.length - free.length };
  };

  // Skipping is only for a ZIP that was sent whole once: after a download that stopped, it downloads.
  const skipDownload = input.skipDownload === true && input.ready.status === 'downloaded';

  if (!skipDownload) {
    const download = input.downloadArchive ?? downloadArchiveZip;
    input.onProgress?.({
      phase: 'downloading',
      processed: confirmed.length,
      total: confirmed.length,
      progress: 1,
      message: input.resumed ? 'Resuming — downloading ZIP…' : 'Downloading ZIP…',
    });
    try {
      await download(input.jobId);
    } catch (error) {
      if (!(error instanceof ArchiveDownloadStopped)) throw error;
      // The tab's record stays, so Finish purge carries on from here.
      return {
        archived: 0,
        purged: 0,
        kept: stays + confirmed.length,
        skipped: true,
        zipCount: 0,
        message: error.message,
      };
    }
  }

  const before = recheck();
  if (before.ids.length > 0 && !skipDownload) {
    const saved = await input.confirmSaved?.(
      zipSavedQuestion(before.ids.length, input.downloadName)
    );
    if (saved !== true) {
      // Not carried on after a reload. The server's job is left alone, for Finish purge.
      clearPendingArchivePurge();
      return {
        archived: 0,
        purged: 0,
        kept: stays + before.changed + before.ids.length,
        skipped: true,
        zipCount: 1,
        message:
          'Nothing was removed. The ZIP stays on the server for about an hour: use Finish purge once you have it.',
      };
    }
  }
  // The question may have been open for a while.
  const { ids: purgeIds, changed } = recheck();

  input.onProgress?.({
    phase: 'purge',
    processed: purgeIds.length,
    total: purgeIds.length,
    progress: 1,
    message: `Purging ${purgeIds.length}…`,
  });
  if (purgeIds.length > 0) {
    input.removeEntries(purgeIds);
  }
  clearPendingArchivePurge();
  try {
    await fetch(`/api/gallery/archive/${encodeURIComponent(input.jobId)}/complete`, {
      method: 'POST',
      credentials: 'same-origin',
    });
  } catch {
    // best-effort — local purge already happened
  }

  const kept = stays + changed;
  const prefix = input.resumed ? 'Resumed archive: ' : '';
  const downloadNote = skipDownload ? ' (download skipped)' : '';
  return {
    archived: purgeIds.length,
    purged: purgeIds.length,
    kept,
    skipped: false,
    zipCount: 1,
    message: [
      `${prefix}Archived ${purgeIds.length} (${input.imageCount} image${input.imageCount === 1 ? '' : 's'} in 1 ZIP)${downloadNote} then purged ${purgeIds.length}; ${kept} kept.`,
      keepers > 0
        ? `${keepers} kept: favorites, rated takes, Cast look plates or renders in use.`
        : '',
      input.heldCount > 0 ? adultHeldLeftOutMessage(input.heldCount) : '',
      input.ready.leftOutMessage ?? '',
      unconfirmed > 0
        ? `${unconfirmed} kept: the server didn’t confirm ${unconfirmed === 1 ? 'it is' : 'they are'} all in the ZIP.`
        : '',
      changed > 0 ? `${changed} kept: changed since the ZIP was started.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/**
 * Continue a pending Archive & purge after a tab refresh / remount.
 * Uses sessionStorage first, then falls back to the server's latest
 * ready/downloaded job (purgeEntryIds stored on the job).
 * Returns null when there is nothing to resume.
 */
export async function resumePendingArchivePurge(
  options: PurgeCallbacks & {
    /** Only purge ids that still exist in the gallery (optional filter). */
    remainingEntryIds?: Set<string> | string[];
    onProgress?: (progress: ArchiveThenPurgeProgress) => void;
    pollArchive?: typeof pollArchiveJob;
    downloadArchive?: typeof downloadArchiveZip;
    /** The user said the ZIP is already saved: once it has been sent whole, no download or question. */
    skipDownload?: boolean;
  }
): Promise<ArchiveThenPurgeResult | null> {
  let pending = readPendingArchivePurge();

  if (!pending) {
    try {
      const response = await fetch('/api/gallery/archive', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) {
        const body = (await response.json()) as {
          pending?: {
            jobId: string;
            purgeIds: string[];
            downloadName?: string;
            imageCount?: number;
          } | null;
        };
        if (body.pending?.jobId && body.pending.purgeIds?.length) {
          pending = {
            jobId: body.pending.jobId,
            purgeIds: body.pending.purgeIds,
            keptCount: 0,
            downloadName: body.pending.downloadName || `gallery-archive-${body.pending.jobId}`,
            startedAt: Date.now(),
          };
          writePendingArchivePurge(pending);
        }
      }
    } catch {
      // ignore — nothing to resume from server
    }
  }

  if (!pending) {
    return null;
  }

  const remaining =
    options.remainingEntryIds instanceof Set
      ? options.remainingEntryIds
      : options.remainingEntryIds
        ? new Set(options.remainingEntryIds)
        : null;
  const purgeIds = remaining ? pending.purgeIds.filter(id => remaining.has(id)) : pending.purgeIds;

  if (purgeIds.length === 0) {
    clearPendingArchivePurge();
    return {
      archived: 0,
      purged: 0,
      kept: pending.keptCount,
      skipped: true,
      zipCount: 0,
      message: 'Pending archive already purged — nothing left to remove.',
    };
  }

  // Keep pending in sync if some ids already disappeared.
  writePendingArchivePurge({ ...pending, purgeIds });

  options.onProgress?.({
    phase: 'fetching',
    processed: 0,
    total: purgeIds.length,
    progress: 0,
    message: `Resuming archive job…`,
  });

  try {
    const poll = options.pollArchive ?? pollArchiveJob;
    const ready = await poll(pending.jobId, options.onProgress);
    if (ready.imageCount === 0) {
      clearPendingArchivePurge();
      return {
        archived: 0,
        purged: 0,
        kept: pending.keptCount,
        skipped: true,
        zipCount: 0,
        message: 'Archive failed (no images in ZIP) — nothing was deleted.',
      };
    }
    return await finishDownloadAndPurge({
      jobId: pending.jobId,
      listedIds: purgeIds,
      ready,
      keptCount: pending.keptCount,
      heldCount: pending.heldCount ?? 0,
      downloadName: ready.downloadName || pending.downloadName,
      imageCount: ready.imageCount,
      removeEntries: options.removeEntries,
      readCurrent: options.readCurrent,
      confirmSaved: options.confirmSaved,
      onProgress: options.onProgress,
      downloadArchive: options.downloadArchive,
      resumed: true,
      skipDownload: options.skipDownload,
    });
  } catch (error) {
    // Keep pending so another remount can retry unless the job is gone/failed hard.
    const message = error instanceof Error ? error.message : 'Archive resume failed.';
    if (/not found|Archive failed/i.test(message)) {
      clearPendingArchivePurge();
    }
    throw error instanceof Error ? error : new Error(message);
  }
}

/**
 * Purge non-keepers / non-Cast-plates without building a ZIP.
 * Use after a successful archive download, or when the user accepts loss risk.
 */
export function purgeGalleryRestOnly(
  entries: ComfyGalleryEntry[],
  options: {
    removeEntries: (ids: string[]) => void;
    characters?: ReturnType<typeof loadCharacters>;
  }
): ArchiveThenPurgeResult {
  const characters = options.characters ?? loadCharacters();
  const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, characters);
  if (purgeable.length === 0) {
    return {
      archived: 0,
      purged: 0,
      kept: kept.length,
      skipped: true,
      zipCount: 0,
      message:
        kept.length > 0
          ? `Nothing to purge — ${kept.length} keeper(s), plate(s) and renders in use stay.`
          : 'Gallery is empty.',
    };
  }
  options.removeEntries(purgeable.map(entry => entry.id));
  clearPendingArchivePurge();
  return {
    archived: 0,
    purged: purgeable.length,
    kept: kept.length,
    skipped: false,
    zipCount: 0,
    message: `Purged ${purgeable.length} without a new archive; ${kept.length} kept (favorites, ratings, plates).`,
  };
}

/** Server-staged archive: one ZIP on disk, then purge after download. */
export async function archiveThenPurgeGalleryEntries(
  entries: ComfyGalleryEntry[],
  options: PurgeCallbacks & {
    characters?: ReturnType<typeof loadCharacters>;
    filename?: string;
    onProgress?: (progress: ArchiveThenPurgeProgress) => void;
    /** Injected for tests. */
    startArchive?: (descriptors: GalleryArchiveEntryDescriptor[]) => Promise<{ jobId: string }>;
    pollArchive?: typeof pollArchiveJob;
    downloadArchive?: typeof downloadArchiveZip;
  }
): Promise<ArchiveThenPurgeResult> {
  const characters = options.characters ?? loadCharacters();
  const partition = partitionGalleryForArchivePurge(entries, characters);
  // A take the adult check hasn't passed can't go in the ZIP, so it is not purged either: it stays
  // in the Gallery (adult-check.ts).
  const parentOf = adultParentLookup(entries);
  const held = partition.purgeable.filter(entry => !adultEntryMayLeave(entry, parentOf));
  const purgeable = partition.purgeable.filter(entry => adultEntryMayLeave(entry, parentOf));
  const kept = [...partition.protected, ...held];

  if (purgeable.length === 0) {
    return {
      archived: 0,
      purged: 0,
      kept: kept.length,
      skipped: true,
      zipCount: 0,
      message:
        kept.length > 0
          ? `Nothing to purge — ${kept.length} keeper(s), plate(s) and renders in use stay.`
          : 'Gallery is empty.',
    };
  }

  const descriptors = purgeable.map(toArchiveEntryDescriptor);
  const downloadName =
    options.filename?.trim().replace(/\.zip$/i, '') || `gallery-archive-purge-${Date.now()}`;

  options.onProgress?.({
    phase: 'start',
    processed: 0,
    total: purgeable.length,
    progress: 0,
    message: `Starting archive of ${purgeable.length}…`,
  });

  const startArchive =
    options.startArchive ??
    (async (bodyEntries: GalleryArchiveEntryDescriptor[]) => {
      const response = await fetch('/api/gallery/archive', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: bodyEntries, downloadName }),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(errorText(text) || `Archive start HTTP ${response.status}`);
      }
      return (await response.json()) as { jobId: string };
    });

  const { jobId } = await startArchive(descriptors);
  writePendingArchivePurge({
    jobId,
    purgeIds: purgeable.map(entry => entry.id),
    keptCount: kept.length,
    ...(held.length > 0 ? { heldCount: held.length } : {}),
    downloadName,
    startedAt: Date.now(),
  });

  try {
    const poll = options.pollArchive ?? pollArchiveJob;
    const ready = await poll(jobId, options.onProgress);
    if (ready.imageCount === 0) {
      clearPendingArchivePurge();
      const expectsImages = purgeable.some(
        entry => entry.status === 'completed' && (entry.images?.length ?? 0) > 0
      );
      return {
        archived: 0,
        purged: 0,
        kept: kept.length,
        skipped: true,
        zipCount: 0,
        message: [
          expectsImages
            ? 'Archive failed (no images in ZIP) — nothing was deleted.'
            : 'Archive failed — nothing was deleted.',
          ready.leftOutMessage ?? '',
        ]
          .filter(Boolean)
          .join(' '),
      };
    }

    return await finishDownloadAndPurge({
      jobId,
      listedIds: purgeable.map(entry => entry.id),
      ready,
      keptCount: kept.length,
      heldCount: held.length,
      downloadName: ready.downloadName || downloadName,
      imageCount: ready.imageCount,
      removeEntries: options.removeEntries,
      readCurrent: options.readCurrent,
      confirmSaved: options.confirmSaved,
      onProgress: options.onProgress,
      downloadArchive: options.downloadArchive,
    });
  } catch (error) {
    // Leave pending in sessionStorage so a remount can resume after refresh.
    throw error;
  }
}
