import 'server-only';

/**
 * Pictures backup: the files the JSON studio backup only names. One .tar holding the Gallery's
 * kept copies (gallery-media), the identity lock, and the ComfyUI pictures the Cast and plates
 * use. Export streams straight to the browser's download; restore uploads in chunks (the proxy
 * caps a request at 80 MB) to a staging file, then unpacks it into this server and its ComfyUI.
 * Paths in the archive carry no owner, so a backup from a signed-in server restores into a
 * server without sign-in (and the other way round).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { resolvePromptDataDir } from '../prompt/data-paths';
import { type ComfyFileRef } from './media-backup-refs';
import { askComfy, streamWithSourceReads, withSourceReads } from '../comfyui/source-reads-server';
import { noteComfyUpload } from '../comfyui/file-owner-server';
import { adultHoldAllIndex, type AdultHeldIndex } from '../gallery/adult-check';
import { holdsOwedInMemoryStamp, reportAdultRegisterUnreadable } from '../sqlite/adult-held';
import { studioDbStamp } from '../sqlite/studio-db';
import { isAuthEnabled } from '../auth/store';
import { unusedGalleryMedia } from '../gallery/media-cleanup-server';
import { givingWay } from '../server/give-way';
import { mayBeUntracedAddress } from '../adult/untraced-egress-server';
import { isOwnUploadAddress } from '../adult/tool-output-check';
import {
  heldForPictureCheckOnly,
  keptWithoutEntryMessage,
  untracedLeftOutThenMessage,
  waitsForServerCheck,
} from '../adult/untraced-waiting';
import { keptGalleryFileIndexes } from '../gallery/media-store';
import { galleryEntryIdsFor } from '../sqlite/gallery';
import { forgetComfyInputSha } from '../sqlite/comfy-file-owners';
import {
  identityLockVerdict,
  isGalleryImportEntry,
  keptCopyVerdict,
  withEveryListOfKept,
  type LeavingVerdict,
} from '../adult/kept-copy-server';
import { onlyNotChecked } from '../adult/shared-lists-server';
import { lastModifiedMs } from '../gallery/adult-seal-server';
import {
  comfyFileWriteAccess,
  comfyReaderForOwner,
  isComfyFileRefused,
  readComfyFileFor,
  type ComfyFileLoaded,
  type ComfyReader,
} from '../comfyui/file-read-server';
import {
  comfyHasFile,
  hasComfyInputCopy,
  keepComfyInputCopy,
  readComfyInputCopy,
} from '../comfyui/input-store-server';
import { markArrived, markNewContent } from '../adult/kept-file-content-server';
import { keptUnusedLeftOutMessage, tooLargeLeftOutMessage } from './backup-left-out-notes';
import { keptFileName, plainDetails } from './kept-file-names';
import {
  keptGroups,
  readExactly,
  restoreKeptGroup,
  type ArchiveFile,
  type MarkRestored,
} from './media-restore-files-server';
import { restoreLeftNote, unknownFilesNote, type RestoreLeft } from './media-restore-notes';
import {
  TAR_BLOCK,
  readPaxPath,
  readTarHeader,
  tarEnd,
  tarFileHeader,
  tarPadding,
} from './tar-format';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const SAFE_OWNER = /^[A-Za-z0-9._-]{1,128}$/;
const MANIFEST = 'castcut-media-backup.json';
/** A Cast bundle's own data (Cast file v2): the record, its Story, Day plan and Gallery entries. */
export const CAST_BUNDLE_DATA = 'castcut-cast.json';
const MAX_CAST_DATA_BYTES = 64 * 1024 * 1024;
const MAX_DETAILS_BYTES = 1024 * 1024;
/** Node reads no larger file in one piece, so no check of one can run. */
const MAX_CHECKED_BYTES = 2 ** 31 - 1;

export function mediaBackupOwner(userId?: string | null): string {
  const raw = userId?.trim() || '_global';
  return SAFE_OWNER.test(raw) && raw !== '.' && raw !== '..' ? raw : '_global';
}

function dataRoot(): string {
  return resolvePromptDataDir();
}

function* walkFiles(root: string, onUnread: () => void, rel = ''): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch (error) {
    // No such folder: nothing was ever kept there.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onUnread();
    return;
  }
  for (const entry of entries) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walkFiles(root, onUnread, child);
    else if (entry.isFile()) yield child;
  }
}

/** An open file's first `size` bytes; it stays open. Returns whether they could all be read. */
async function* fileBytes(
  handle: fs.promises.FileHandle,
  size: number
): AsyncGenerator<Uint8Array, boolean> {
  let sent = 0;
  try {
    for await (const chunk of handle.createReadStream({
      start: 0,
      end: size - 1,
      autoClose: false,
    })) {
      const bytes = chunk as Buffer;
      sent += bytes.length;
      yield bytes;
    }
  } catch {
    // It broke off: the pad below keeps the archive readable.
  }
  if (sent >= size) return true;
  // A file that shrank while being read still has to fill the size its header promised.
  yield new Uint8Array(size - sent);
  return false;
}

export type MediaBackupCounts = {
  galleryFiles: number;
  identityFiles: number;
  comfyFiles: number;
  comfyMissing: number;
  /** Pictures left out: takes the adult check hasn't passed (adult-check.ts). */
  adultHeldLeftOut?: number;
  /** Pictures left out because it couldn't be told just now whether they may leave. */
  couldNotCheckLeftOut?: number;
  /** Pictures left out until their picture check passes (no one could be traced to them). */
  untracedWaitingLeftOut?: number;
  /** Pictures left out that no Gallery entry is left of and nothing uses: not checked either. */
  unusedLeftOut?: number;
  /** Takes left out for a file no check can read. */
  tooLargeLeftOut?: number;
  /** Files left out: not a name the app gives a kept file. */
  unknownFilesLeftOut?: number;
  /** Pictures in it that no Gallery entry is left of. */
  withoutGalleryEntry?: number;
  /** The adult check record could not be read: every picture was left out. */
  adultRegisterUnreadable?: true;
};

/** How a backup came out: what its own list says, and what that list doesn't tell apart. */
export type MediaBackupReport = {
  counts: MediaBackupCounts;
  /** Of `comfyMissing`: ComfyUI didn't say it has no such file, so it may still be there. */
  comfyUnread: number;
  /** Files kept on this server that couldn't be read or are empty: not in it. */
  keptUnread: number;
  /** … that broke off or changed while they were read: in it, but damaged, so not counted as saved. */
  keptDamaged: number;
};

/** A ComfyUI file as the held list's address test reads it. */
export function comfyRefViewUrl(ref: ComfyFileRef): string {
  return `/view?${new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type }).toString()}`;
}

/** A ComfyUI file read for a backup, as the backup's owner may have it (it leaves the app). */
async function readBackupComfyFile(
  reader: ComfyReader,
  ref: ComfyFileRef,
  base: string,
  fetchImpl: FetchLike,
  /** What it read a moment ago: judged again, not asked for again. */
  read?: ComfyFileLoaded | null
): Promise<{
  bytes: Uint8Array | null;
  verdict: LeavingVerdict;
  unread?: boolean;
  read?: ComfyFileLoaded | null;
}> {
  /** It didn't say that it has no such file. */
  let unread = false;
  const params = new URLSearchParams({
    filename: ref.filename,
    subfolder: ref.subfolder,
    type: ref.type,
  });
  try {
    const got = await readComfyFileFor(
      reader,
      ref,
      // Leaving the app: a file no one could be traced to waits for its picture check.
      { comfyUrl: base, fetchImpl: fetchImpl as typeof fetch, leaving: true },
      async (): Promise<ComfyFileLoaded | null> => {
        if (read) return read;
        let fetched: Uint8Array | null = null;
        let modifiedMs: number | null = null;
        let contentType: string | null = null;
        try {
          await askComfy(base, async () => {
            const response = await fetchImpl(`${base}/view?${params.toString()}`, {
              signal: AbortSignal.timeout(60_000),
            });
            if (!response.ok) {
              unread = response.status !== 404;
              return;
            }
            const body = new Uint8Array(await response.arrayBuffer());
            // An empty file holds no picture: as one that is gone.
            if (body.length === 0) return;
            fetched = body;
            modifiedMs = lastModifiedMs(response.headers.get('last-modified'));
            contentType = response.headers.get('content-type');
          });
        } catch {
          fetched = null;
          unread = true;
        }
        // ComfyUI lost it (another install, a cleaned folder): the app's own copy.
        if (!fetched) {
          const copy = readComfyInputCopy(ref);
          // An empty copy holds no picture either.
          if (copy?.length) fetched = copy;
        }
        return fetched ? { bytes: fetched, modifiedMs, contentType } : null;
      }
    );
    return { bytes: got?.bytes ?? null, verdict: 'go', unread: !got && unread, read: got };
  } catch (error) {
    if (isComfyFileRefused(error) && (error.reason === 'adult' || error.reason === 'waiting')) {
      return { bytes: null, verdict: error.reason };
    }
    // Not this reader's (or unreadable): left out as a file the install doesn't have.
    return { bytes: null, verdict: 'go', unread: !isComfyFileRefused(error) };
  }
}

/** The Gallery entries with a kept copy on this server (their folders). */
function keptEntryIds(owner: string): string[] {
  try {
    return fs
      .readdirSync(path.join(/* turbopackIgnore: true */ dataRoot(), 'gallery-media', owner), {
        withFileTypes: true,
      })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
  } catch {
    return [];
  }
}

/**
 * Counts the kept pictures of folders no Gallery entry is left of (a Cast plate, what a deleted
 * take left): once their own check has passed they stay in a backup, which says how many. Until
 * then they are left out and counted as waiting, as any other picture is.
 */
function withoutEntryCounter(owner: string): (entryId: string) => number {
  const rows = galleryEntryIdsFor(owner === '_global' ? '' : owner);
  return entryId => {
    if (rows.has(entryId)) return 0;
    const files = keptGalleryFileIndexes({ userId: owner, entryId });
    return new Set([...files.originals, ...files.thumbs]).size;
  };
}

/**
 * What a backup about to start will leave out, and why — said when it starts (the archive decides
 * again as it is written). Starts the picture checks it is waiting for.
 */
export function mediaBackupLeavesOut(
  input: Parameters<typeof leavesOut>[0]
): ReturnType<typeof leavesOut> {
  return withSourceReads(() => leavesOut(input));
}

async function leavesOut(input: {
  owner: string;
  comfyUrl: string;
  comfyFiles: ComfyFileRef[];
  galleryEntryIds?: string[];
  /** The kept copies the page asking links to (media-cleanup-server.ts unusedGalleryMedia). */
  browserIds?: readonly string[];
  heldIndex: AdultHeldIndex;
  reader: ComfyReader;
  fetchImpl?: FetchLike;
  /** Aborted: no one waits for the answer, so it stops (throws). */
  signal?: AbortSignal;
}): Promise<{
  held: number;
  /** It couldn't be told whether these may leave. */
  notChecked: number;
  /** A file of one couldn't be read: another try can help. */
  again: boolean;
  waiting: number;
  /** Of `waiting`, the account's own uploads (said apart: tool-output-check.ts). */
  uploaded: number;
  /** Of `waiting`, the account's own Gallery imports (said apart). */
  imported: number;
  /** Of `waiting`, a take's kept copy or a job's output waiting once for the server's check. */
  server: number;
  comfyFiles: number;
  withoutEntry: number;
  /** Of `waiting`, the takes with no Gallery entry, and how many pictures they hold. */
  noEntry: number;
  noEntryPictures: number;
  /** Pictures with no Gallery entry that nothing uses: left out, their check not started. */
  unused: number;
  /** Takes with a file no check can read. */
  tooLarge: number;
}> {
  const { owner, comfyUrl } = input;
  const left = {
    held: 0,
    notChecked: 0,
    again: false,
    waiting: 0,
    uploaded: 0,
    imported: 0,
    server: 0,
    comfyFiles: 0,
    withoutEntry: 0,
    noEntry: 0,
    noEntryPictures: 0,
    unused: 0,
    tooLarge: 0,
  };
  const withoutEntry = withoutEntryCounter(owner);
  const nothingUses = input.galleryEntryIds
    ? new Set<string>()
    : await unusedGalleryMedia({ userId: owner, browserIds: input.browserIds });
  const count = (verdict: LeavingVerdict | 'not checked' | null) => {
    if (verdict === 'adult') left.held += 1;
    if (verdict === 'not checked') left.notChecked += 1;
    if (verdict === 'waiting') left.waiting += 1;
  };
  const asked = input.galleryEntryIds ? new Set(input.galleryEntryIds) : null;
  const entryIds = new Set([...(asked ?? []), ...keptEntryIds(owner)]);
  const heldIndex = await everyListOfBackup(input.heldIndex, {
    owner,
    entryIds: asked ?? entryIds,
    lock: !asked,
    comfyFiles: input.comfyFiles,
    signal: input.signal,
  });
  left.again = Boolean(heldIndex.unreadFile);
  const giveWay = givingWay();
  for (const entryId of entryIds) {
    if (asked && !asked.has(entryId)) continue;
    // Thousands of folders, and judging one hardly ever waits: the server's other requests get
    // their turn.
    await giveWay();
    input.signal?.throwIfAborted();
    const unused = nothingUses.has(entryId);
    const verdict = await keptCopyVerdict({ owner, entryId, index: heldIndex, comfyUrl, unused });
    if (verdict === 'waiting' && unused) {
      left.unused += withoutEntry(entryId);
      continue;
    }
    if (verdict === 'too large') {
      left.tooLarge += 1;
      continue;
    }
    count(verdict);
    if (verdict === 'waiting' && withoutEntry(entryId) > 0) {
      left.noEntry += 1;
      left.noEntryPictures += withoutEntry(entryId);
    } else if (verdict === 'waiting') {
      // A copy of a job's output waits for the server's own check of it, said as that.
      if (isGalleryImportEntry(owner, entryId)) left.imported += 1;
      else {
        const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
        if (waitsForServerCheck(adultHeldIndexFor(owner || null), { entryId })) left.server += 1;
      }
    }
    if (verdict === 'go') left.withoutEntry += withoutEntry(entryId);
  }
  if (!asked) count(identityLockVerdict(owner, heldIndex));
  const others = left.held + left.waiting + left.notChecked;
  const base = comfyUrl.replace(/\/+$/, '');
  for (const ref of input.comfyFiles) {
    await giveWay();
    input.signal?.throwIfAborted();
    const address = { url: comfyRefViewUrl(ref) };
    const held = heldIndex.held(address);
    if (onlyNotChecked(heldIndex, address)) count('not checked');
    else if (held && !heldForPictureCheckOnly(heldIndex, address)) count('adult');
    else if (held || mayBeUntracedAddress(address.url)) {
      const read = await readBackupComfyFile(input.reader, ref, base, input.fetchImpl ?? fetch);
      const verdict = held && read.verdict === 'go' ? 'waiting' : read.verdict;
      count(verdict);
      if (verdict !== 'waiting') continue;
      // The list as it is now: reading it has said what it waits for.
      const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
      if (isOwnUploadAddress(address.url)) left.uploaded += 1;
      else if (waitsForServerCheck(adultHeldIndexFor(owner || null), address)) left.server += 1;
    }
  }
  /** Of those, the ComfyUI files. */
  left.comfyFiles = left.held + left.waiting + left.notChecked - others;
  return left;
}

/**
 * The held list a backup is judged by: the account's own with every other list's word on what the
 * backup would carry, since what a picture was made from can be on another's. A list or a row that
 * can't be read holds everything.
 */
async function everyListOfBackup(
  index: AdultHeldIndex,
  carries: {
    owner: string;
    entryIds: Iterable<string>;
    lock: boolean;
    comfyFiles: readonly ComfyFileRef[];
    signal?: AbortSignal;
  }
): Promise<AdultHeldIndex> {
  try {
    return await withEveryListOfKept(index, carries.owner, {
      entryIds: carries.entryIds,
      lock: carries.lock,
      refs: carries.comfyFiles.map(ref => ({ url: comfyRefViewUrl(ref) })),
      signal: carries.signal,
    });
  } catch (error) {
    // The page went away: that isn't a list that can't be read.
    carries.signal?.throwIfAborted();
    reportAdultRegisterUnreadable(error, 'a backup');
    return adultHoldAllIndex();
  }
}

/**
 * Changes with what the lists are made of: what any process writes to the database, the holds that
 * wait in memory, and whether sign-in is on. Null: it can't be told.
 */
function decisionStamp(): string | null {
  try {
    return `${studioDbStamp()} ${holdsOwedInMemoryStamp()} ${isAuthEnabled()}`;
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a backup');
    return null;
  }
}

/** The file as it is on disk: another one there, or other contents, gives another text. */
const fileMark = (stat: fs.BigIntStats): string =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(' ');

/** fileMark of each file in this entry's folder ('': `root` itself), by its path from `root`. */
function entryFileMarks(root: string, entryId: string): Map<string, string> {
  const marks = new Map<string, string>();
  for (const rel of walkFiles(path.join(root, entryId), () => undefined)) {
    try {
      const stat = fs.statSync(path.join(root, entryId, rel), { bigint: true });
      marks.set(entryId ? `${entryId}/${rel}` : rel, fileMark(stat));
    } catch {
      // Gone since: it isn't sent.
    }
  }
  return marks;
}

type BackupVerdict = LeavingVerdict | 'not checked' | 'too large' | 'unused' | null;
type JudgedTake = {
  id: string;
  stamp: string | null;
  verdict: BackupVerdict;
  files: Map<string, string>;
};

/** The whole Pictures backup as one tar stream. */
export function mediaBackupTar(input: Parameters<typeof backupTar>[0]): AsyncGenerator<Uint8Array> {
  return streamWithSourceReads(backupTar(input));
}

async function* backupTar(input: {
  owner: string;
  comfyUrl: string;
  comfyFiles: ComfyFileRef[];
  /** Only these Gallery entries' kept copies, and no identity lock (a Cast bundle). */
  galleryEntryIds?: string[];
  /** The kept copies the page asking links to (leavesOut). */
  browserIds?: readonly string[];
  /** A Cast bundle's data file, written first. */
  castData?: string;
  fetchImpl?: FetchLike;
  /**
   * What may not leave as it starts (default: the owner's held list); such files are left out. The
   * lists are asked again as each file is written.
   */
  heldIndex?: AdultHeldIndex;
  /**
   * Who the backup is for: each ComfyUI file is read as /api/comfyui/view would give it to them
   * (file-read-server.ts). A file they may not have is left out as missing; one the adult verdict
   * refuses, as held.
   */
  reader: ComfyReader;
  /** Told once the whole archive is written: what is really in it. */
  report?: (report: MediaBackupReport) => void;
}): AsyncGenerator<Uint8Array> {
  const bundle = Array.isArray(input.galleryEntryIds);
  const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
  // Taken before the lists are read, so that it is theirs.
  const startStamp = decisionStamp();
  const startIndex = await everyListOfBackup(input.heldIndex ?? adultHeldIndexFor(input.owner), {
    owner: input.owner,
    entryIds: input.galleryEntryIds ?? keptEntryIds(input.owner),
    lock: !bundle,
    comfyFiles: input.comfyFiles,
  });
  /** The lists couldn't be read: the rest counts as not checked. */
  let stopped = startStamp === null;
  /** The held lists as they are now, for what is about to be judged. Null: they can't be read. */
  const listsNow = async (
    stamp: string | null,
    what: { entryIds?: string[]; lock?: boolean; comfyFiles?: ComfyFileRef[] }
  ): Promise<AdultHeldIndex | null> => {
    if (stopped) return null;
    if (stamp !== null && stamp === startStamp) return startIndex;
    const index =
      stamp === null
        ? null
        : await everyListOfBackup(adultHeldIndexFor(input.owner), {
            owner: input.owner,
            entryIds: what.entryIds ?? [],
            lock: what.lock ?? false,
            comfyFiles: what.comfyFiles ?? [],
          });
    if (index && !index.unreadable) return index;
    stopped = true;
    return null;
  };
  /** `judge` by the lists as they are now, and the stamp that was true before they were read. */
  const judgeNow = async (
    what: Parameters<typeof listsNow>[1],
    judge: (index: AdultHeldIndex) => BackupVerdict | Promise<BackupVerdict>
  ): Promise<{ stamp: string | null; verdict: BackupVerdict }> => {
    const stamp = decisionStamp();
    const index = await listsNow(stamp, what);
    return { stamp, verdict: index ? await judge(index) : 'not checked' };
  };
  let heldLeftOut = 0;
  /** Files it couldn't be told of. */
  let notChecked = 0;
  /** Files no one could be traced to, left out until their picture check lets them go. */
  let waitingLeftOut = 0;
  let tooLargeLeftOut = 0;
  const onlyEntries = bundle ? new Set(input.galleryEntryIds) : null;
  if (input.castData) {
    const bytes = new TextEncoder().encode(input.castData);
    yield tarFileHeader(CAST_BUNDLE_DATA, bytes.length, Date.now() / 1000);
    yield bytes;
    yield tarPadding(bytes.length);
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const base = input.comfyUrl.replace(/\/+$/, '');
  const leaveOut = (verdict: BackupVerdict) => {
    if (verdict === 'adult') heldLeftOut += 1;
    if (verdict === 'not checked') notChecked += 1;
    if (verdict === 'waiting') waitingLeftOut += 1;
    if (verdict === 'too large') tooLargeLeftOut += 1;
  };
  const withoutEntry = withoutEntryCounter(input.owner);
  const nothingUses = bundle
    ? new Set<string>()
    : await unusedGalleryMedia({ userId: input.owner, browserIds: input.browserIds });
  let unusedLeftOut = 0;
  let withoutEntryKept = 0;
  const counts: MediaBackupCounts = {
    galleryFiles: 0,
    identityFiles: 0,
    comfyFiles: 0,
    comfyMissing: 0,
  };
  let comfyUnread = 0;
  let keptUnread = 0;
  let unknownFiles = 0;
  let keptDamaged = 0;
  const onUnread = () => {
    keptUnread += 1;
  };
  const sections: Array<{
    prefix: 'gallery-media' | 'identity';
    key: 'galleryFiles' | 'identityFiles';
  }> = [
    { prefix: 'gallery-media', key: 'galleryFiles' },
    ...(bundle ? [] : [{ prefix: 'identity' as const, key: 'identityFiles' as const }]),
  ];
  // Only between two files, never between a file's last look and its header.
  const giveWay = givingWay();
  for (const section of sections) {
    const root = path.join(/* turbopackIgnore: true */ dataRoot(), section.prefix, input.owner);
    /** The take (or the identity lock, '') whose files are being written, as last judged. */
    let judged = null as JudgedTake | null;
    /** Of the take being written: its pictures counted as without an entry, and those written. */
    let counted = 0;
    let written = new Set<string>();
    /** Judge what this file is of, as it is now; one that may not go stays out from here on. */
    const judge = async (id: string): Promise<JudgedTake> => {
      const files = entryFileMarks(root, id);
      const said =
        section.prefix === 'identity'
          ? await judgeNow({ lock: true }, index => identityLockVerdict(input.owner, index))
          : await judgeNow({ entryIds: [id] }, async index => {
              const { owner } = input;
              const unused = nothingUses.has(id);
              const verdict = await keptCopyVerdict({
                owner,
                entryId: id,
                index,
                comfyUrl: base,
                unused,
              });
              return verdict === 'waiting' && unused ? 'unused' : verdict;
            });
      const first = judged?.id !== id;
      const now = { id, files, ...said };
      judged = now;
      if (section.prefix === 'gallery-media' && first) {
        written = new Set();
        counted = said.verdict === 'go' ? withoutEntry(id) : 0;
        withoutEntryKept += counted;
      }
      if (said.verdict !== 'go') stop(said.verdict);
      return now;
    };
    /** It stays out from here on; of its pictures, only those written already are in it. */
    const stop = (verdict: BackupVerdict) => {
      leaveOut(verdict);
      if (verdict === 'unused' && judged) unusedLeftOut += withoutEntry(judged.id);
      if (judged) judged = { ...judged, verdict };
      if (counted) withoutEntryKept += written.size - counted;
      counted = 0;
    };
    for (const rel of walkFiles(root, onUnread)) {
      const id = section.prefix === 'identity' ? '' : (rel.split('/')[0] ?? '');
      if (onlyEntries && !onlyEntries.has(id)) continue;
      await giveWay();
      const name = keptFileName(rel, section.prefix === 'identity');
      if (!name) {
        unknownFiles += 1;
        continue;
      }
      // A kept copy of a take the adult check hasn't passed never leaves (adult-check.ts), nor
      // one waiting for its picture check (kept-copy-server.ts). Counted by take.
      const known: JudgedTake = judged?.id === id ? judged : await judge(id);
      if (known.verdict !== 'go') continue;
      const filePath = path.join(root, rel);
      // Opened before its header is written: one that can't be read is left out, and said.
      const handle = await fs.promises.open(filePath, 'r').catch(() => null);
      try {
        // Looked at without a pause: what is decided here is written straight away.
        const statNow = () => {
          try {
            return handle && fs.fstatSync(handle.fd, { bigint: true });
          } catch {
            return null;
          }
        };
        let found = statNow();
        const stands = (by: JudgedTake) => found !== null && by.files.get(rel) === fileMark(found);
        // Asked again as it is written, when the lists or the file have changed: once, as asking
        // writes itself.
        if (found && (known.stamp === null || decisionStamp() !== known.stamp || !stands(known))) {
          const again = await judge(id);
          if (again.verdict !== 'go') continue;
          found = statNow();
          if (!stands(again)) {
            stop('not checked');
            continue;
          }
        }
        if (!handle || !found || found.size === BigInt(0)) {
          onUnread();
          continue;
        }
        const stat = { size: Number(found.size), mtimeMs: Number(found.mtimeMs) };
        if (name.part === 'meta') {
          // Its type and file name only, whatever else the file holds. (Read without a pause.)
          let details: Buffer | null = null;
          try {
            if (stat.size <= MAX_DETAILS_BYTES) details = fs.readFileSync(handle.fd);
          } catch {
            // Said below.
          }
          const plain = details && plainDetails(details);
          if (!plain) {
            onUnread();
            continue;
          }
          yield tarFileHeader(`${section.prefix}/${rel}`, plain.length, stat.mtimeMs / 1000);
          yield plain;
          yield tarPadding(plain.length);
          counts[section.key] += 1;
          continue;
        }
        yield tarFileHeader(`${section.prefix}/${rel}`, stat.size, stat.mtimeMs / 1000);
        const whole = yield* fileBytes(handle, stat.size);
        // Written over meanwhile: part of it can be the old file and part the new one.
        const after = await handle.stat({ bigint: true }).catch(() => null);
        if (whole && after?.size === found.size && after.mtimeNs === found.mtimeNs) {
          counts[section.key] += 1;
        } else keptDamaged += 1;
        written.add(String(name.index));
        yield tarPadding(stat.size);
      } finally {
        await handle?.close().catch(() => undefined);
      }
    }
  }

  const missing: string[] = [];
  for (const ref of input.comfyFiles) {
    await giveWay();
    const address = { url: comfyRefViewUrl(ref) };
    const last: { read?: Awaited<ReturnType<typeof readBackupComfyFile>> } = {};
    const judge = async (index: AdultHeldIndex): Promise<BackupVerdict> => {
      if (onlyNotChecked(index, address)) return 'not checked';
      const held = index.held(address);
      if (held && !heldForPictureCheckOnly(index, address)) return 'adult';
      const read = await readBackupComfyFile(input.reader, ref, base, fetchImpl, last.read?.read);
      last.read = read;
      // Held for its picture check: read all the same, so the check is asked for again.
      return held && read.verdict === 'go' ? 'waiting' : read.verdict;
    };
    let { stamp, verdict } = await judgeNow({ comfyFiles: [ref] }, judge);
    // ComfyUI can take long to answer: asked again as it is written, once, when the lists have
    // changed.
    if (verdict === 'go' && decisionStamp() !== stamp) {
      ({ stamp, verdict } = await judgeNow({ comfyFiles: [ref] }, judge));
    }
    if (verdict !== 'go') {
      leaveOut(verdict);
      continue;
    }
    const { bytes = null, unread } = last.read ?? {};
    if (!bytes) {
      counts.comfyMissing += 1;
      if (unread) comfyUnread += 1;
      missing.push(ref.subfolder ? `${ref.subfolder}/${ref.filename}` : ref.filename);
      continue;
    }
    const rel = [ref.type, ref.subfolder, ref.filename].filter(Boolean).join('/');
    yield tarFileHeader(`comfy/${rel}`, bytes.length, Date.now() / 1000);
    yield bytes;
    yield tarPadding(bytes.length);
    counts.comfyFiles += 1;
  }

  const allCounts: MediaBackupCounts = {
    ...counts,
    ...(heldLeftOut ? { adultHeldLeftOut: heldLeftOut } : {}),
    ...(notChecked ? { couldNotCheckLeftOut: notChecked } : {}),
    ...(waitingLeftOut ? { untracedWaitingLeftOut: waitingLeftOut } : {}),
    ...(unusedLeftOut ? { unusedLeftOut } : {}),
    ...(tooLargeLeftOut ? { tooLargeLeftOut } : {}),
    ...(unknownFiles ? { unknownFilesLeftOut: unknownFiles } : {}),
    ...(withoutEntryKept ? { withoutGalleryEntry: withoutEntryKept } : {}),
    ...(startIndex.unreadable ? { adultRegisterUnreadable: true } : {}),
  };
  const manifest = new TextEncoder().encode(
    JSON.stringify(
      {
        app: 'castcut',
        kind: bundle ? 'cast-bundle' : 'media-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        counts: {
          ...allCounts,
          ...(waitingLeftOut
            ? { untracedWaitingNote: 'Left out until the picture check passes.' }
            : {}),
        },
        // ComfyUI files the data names that the exporting install no longer had.
        missing: missing.slice(0, 200),
      },
      null,
      2
    )
  );
  yield tarFileHeader(MANIFEST, manifest.length, Date.now() / 1000);
  yield manifest;
  yield tarPadding(manifest.length);
  yield tarEnd();
  input.report?.({ counts: allCounts, comfyUnread, keptUnread, keptDamaged });
}

/* ---------- how a backup came out: in memory only, for the page that started it ---------- */

export type MediaBackupResult =
  { state: 'waiting' | 'writing' | 'stopped' } | { state: 'done'; message: string };

const RESULT_KEPT_MS = 60 * 60_000;
export const MEDIA_BACKUP_RESULTS_MAX = 200;
/** By the download's own random id (its ticket's), the oldest first. */
const results = new Map<string, { owner: string; result: MediaBackupResult; at: number }>();

function keepResult(id: string, owner: string, result: MediaBackupResult): void {
  const now = Date.now();
  results.delete(id);
  results.set(id, { owner, result, at: now });
  for (const [old, entry] of results) {
    const over = results.size > MEDIA_BACKUP_RESULTS_MAX;
    const past = entry.result.state !== 'writing' && now - entry.at > RESULT_KEPT_MS;
    if (over || past) results.delete(old);
  }
}

/** What starting a backup said of what it leaves out, and how many. */
export type MediaBackupSaid = {
  message: string;
  held: number;
  notChecked: number;
  waiting: number;
  unused?: number;
  tooLarge?: number;
};

/**
 * What is in the finished file, and what isn't and why, each apart. `said`: the start's words on
 * what is left out, kept unless the archive's own numbers differ. (Fewer withheld is no reason: the
 * start also counts what has no file here.)
 */
export function mediaBackupResultMessage(
  report: MediaBackupReport,
  said: MediaBackupSaid | null = null
): string {
  const { counts, comfyUnread, keptUnread, keptDamaged } = report;
  const some = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  const are = (count: number, one = 'is', many = 'are') => (count === 1 ? one : many);
  const gone = counts.comfyMissing - comfyUnread;
  const none: Omit<MediaBackupSaid, 'message'> = { held: 0, notChecked: 0, waiting: 0 };
  const { held, notChecked, waiting, unused = 0, tooLarge = 0 } = said ?? none;
  const heldNow = Math.max(counts.adultHeldLeftOut ?? 0, held);
  const differs =
    heldNow !== held ||
    (counts.couldNotCheckLeftOut ?? 0) !== notChecked ||
    (counts.untracedWaitingLeftOut ?? 0) !== waiting ||
    (counts.unusedLeftOut ?? 0) !== unused ||
    (counts.tooLargeLeftOut ?? 0) !== tooLarge;
  const saved = [
    some(counts.comfyFiles, 'ComfyUI picture'),
    some(counts.galleryFiles, 'Gallery file'),
    ...(counts.identityFiles ? [some(counts.identityFiles, 'identity file')] : []),
  ];
  return [
    `The server has written the file, with ${saved.join(', ')} in it. Let your browser finish saving it.`,
    gone
      ? `${some(gone, 'ComfyUI picture')} ${are(gone)} not in it: not found in ComfyUI for this account, or empty.`
      : '',
    comfyUnread
      ? `${some(comfyUnread, 'ComfyUI picture')} couldn’t be read, so ${are(comfyUnread, 'it is', 'they are')} not in it. Make the backup again once ComfyUI answers.`
      : '',
    keptUnread
      ? `${some(keptUnread, 'file')} kept on this server ${are(keptUnread)} not in it: empty, or couldn’t be read.`
      : '',
    unknownFilesNote(counts.unknownFilesLeftOut ?? 0),
    keptDamaged
      ? `${some(keptDamaged, 'file')} kept on this server broke off or changed while being read: ${are(keptDamaged, 'its copy', 'their copies')} in the backup ${are(keptDamaged)} damaged.`
      : '',
    differs
      ? [
          leftOutOfBackupMessage({ ...counts, adultHeldLeftOut: heldNow }),
          keptWithoutEntryMessage(counts.withoutGalleryEntry ?? 0),
        ]
          .filter(Boolean)
          .join(' ')
      : (said?.message ?? ''),
  ]
    .filter(Boolean)
    .join(' ');
}

/** The download of a ticket, remembering how it ends. */
export function mediaBackupDownload(
  id: string,
  input: Omit<Parameters<typeof mediaBackupTar>[0], 'report'>,
  said: MediaBackupSaid | null = null
): ReadableStream<Uint8Array> {
  const { owner } = input;
  keepResult(id, owner, { state: 'writing' });
  async function* pieces() {
    // Cancelled, or it failed: the browser has only a part of it.
    let result: MediaBackupResult = { state: 'stopped' };
    try {
      yield* mediaBackupTar({
        ...input,
        report: made => {
          result = { state: 'done', message: mediaBackupResultMessage(made, said) };
        },
      });
    } finally {
      keepResult(id, owner, result);
    }
  }
  const stream = Readable.from(pieces());
  // Cancelled before its first piece, `pieces` never ran.
  stream.once('close', () => {
    if (results.get(id)?.result.state === 'writing') keepResult(id, owner, { state: 'stopped' });
  });
  return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
}

/** How this download came out; null: not known, or another account's. */
export function readMediaBackupResult(id: string, owner: string): MediaBackupResult | null {
  const known = results.get(id);
  if (known) {
    const past = known.result.state !== 'writing' && Date.now() - known.at > RESULT_KEPT_MS;
    return known.owner === owner && !past ? known.result : null;
  }
  const ticket = tickets.get(id);
  return ticket && ticket.owner === owner && ticket.expires >= Date.now()
    ? { state: 'waiting' }
    : null;
}

/* ---------- export tickets: POST the file list, then a plain GET downloads ---------- */

type Ticket = {
  owner: string;
  comfyUrl?: string;
  comfyFiles: ComfyFileRef[];
  galleryEntryIds?: string[];
  browserIds?: readonly string[];
  castData?: string;
  filename?: string;
  said?: MediaBackupSaid;
  expires: number;
};
const tickets = new Map<string, Ticket>();

export function createMediaBackupTicket(ticket: Omit<Ticket, 'expires'>): string {
  const now = Date.now();
  for (const [id, entry] of tickets) if (entry.expires < now) tickets.delete(id);
  const id = crypto.randomUUID();
  tickets.set(id, { ...ticket, expires: now + 10 * 60_000 });
  return id;
}

export function takeMediaBackupTicket(id: string, owner: string): Ticket | null {
  const ticket = tickets.get(id);
  if (!ticket || ticket.expires < Date.now() || ticket.owner !== owner) return null;
  tickets.delete(id);
  return ticket;
}

/* ---------- restore: chunked upload to a staging file, then unpack ---------- */

const UPLOAD_ID = /^[0-9a-f-]{36}$/;

function stagingDir(): string {
  return path.join(/* turbopackIgnore: true */ dataRoot(), 'media-restore');
}

function stagingPath(id: string): string {
  if (!UPLOAD_ID.test(id)) throw new Error('Invalid upload id.');
  return path.join(stagingDir(), `${id}.tar`);
}

export function startMediaRestoreUpload(): string {
  fs.mkdirSync(stagingDir(), { recursive: true });
  // Leftovers from abandoned restores older than a day.
  const dayAgo = Date.now() - 86_400_000;
  for (const name of fs.readdirSync(stagingDir())) {
    const filePath = path.join(stagingDir(), name);
    try {
      if (fs.statSync(filePath).mtimeMs < dayAgo) fs.rmSync(filePath, { force: true });
    } catch {
      // ignore
    }
  }
  const id = crypto.randomUUID();
  fs.writeFileSync(stagingPath(id), new Uint8Array(0));
  return id;
}

/** Bytes the server holds for an upload (the client resumes from here). */
export function mediaRestoreUploadedBytes(id: string): number | null {
  try {
    return fs.statSync(stagingPath(id)).size;
  } catch {
    return null;
  }
}

/** Append one chunk at `offset`; a chunk already received is ignored. Returns bytes held. */
export function appendMediaRestoreChunk(id: string, offset: number, chunk: Uint8Array): number {
  const held = mediaRestoreUploadedBytes(id);
  if (held === null) throw new Error('Upload not found. Start again.');
  if (offset + chunk.length <= held) return held;
  if (offset !== held) throw new Error(`Upload is at ${held} bytes, not ${offset}.`);
  fs.appendFileSync(stagingPath(id), chunk);
  return held + chunk.length;
}

export type MediaRestoreJob = {
  id: string;
  state: 'running' | 'done' | 'failed';
  bytesTotal: number;
  bytesDone: number;
  galleryFiles: number;
  identityFiles: number;
  comfyUploaded: number;
  skipped: number;
  errors: string[];
  message?: string;
  /** A Cast bundle's data file (the browser adds the Cast from it). */
  castData?: string;
  /** Files the exporting install already lacked (from the archive's manifest). */
  missingAtExport?: string[];
  /** ComfyUI files left alone: a file of that name is not this account's alone (comfyFileWriteAccess). */
  notOwned?: number;
  /** ComfyUI files not written: it couldn't be told whether ComfyUI has one of that name. */
  notChecked?: number;
  /** What the exporting install left out of the backup, how many and why (its manifest). */
  leftOutAtExport?: string;
  missingCountAtExport?: number;
  /** What else of it isn't written here, or can't be checked, each apart (media-restore-notes.ts). */
  leftNote?: string;
};

const jobs = new Map<string, MediaRestoreJob>();

export function getMediaRestoreJob(id: string): MediaRestoreJob | null {
  return jobs.get(id) ?? null;
}

function safeRelative(rel: string): string | null {
  const parts = rel.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  for (const part of parts) {
    if (part === '.' || part === '..' || part.length > 255 || /[\\\x00-\x1f]/.test(part))
      return null;
  }
  return parts.join('/');
}

async function comfyUpload(
  fetchImpl: FetchLike,
  base: string,
  ref: ComfyFileRef,
  bytes: Uint8Array
): Promise<void> {
  // The name's noted content hash (comfy-file-owners.ts) is dropped before it is written: the file
  // is read again at queue time. Not dropped (throws): not written.
  forgetComfyInputSha(ref);
  const form = new FormData();
  form.set('image', new Blob([bytes as BlobPart]), ref.filename);
  form.set('type', ref.type);
  form.set('subfolder', ref.subfolder);
  // Same name the Cast and plates point at; only sent once ComfyUI said it has none (comfyHasFile).
  form.set('overwrite', 'true');
  const response = await fetchImpl(`${base}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`ComfyUI upload returned HTTP ${response.status}`);
}

/**
 * What a backup was made without, from its own counts, as a restore says it ("3 items were left
 * out when this backup was made, …"); '' when it left nothing out.
 */
export function leftOutOfBackupMessage(counts: unknown): string {
  const raw = (counts && typeof counts === 'object' ? counts : {}) as Record<string, unknown>;
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
  const held = count(raw.adultHeldLeftOut);
  const unchecked = count(raw.couldNotCheckLeftOut);
  return [
    held
      ? `${held} withheld ${held === 1 ? 'item was' : 'items were'} left out when this backup was made: the adult check hadn’t passed ${held === 1 ? 'it' : 'them'}.`
      : '',
    unchecked
      ? `${unchecked} could not be checked when this backup was made, so ${unchecked === 1 ? 'it was' : 'they were'} left out.`
      : '',
    untracedLeftOutThenMessage(count(raw.untracedWaitingLeftOut)),
    keptUnusedLeftOutMessage(count(raw.unusedLeftOut), true),
    tooLargeLeftOutMessage(count(raw.tooLargeLeftOut)),
  ]
    .filter(Boolean)
    .join(' ');
}

/** The ComfyUI pictures a backup's list says it lacked; '' when none, or it has no such number. */
export function missingFromBackupMessage(counts: unknown): string {
  const missing = (counts as { comfyMissing?: unknown } | null | undefined)?.comfyMissing;
  if (typeof missing !== 'number' || !Number.isSafeInteger(missing) || missing <= 0) return '';
  return missing === 1
    ? '1 ComfyUI picture is not in this backup: it was not found in ComfyUI for this account, empty, or couldn’t be read when the backup was made.'
    : `${missing} ComfyUI pictures are not in this backup: they were not found in ComfyUI for this account, empty, or couldn’t be read when the backup was made.`;
}

/** A number of an archive's own list; 0 when it isn't one. */
function countOf(counts: unknown, key: string): number {
  const value = (counts as Record<string, unknown> | null | undefined)?.[key];
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** The file ComfyUI has under this name; null: it couldn't be read. */
async function readComfyFileHere(
  fetchImpl: FetchLike,
  base: string,
  ref: ComfyFileRef
): Promise<Uint8Array | null> {
  try {
    const response = await fetchImpl(`${base}${comfyRefViewUrl(ref)}`, {
      signal: AbortSignal.timeout(120_000),
      redirect: 'manual',
    });
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/**
 * One ComfyUI picture of an archive. Other content here under its name (in ComfyUI, or the app's
 * own copy of a file ComfyUI lost) stays: 'differs'.
 */
async function restoreComfyFile(input: {
  owner: string;
  base: string;
  fetchImpl: FetchLike;
  ref: ComfyFileRef;
  read: () => Promise<Uint8Array>;
}): Promise<'added' | 'same' | 'differs' | 'notOwned' | 'notChecked'> {
  const { ref, fetchImpl, base } = input;
  const has = await comfyHasFile(fetchImpl, base, ref);
  // A file of this name another account owns is never written over (not in ComfyUI, not the app's
  // kept copy): left as it is, and counted. One that isn't known to be this account's alone is
  // written only when there is nothing under that name to overwrite.
  const access = comfyFileWriteAccess(comfyReaderForOwner(input.owner), ref);
  if (access === 'taken' || (access === 'untraced' && (has || hasComfyInputCopy(ref)))) {
    return 'notOwned';
  }
  // Written only once ComfyUI has said that it has none.
  if (has === null) return 'notChecked';
  const here = has ? await readComfyFileHere(fetchImpl, base, ref) : null;
  if (has && !here) return 'notChecked';
  const kept = readComfyInputCopy(ref);
  // An empty file is no picture, there or here.
  const mine = here?.length ? here : kept?.length ? kept : null;
  const bytes = await input.read();
  if (mine && !Buffer.from(mine).equals(bytes)) return 'differs';
  // The app keeps its own copy too, so the next ComfyUI switch needs no backup.
  if (!kept?.length) keepComfyInputCopy(ref, bytes);
  if (here?.length) return 'same';
  await comfyUpload(fetchImpl, base, ref, bytes);
  // Put back from this owner's backup: theirs (the owner rule, comfy-file-owners.ts).
  await noteComfyUpload(ref, input.owner);
  return 'added';
}

type ArchiveIndex = {
  gallery: ArchiveFile[];
  identity: ArchiveFile[];
  comfy: ArchiveFile[];
  /** A Cast bundle: its Cast data anywhere in it, or its manifest, says so. */
  bundle: boolean;
};

/**
 * Read a staged archive's list before anything is written: what kind it is and which files belong
 * together don't depend on their order in it, and one cut short changes nothing here.
 */
async function readArchive(
  handle: fs.promises.FileHandle,
  bytesTotal: number,
  job: MediaRestoreJob,
  fail: (name: string, error: unknown) => void
): Promise<ArchiveIndex> {
  const found: ArchiveIndex = { gallery: [], identity: [], comfy: [], bundle: false };
  let sawManifest = false;
  let position = 0;
  let longPath: string | null = null;
  while (position + TAR_BLOCK <= bytesTotal) {
    const header = readTarHeader(await readExactly(handle, position, TAR_BLOCK));
    if (!header) break;
    const bodyAt = position + TAR_BLOCK;
    position = bodyAt + header.size + tarPadding(header.size).length;
    if (!(bodyAt + header.size <= bytesTotal))
      throw new Error('The backup file ends early (upload incomplete?).');
    if (header.type === 'x') {
      longPath = readPaxPath(await readExactly(handle, bodyAt, header.size));
      continue;
    }
    const name = longPath ?? header.name;
    longPath = null;
    if (header.type !== '0' && header.type !== '\0') continue;
    if (name === MANIFEST) {
      sawManifest = true;
      try {
        const manifest = JSON.parse(
          new TextDecoder().decode(
            await readExactly(handle, bodyAt, Math.min(header.size, 1 << 20))
          )
        ) as { missing?: unknown; counts?: unknown; kind?: unknown };
        if (manifest.kind === 'cast-bundle') found.bundle = true;
        const leftOut = [
          missingFromBackupMessage(manifest.counts),
          leftOutOfBackupMessage(manifest.counts),
          unknownFilesNote(countOf(manifest.counts, 'unknownFilesLeftOut')),
        ]
          .filter(Boolean)
          .join(' ');
        if (leftOut) job.leftOutAtExport = leftOut;
        const missingCount = countOf(manifest.counts, 'comfyMissing');
        if (missingCount > 0) job.missingCountAtExport = missingCount;
        if (Array.isArray(manifest.missing)) {
          job.missingAtExport = manifest.missing.filter(
            (entry): entry is string => typeof entry === 'string'
          );
        }
      } catch {
        // An older manifest: no list.
      }
      continue;
    }
    if (name === CAST_BUNDLE_DATA) {
      if (header.size > MAX_CAST_DATA_BYTES)
        throw new Error('The Cast data in this bundle is too large.');
      job.castData = new TextDecoder().decode(await readExactly(handle, bodyAt, header.size));
      found.bundle = true;
      continue;
    }
    const slash = name.indexOf('/');
    const section = name.slice(0, slash);
    const rel = slash < 0 ? null : safeRelative(name.slice(slash + 1));
    if (!rel) {
      fail(name, new Error('unsafe path'));
      continue;
    }
    const file = { rel, at: bodyAt, size: header.size };
    if (section === 'gallery-media') found.gallery.push(file);
    else if (section === 'identity') found.identity.push(file);
    else if (section === 'comfy') found.comfy.push(file);
  }
  if (!sawManifest)
    throw new Error('This is not a complete Pictures backup (no manifest at the end).');
  return found;
}

/**
 * Unpack a staged backup or Cast bundle. It adds what this server lacks: a file here with other
 * content is never replaced, and is counted; one with the same content is skipped, so a rerun is
 * safe. What comes in gets a check of its own before it leaves (kept-file-content-server.ts).
 */
export async function runMediaRestore(input: {
  uploadId: string;
  owner: string;
  comfyUrl: string;
  fetchImpl?: FetchLike;
  job?: MediaRestoreJob;
}): Promise<MediaRestoreJob> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const file = stagingPath(input.uploadId);
  const bytesTotal = fs.statSync(file).size;
  const job: MediaRestoreJob = input.job ?? {
    id: input.uploadId,
    state: 'running',
    bytesTotal,
    bytesDone: 0,
    galleryFiles: 0,
    identityFiles: 0,
    comfyUploaded: 0,
    skipped: 0,
    errors: [],
  };
  job.bytesTotal = bytesTotal;
  const base = input.comfyUrl.replace(/\/+$/, '');
  const handle = await fs.promises.open(file, 'r');
  const fail = (name: string, error: unknown) => {
    if (job.errors.length < 50) {
      job.errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    const found = await readArchive(handle, bytesTotal, job, fail);
    const left: RestoreLeft = {
      differ: 0,
      onlySmall: 0,
      unknownNames: 0,
      details: 0,
      faceLock: found.bundle && found.identity.length > 0,
      notWritten: 0,
      tooLarge: 0,
    };
    const say = () => {
      job.leftNote = restoreLeftNote(left, found.bundle) || undefined;
    };
    const giveWay = givingWay();
    const mark: MarkRestored = ({ arrived, ...at }) =>
      (arrived ? markArrived : markNewContent)({ owner: input.owner, ...at });
    for (const [section, files, key] of [
      ['gallery-media', found.gallery, 'galleryFiles'],
      // A Cast bundle never sets the face lock.
      ['identity', found.bundle ? [] : found.identity, 'identityFiles'],
    ] as const) {
      const root = path.join(/* turbopackIgnore: true */ dataRoot(), section, input.owner);
      const { groups, unknownNames } = keptGroups(files, section === 'identity');
      left.unknownNames += unknownNames;
      for (const group of groups) {
        await giveWay();
        try {
          const put = await restoreKeptGroup(handle, group, root, mark);
          job[key] += put.written;
          job.skipped += put.present;
          if (put.details) left.details += 1;
          if (put.outcome === 'differs') left.differ += 1;
          if (put.outcome === 'onlySmall') left.onlySmall += 1;
          if (put.original > MAX_CHECKED_BYTES) left.tooLarge += 1;
        } catch (error) {
          left.notWritten += 1;
          fail(`${section}/${group.key}`, error);
        }
        for (const one of Object.values(group.files)) job.bytesDone += one.size;
        say();
      }
    }
    for (const one of found.comfy) {
      try {
        const parts = one.rel.split('/');
        const type = parts.shift();
        const filename = parts.pop();
        if ((type !== 'input' && type !== 'output') || !filename) throw new Error('unsafe path');
        const outcome = await restoreComfyFile({
          owner: input.owner,
          base,
          fetchImpl,
          ref: { type, subfolder: parts.join('/'), filename },
          read: () => readExactly(handle, one.at, one.size),
        });
        if (outcome === 'added') job.comfyUploaded += 1;
        else if (outcome === 'same') job.skipped += 1;
        else if (outcome === 'differs') left.differ += 1;
        else job[outcome] = (job[outcome] ?? 0) + 1;
      } catch (error) {
        left.notWritten += 1;
        fail(`comfy/${one.rel}`, error);
      }
      job.bytesDone += one.size;
      say();
    }
    say();
    job.state = 'done';
    job.bytesDone = bytesTotal;
    fs.rmSync(file, { force: true });
  } catch (error) {
    job.state = 'failed';
    job.message = error instanceof Error ? error.message : String(error);
  } finally {
    await handle.close();
  }
  return job;
}

/** Start unpacking in the background; poll getMediaRestoreJob. */
export function startMediaRestoreJob(input: {
  uploadId: string;
  owner: string;
  comfyUrl: string;
}): MediaRestoreJob {
  const running = jobs.get(input.uploadId);
  if (running?.state === 'running') return running;
  stagingPath(input.uploadId);
  const job: MediaRestoreJob = {
    id: input.uploadId,
    state: 'running',
    bytesTotal: 0,
    bytesDone: 0,
    galleryFiles: 0,
    identityFiles: 0,
    comfyUploaded: 0,
    skipped: 0,
    errors: [],
  };
  jobs.set(input.uploadId, job);
  void runMediaRestore({ ...input, job });
  return job;
}
