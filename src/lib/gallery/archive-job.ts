import { tooLargeLeftOutMessage } from '../storage/backup-left-out-notes';
import 'server-only';

/**
 * Server-staged gallery archive jobs: stage files under the data dir, stream
 * one ZIP to disk, expose progress for Archive & purge.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fetchEngineOutputBuffer } from '../engine/output-fetch';
import { comfyReaderForOwner, isComfyFileRefused } from '../comfyui/file-read-server';
import { getComfyUiBaseUrl } from '../comfyui/client';
import { stripEmptyComfyUiRuntime } from '../comfyui/config';
import { comfySilent, withSourceReads } from '../comfyui/source-reads-server';
import { isGalleryImportEntry, keptCopyLeaving } from '../adult/kept-copy-server';
import {
  refreshPictureCheckReady,
  withPictureCheckState,
} from '../adult/picture-check-ready-server';
import {
  heldForPictureCheckOnly,
  untracedLeftOutMessage,
  waitsForServerCheck,
} from '../adult/untraced-waiting';
import { isOwnUploadAddress } from '../adult/tool-output-check';
import {
  adultHeldIndexFor,
  zipLeftOutNames,
  zipTakesThatStay,
  type AdultZipRefs,
} from './adult-held-server';
import { sha256Hex } from './adult-seal-server';
import type { PackedPicture } from '../adult/zip-leaving-server';
import { isOwnedEngineId } from '../engine/engine-file-owner-server';
import { adultHeldLeftOutMessage, couldNotCheckLeftOutMessage } from './adult-check';
import { archivePictureUrls, type GalleryArchiveEntryDescriptor } from './archive-job-client';
import { keptGalleryFileIndexes, readGalleryOriginalFile } from './media-store';
import { createZipFileFromDiskPaths, type ZipDiskEntry } from './zip-stream';
import { resolvePromptDataDir } from '../prompt/data-paths';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '../server/url-safety';

export type { GalleryArchiveEntryDescriptor } from './archive-job-client';
export { toArchiveEntryDescriptor } from './archive-job-client';

export type GalleryArchiveJobStatus =
  'queued' | 'fetching' | 'zipping' | 'ready' | 'downloaded' | 'error';

export type GalleryArchiveJobPhase = GalleryArchiveJobStatus;

export type GalleryArchiveJob = {
  id: string;
  ownerId: string;
  status: GalleryArchiveJobStatus;
  phase: GalleryArchiveJobPhase;
  progress: number;
  processed: number;
  total: number;
  imageCount: number;
  message: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
  downloadName: string;
  /** Gallery entry ids to purge after a successful download (client resume). */
  purgeEntryIds?: string[];
  /** The takes in it, checked again against the owner's adult list as it is downloaded. */
  adultRefs?: AdultZipRefs;
  /** Takes not (all) in the ZIP, so never purged for it: which, and how many and why. */
  leftOut?: GalleryArchiveLeftOut;
  /**
   * The ZIP is made and `purgeEntryIds` names only takes that are all in it. A job an earlier
   * version made doesn't have it, so its list can't be trusted for a purge.
   */
  purgeChecked?: boolean;
  /** Its downloads by the page's own id for each, the newest ones: whether each was sent whole. */
  downloads?: Record<string, GalleryArchiveDownload>;
};

export type GalleryArchiveDownload = {
  state: 'sending' | 'done' | 'stopped';
  /** Bytes sent so far. */
  sent: number;
  /** Why nothing was sent, where it is another try's turn. */
  message?: string;
  at: number;
};

export type GalleryArchiveLeftOut = { ids: string[]; message: string };

/** Takes whose pictures aren't all in the ZIP: they stay. */
function partlyInZipMessage(count: number): string {
  if (count <= 0) return '';
  return count === 1
    ? '1 take kept in the Gallery: not all of its pictures are in the ZIP.'
    : `${count} takes kept in the Gallery: not all of their pictures are in the ZIP.`;
}

const JOB_ID = /^[a-zA-Z0-9_-]{8,64}$/;
const JOB_TTL_MS = 60 * 60 * 1000;
const KEPT_DOWNLOADS = 20;
const runningJobs = new Set<string>();

function jobsRoot(): string {
  return path.join(resolvePromptDataDir(), 'gallery-archive-jobs');
}

function jobDir(jobId: string): string {
  return path.join(jobsRoot(), jobId);
}

function jobJsonPath(jobId: string): string {
  return path.join(jobDir(jobId), 'job.json');
}

function stagingDir(jobId: string): string {
  return path.join(jobDir(jobId), 'staging');
}

function archiveZipPath(jobId: string): string {
  return path.join(jobDir(jobId), 'archive.zip');
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

export function isValidGalleryArchiveJobId(id: string): boolean {
  return JOB_ID.test(id.trim());
}

export function readGalleryArchiveJob(jobId: string): GalleryArchiveJob | null {
  if (!isValidGalleryArchiveJobId(jobId)) {
    return null;
  }
  const filePath = jobJsonPath(jobId.trim());
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as GalleryArchiveJob;
    if (!raw?.id || raw.id !== jobId.trim()) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function writeJob(job: GalleryArchiveJob): GalleryArchiveJob {
  const dir = jobDir(job.id);
  fs.mkdirSync(dir, { recursive: true });
  const next = { ...job, updatedAt: Date.now() };
  fs.writeFileSync(jobJsonPath(job.id), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function patchJob(jobId: string, patch: Partial<GalleryArchiveJob>): GalleryArchiveJob | null {
  const current = readGalleryArchiveJob(jobId);
  if (!current) {
    return null;
  }
  return writeJob({ ...current, ...patch, id: current.id, ownerId: current.ownerId });
}

export function createGalleryArchiveJob(input: {
  ownerId: string;
  total: number;
  downloadName?: string;
  purgeEntryIds?: string[];
  adultRefs?: GalleryArchiveJob['adultRefs'];
  leftOut?: GalleryArchiveLeftOut;
}): GalleryArchiveJob {
  const id = crypto.randomBytes(12).toString('hex');
  const stamp = Date.now();
  const purgeEntryIds = (input.purgeEntryIds ?? [])
    .map(value => value.trim())
    .filter(Boolean)
    .slice(0, 20_000);
  const job: GalleryArchiveJob = {
    id,
    ownerId: input.ownerId.trim() || '_global',
    status: 'queued',
    phase: 'queued',
    progress: 0,
    processed: 0,
    total: Math.max(0, input.total),
    imageCount: 0,
    message: 'Queued…',
    createdAt: stamp,
    updatedAt: stamp,
    downloadName:
      input.downloadName?.trim().replace(/\.zip$/i, '') || `gallery-archive-purge-${stamp}`,
    ...(purgeEntryIds.length > 0 ? { purgeEntryIds } : {}),
    ...(input.adultRefs ? { adultRefs: input.adultRefs } : {}),
    ...(input.leftOut?.ids.length ? { leftOut: input.leftOut } : {}),
  };
  fs.mkdirSync(stagingDir(id), { recursive: true });
  return writeJob(job);
}

function safeEntryFolder(index: number, promptId: string): string {
  const slug = (promptId || 'entry').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8) || 'entry';
  return `entry-${index + 1}-${slug}`;
}

function sanitizeArchiveFilename(name: string, fallback: string): string {
  // The ZIP writer skips a path with ".." in it.
  const trimmed = name
    .trim()
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\.{2,}/g, '.');
  return trimmed.slice(0, 120) || fallback;
}

function buildArchiveSidecar(entry: GalleryArchiveEntryDescriptor): Record<string, unknown> {
  return {
    positive: entry.prompt ?? '',
    negative: entry.negativePrompt ?? '',
    model: entry.model ?? 'unknown',
    tool: entry.tool,
    metadata: {
      promptId: entry.promptId,
      galleryEntryId: entry.id,
      comfyUrl: entry.comfyUrl,
      engineId: entry.engineId,
      status: entry.status,
      queuedAt: entry.queuedAt,
      completedAt: entry.completedAt,
      images: entry.images,
      characterId: entry.characterId,
      lookId: entry.lookId,
      favorite: entry.favorite,
      reviewRating: entry.reviewRating,
    },
  };
}

/**
 * A take left out of the ZIP that waits once for the server's own picture check (a job's output,
 * an old page pass, its kept copy), not as a file the app couldn't trace. Never throws (no).
 */
function waitsForServerCheckOnly(
  ownerId: string,
  entry: { id: string; promptId?: string; images?: GalleryArchiveEntryDescriptor['images'] }
): boolean {
  try {
    const index = adultHeldIndexFor(ownerId);
    const refs = [
      { entryId: entry.id, ...(entry.promptId ? { promptId: entry.promptId } : {}) },
      ...archivePictureUrls(entry.images ?? []).map(url => ({ url })),
    ];
    const holding = refs.filter(ref => index.held(ref));
    return holding.length > 0 && holding.every(ref => waitsForServerCheck(index, ref));
  } catch {
    return false;
  }
}

/** Where the app reads one of its pictures (readFromEngine), as its download asks about it again. */
function packedAddress(
  entry: GalleryArchiveEntryDescriptor,
  image: GalleryArchiveEntryDescriptor['images'][number]
): string {
  const engine = entry.engineId?.trim() ?? '';
  // One no longer set up is named all the same: a kept copy doesn't need it.
  let comfyUrl = entry.comfyUrl?.trim() ?? '';
  try {
    comfyUrl = getComfyUiBaseUrl(stripEmptyComfyUiRuntime({ apiUrl: entry.comfyUrl }));
  } catch {
    // Refused as an address: reading it says so.
  }
  const params = new URLSearchParams({
    filename: image.filename ?? '',
    subfolder: image.subfolder ?? '',
    type: image.type || 'output',
    ...(isOwnedEngineId(engine)
      ? { promptId: entry.promptId }
      : comfyUrl !== getComfyUiBaseUrl()
        ? { comfyUrl }
        : {}),
  });
  return `/api/${isOwnedEngineId(engine) ? engine : 'comfyui'}/view?${params}`;
}

/** One of its pictures as the engine has it, read to leave the app. Throws when it may not. */
async function readFromEngine(
  ownerId: string,
  entry: GalleryArchiveEntryDescriptor,
  image: GalleryArchiveEntryDescriptor['images'][number]
): Promise<Buffer | null> {
  const filename = sanitizeComfyViewFilename(image?.filename);
  if (!filename) return null;
  const fetched = await fetchEngineOutputBuffer({
    engineId: entry.engineId,
    engineUrl: entry.comfyUrl,
    promptId: entry.promptId,
    filename,
    subfolder: sanitizeComfyViewSubfolder(image.subfolder ?? ''),
    type: normalizeComfyViewType(image.type ?? 'output'),
    // Read as the archive's owner: a file they may not have (someone else's, or held for its
    // owner) is left out, as a missing one is (file-read-server.ts).
    reader: comfyReaderForOwner(ownerId),
    // Leaving the app: one no one could be traced to waits for its picture check.
    leaving: true,
  });
  return fetched?.buffer ?? null;
}

async function stageEntryImages(input: {
  jobId: string;
  ownerId: string;
  entry: GalleryArchiveEntryDescriptor;
  entryIndex: number;
}): Promise<
  | {
      diskEntries: ZipDiskEntry[];
      imageCount: number;
      /** Not every picture it has is among them: it must not be purged for this ZIP. */
      partly: boolean;
      pictures: PackedPicture[];
    }
  | 'waiting'
  | 'adult'
  | 'tooLarge'
> {
  const userId = input.ownerId === '_global' ? null : input.ownerId;
  // Listed before they are asked about, so none kept since is packed without having been.
  const kept = keptGalleryFileIndexes({ userId, entryId: input.entry.id }).originals;
  // The whole take is left out when one of its pictures may not leave, asked before any is read
  // (kept-copy-server.ts).
  const heldIndex = adultHeldIndexFor(input.ownerId);
  const notes: { tooLarge?: boolean } = {};
  const verdict = await keptCopyLeaving({
    owner: input.ownerId,
    entryId: input.entry.id,
    index: heldIndex,
    comfyUrl: getComfyUiBaseUrl(),
    sent: input.entry,
    notes,
  });
  if (verdict === 'adult') return notes.tooLarge ? 'tooLarge' : verdict;
  const images = input.entry.images ?? [];
  // Read once more for its check alone, since one that never ran or couldn't is only tried (again)
  // when its file is asked for.
  const askedFor = async (
    waiting: readonly GalleryArchiveEntryDescriptor['images'][number][]
  ): Promise<'waiting' | 'adult'> => {
    const comfyUrl = getComfyUiBaseUrl(stripEmptyComfyUiRuntime({ apiUrl: input.entry.comfyUrl }));
    for (const image of waiting) {
      if (comfySilent(comfyUrl)) break;
      try {
        await readFromEngine(input.ownerId, input.entry, image);
      } catch (error) {
        if (isComfyFileRefused(error) && error.reason === 'adult') return 'adult';
      }
    }
    return 'waiting';
  };
  // Those of its files the engine has are asked for now too, not only on the next try.
  if (verdict === 'waiting') return askedFor(images.filter((_, index) => !kept.includes(index)));
  // Its files by name, as the start of the ZIP asked.
  const heldFiles = archivePictureUrls(images).flatMap((url, index) =>
    heldIndex.held({ url }) ? [{ url, image: images[index]! }] : []
  );
  if (heldFiles.some(ref => !heldForPictureCheckOnly(heldIndex, ref))) return 'adult';
  if (heldFiles.length > 0) return askedFor(heldFiles.map(({ image }) => image));
  const folder = safeEntryFolder(input.entryIndex, input.entry.promptId);
  const entryDir = path.join(stagingDir(input.jobId), folder);
  fs.mkdirSync(entryDir, { recursive: true });

  const sidecarPath = path.join(entryDir, 'sidecar.json');
  fs.writeFileSync(sidecarPath, JSON.stringify(buildArchiveSidecar(input.entry), null, 2), 'utf8');

  const diskEntries: ZipDiskEntry[] = [
    { archivePath: `${folder}/sidecar.json`, diskPath: sidecarPath },
  ];
  let imageCount = 0;
  const listed = input.entry.images?.length ?? 0;
  // A picture kept past the ones it lists, or kept since it was asked about, isn't packed below,
  // and a purge would remove it too.
  const unlisted = keptGalleryFileIndexes({ userId, entryId: input.entry.id }).originals.some(
    index => index >= listed || !kept.includes(index)
  );

  if (input.entry.status !== 'completed' || listed === 0) {
    return { diskEntries, imageCount, partly: unlisted || listed > 0, pictures: [] };
  }
  const usedNames = new Set(['sidecar.json']);
  const pictures: PackedPicture[] = [];

  for (let imageIndex = 0; imageIndex < input.entry.images.length; imageIndex += 1) {
    const image = input.entry.images[imageIndex];
    if (!image) {
      continue;
    }
    let buffer: Buffer | null = null;

    // The server's own copy first, whether or not the page listed it: the engine may have given the
    // name to another picture since. One that is there but can't be read isn't replaced by that.
    const isKept = kept.includes(imageIndex);
    if (isKept) {
      try {
        const file = readGalleryOriginalFile({
          userId,
          entryId: input.entry.id,
          index: imageIndex,
        });
        if (file?.buffer?.length) {
          buffer = file.buffer;
        }
      } catch {
        // Not in the ZIP, so the take stays.
      }
    }

    if (!buffer && !isKept) {
      try {
        buffer = await readFromEngine(input.ownerId, input.entry, image);
      } catch (error) {
        if (isComfyFileRefused(error) && error.reason !== 'owner') {
          fs.rmSync(entryDir, { recursive: true, force: true });
          return error.reason;
        }
        buffer = null;
      }
    }

    if (!buffer?.length) {
      continue;
    }

    let outName = sanitizeArchiveFilename(
      image.filename || `output-${imageIndex + 1}`,
      `output-${imageIndex + 1}`
    );
    // Two of one name (from different folders): both go, neither over the other.
    while (usedNames.has(outName.toLowerCase())) outName = `${imageIndex + 1}-${outName}`;
    usedNames.add(outName.toLowerCase());
    const diskPath = path.join(entryDir, outName);
    fs.writeFileSync(diskPath, buffer);
    diskEntries.push({ archivePath: `${folder}/${outName}`, diskPath });
    pictures.push({
      url: packedAddress(input.entry, image),
      sha256: sha256Hex(buffer),
      ...(isKept ? { kept: imageIndex } : {}),
    });
    imageCount += 1;
  }

  return { diskEntries, imageCount, partly: unlisted || imageCount < listed, pictures };
}

export function runGalleryArchiveJob(
  jobId: string,
  entries: GalleryArchiveEntryDescriptor[]
): Promise<void> {
  return withSourceReads(() => buildArchive(jobId, entries));
}

async function buildArchive(
  jobId: string,
  entries: GalleryArchiveEntryDescriptor[]
): Promise<void> {
  if (runningJobs.has(jobId)) {
    return;
  }
  runningJobs.add(jobId);
  try {
    const job = readGalleryArchiveJob(jobId);
    if (!job) {
      return;
    }

    const total = entries.length;
    patchJob(jobId, {
      status: 'fetching',
      phase: 'fetching',
      total,
      processed: 0,
      progress: 0.01,
      message: `Fetching 0/${total}…`,
    });

    /** What each take put in it. */
    let packed: {
      id: string;
      diskEntries: ZipDiskEntry[];
      imageCount: number;
      pictures: PackedPicture[];
    }[] = [];
    let imageCount = 0;
    let expectsImages = false;
    const left = {
      waiting: new Set<string>(),
      /** Of `waiting`, takes that are the account's own uploads (said apart). */
      uploaded: 0,
      /** Of `waiting`, takes that are the account's own Gallery imports (said apart). */
      imported: 0,
      /** Of `waiting`, takes waiting once for the server's own picture check (said apart). */
      server: 0,
      adult: new Set<string>(),
      /** Has a file no check can read. */
      tooLarge: new Set<string>(),
      /** Couldn't be told just now. */
      unread: new Set<string>(),
      /** In the ZIP, but not with every picture. */
      partly: new Set<string>(),
    };

    const leaveOut = (
      entry: GalleryArchiveEntryDescriptor,
      why: 'waiting' | 'adult' | 'unread' | 'tooLarge'
    ) => {
      left[why].add(entry.id);
      if (why !== 'waiting') return;
      if (archivePictureUrls(entry.images ?? []).some(url => isOwnUploadAddress(url))) {
        left.uploaded += 1;
      } else if (isGalleryImportEntry(job.ownerId, entry.id)) {
        left.imported += 1;
      } else if (waitsForServerCheckOnly(job.ownerId, entry)) {
        left.server += 1;
      }
    };

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (entry.status === 'completed' && (entry.images?.length ?? 0) > 0) {
        expectsImages = true;
      }
      const staged = await stageEntryImages({
        jobId,
        ownerId: job.ownerId,
        entry,
        entryIndex: index,
      });
      if (typeof staged === 'string') {
        leaveOut(entry, staged);
      } else {
        packed.push({ id: entry.id, ...staged });
        imageCount += staged.imageCount;
        if (staged.partly) left.partly.add(entry.id);
      }
      const processed = index + 1;
      // Fetching is 0–85% of the job.
      const progress = clampProgress(0.01 + (processed / Math.max(1, total)) * 0.84);
      patchJob(jobId, {
        status: 'fetching',
        phase: 'fetching',
        processed,
        imageCount,
        progress,
        message: `Fetching ${processed}/${total}…`,
      });
    }

    // Asked once more as the download will ask, so the ZIP isn't refused for a take it could have
    // been made without.
    const packedOf = new Map(packed.map(its => [its.id, its.pictures]));
    const zipRefs = (job.adultRefs?.entries ?? []).flatMap(refs => {
      const pictures = packedOf.get(refs.entryId);
      return pictures ? [{ ...refs, packed: pictures }] : [];
    });
    const { stay: held, gone: fileGone } = await zipTakesThatStay(job.ownerId, zipRefs);
    for (const entry of entries) {
      const why = held.get(entry.id);
      if (!why) continue;
      packed = packed.filter(its => its.id !== entry.id);
      left.partly.delete(entry.id);
      leaveOut(entry, why);
    }
    imageCount = packed.reduce((sum, its) => sum + its.imageCount, 0);
    const allDiskEntries = packed.flatMap(its => its.diskEntries);

    // Said, and not purged. One that isn't in it at all isn't asked about again at the download.
    const leftIds = [...left.waiting, ...left.adult, ...left.tooLarge, ...left.unread];
    if (left.waiting.size > 0) await refreshPictureCheckReady();
    const namesOf = (why: 'adult' | 'waiting') =>
      zipLeftOutNames(
        job.ownerId,
        (job.adultRefs?.entries ?? []).filter(({ entryId }) => left[why].has(entryId)),
        why
      );
    const leftMessage = [
      job.leftOut?.message,
      left.adult.size > 0 ? adultHeldLeftOutMessage(left.adult.size) : '',
      await namesOf('adult'),
      tooLargeLeftOutMessage(left.tooLarge.size),
      withPictureCheckState(
        untracedLeftOutMessage(left.waiting.size, 'take', left.uploaded, left.imported, left.server)
      ),
      await namesOf('waiting'),
      couldNotCheckLeftOutMessage(left.unread.size, true, 'take'),
      left.unread.size > 0 && fileGone
        ? 'If this keeps happening, a file may be gone from ComfyUI.'
        : '',
      partlyInZipMessage(left.partly.size),
    ]
      .filter(Boolean)
      .join(' ');
    const stay = new Set([...leftIds, ...left.partly]);
    // What is really in it, for each download to ask about.
    const gone = new Set(leftIds);
    const adultRefs = { entries: zipRefs.filter(refs => !gone.has(refs.entryId)) };
    if (stay.size > 0) {
      patchJob(jobId, {
        leftOut: { ids: [...(job.leftOut?.ids ?? []), ...stay], message: leftMessage },
        purgeEntryIds: (job.purgeEntryIds ?? []).filter(id => !stay.has(id)),
      });
    }

    if (allDiskEntries.length === 0 && leftIds.length > 0) {
      const message = `${leftMessage} Nothing was archived or deleted.`;
      patchJob(jobId, { status: 'error', phase: 'error', progress: 0, error: message, message });
      return;
    }

    if (allDiskEntries.length === 0 || (expectsImages && imageCount === 0)) {
      const message = [
        expectsImages
          ? 'Archive failed (no images fetched) — nothing was deleted.'
          : 'Archive failed — nothing was deleted.',
        leftMessage,
      ]
        .filter(Boolean)
        .join(' ');
      patchJob(jobId, {
        status: 'error',
        phase: 'error',
        progress: 0,
        imageCount,
        error: message,
        message,
      });
      return;
    }

    const zipTotal = allDiskEntries.length;
    patchJob(jobId, {
      status: 'zipping',
      phase: 'zipping',
      progress: 0.86,
      processed: 0,
      message: `Zipping 0/${zipTotal}…`,
      imageCount,
    });

    const zipPath = archiveZipPath(jobId);
    let lastZipPatch = 0;
    const { fileCount } = await createZipFileFromDiskPaths(zipPath, allDiskEntries, {
      onProgress: ({ processed, total, bytesWritten }) => {
        const now = Date.now();
        // Throttle disk job.json writes (~2/s) while still yielding the event loop often.
        if (processed < total && now - lastZipPatch < 500) {
          return;
        }
        lastZipPatch = now;
        const gb = bytesWritten / (1024 * 1024 * 1024);
        const sizeLabel = gb >= 0.1 ? ` · ${gb.toFixed(1)} GB` : '';
        patchJob(jobId, {
          status: 'zipping',
          phase: 'zipping',
          processed,
          // Zipping occupies 86% → 99% of the overall bar.
          progress: clampProgress(0.86 + (processed / Math.max(1, total)) * 0.13),
          message: `Zipping ${processed}/${total}${sizeLabel}…`,
          imageCount,
        });
      },
    });

    if (fileCount !== zipTotal) {
      throw new Error('Archive failed (some files could not be added) — nothing was deleted.');
    }

    // Free staging files after ZIP is on disk.
    try {
      fs.rmSync(stagingDir(jobId), { recursive: true, force: true });
    } catch {
      // best-effort
    }

    patchJob(jobId, {
      status: 'ready',
      phase: 'ready',
      progress: 1,
      processed: total,
      imageCount,
      message: `Ready — ${total - leftIds.length} entries (${imageCount} image${imageCount === 1 ? '' : 's'}).`,
      purgeChecked: true,
      ...(job.adultRefs ? { adultRefs } : {}),
    });
  } catch (error) {
    patchJob(jobId, {
      status: 'error',
      phase: 'error',
      progress: 0,
      error: error instanceof Error ? error.message : 'Archive job failed.',
      message: error instanceof Error ? error.message : 'Archive job failed.',
    });
  } finally {
    runningJobs.delete(jobId);
  }
}

export function getGalleryArchiveZipPath(jobId: string): string | null {
  const job = readGalleryArchiveJob(jobId);
  if (!job || (job.status !== 'ready' && job.status !== 'downloaded')) {
    return null;
  }
  const zipPath = archiveZipPath(jobId);
  return fs.existsSync(zipPath) ? zipPath : null;
}

/** How far one download of the ZIP has got. The job's own status stays as it is. */
export function noteGalleryArchiveDownload(
  jobId: string,
  downloadId: string,
  download: Pick<GalleryArchiveDownload, 'state' | 'sent' | 'message'>
): void {
  const job = readGalleryArchiveJob(jobId);
  if (!job) return;
  const newest = Object.entries({
    ...job.downloads,
    [downloadId]: { ...download, at: Date.now() },
  })
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, KEPT_DOWNLOADS);
  patchJob(jobId, { downloads: Object.fromEntries(newest) });
}

/** The whole ZIP was sent (never called for one that stopped partway). */
export function markGalleryArchiveDownloaded(jobId: string): void {
  const status = readGalleryArchiveJob(jobId)?.status;
  if (status !== 'ready' && status !== 'downloaded') return;
  patchJob(jobId, {
    status: 'downloaded',
    phase: 'downloaded',
    message: 'Downloaded.',
  });
  // Cleanup after TTL so the file is available for a moment if the browser retries.
  const dir = jobDir(jobId);
  setTimeout(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }, JOB_TTL_MS).unref?.();
}

/**
 * A ZIP whose download was refused (a take in it withheld since it was made): it ends in error and
 * nothing is purged, so Archive & purge doesn't offer it again.
 */
export function markGalleryArchiveRefused(jobId: string, message: string): void {
  patchJob(jobId, {
    status: 'error',
    phase: 'error',
    error: message,
    message,
    purgeEntryIds: [],
  });
}

/**
 * A ZIP refused for now that couldn't be made again: it is kept as it is, and nothing (more) is
 * removed for it.
 */
export function keepGalleryArchiveForLater(jobId: string): void {
  patchJob(jobId, { purgeEntryIds: [] });
}

/** Clear purge ids after the client finishes removeEntries (stops auto-resume loops). */
export function markGalleryArchivePurgeComplete(jobId: string): GalleryArchiveJob | null {
  const current = readGalleryArchiveJob(jobId);
  if (!current) {
    return null;
  }
  return writeJob({
    ...current,
    purgeEntryIds: [],
    message: 'Purge complete.',
    updatedAt: Date.now(),
  });
}

/** Newest ready/downloaded job for an owner that still has a ZIP + purge ids. */
export function findResumableGalleryArchiveJob(ownerId: string): GalleryArchiveJob | null {
  const root = jobsRoot();
  if (!fs.existsSync(root)) {
    return null;
  }
  let best: GalleryArchiveJob | null = null;
  for (const name of fs.readdirSync(root)) {
    if (!isValidGalleryArchiveJobId(name)) {
      continue;
    }
    const job = readGalleryArchiveJob(name);
    if (!job || job.ownerId !== ownerId) {
      continue;
    }
    if (job.status !== 'ready' && job.status !== 'downloaded') {
      continue;
    }
    if (!job.purgeEntryIds?.length || job.imageCount <= 0) {
      continue;
    }
    if (!getGalleryArchiveZipPath(job.id)) {
      continue;
    }
    if (!best || job.updatedAt > best.updatedAt) {
      best = job;
    }
  }
  return best;
}

/** Drop stale job dirs older than TTL (best-effort housekeeping). */
export function cleanupStaleGalleryArchiveJobs(now = Date.now()): number {
  const root = jobsRoot();
  if (!fs.existsSync(root)) {
    return 0;
  }
  let removed = 0;
  for (const name of fs.readdirSync(root)) {
    if (!isValidGalleryArchiveJobId(name)) {
      continue;
    }
    const job = readGalleryArchiveJob(name);
    const updatedAt = job?.updatedAt ?? 0;
    if (updatedAt && now - updatedAt < JOB_TTL_MS) {
      continue;
    }
    if (!job && now - fs.statSync(path.join(root, name)).mtimeMs < JOB_TTL_MS) {
      continue;
    }
    try {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      removed += 1;
    } catch {
      // ignore
    }
  }
  return removed;
}
