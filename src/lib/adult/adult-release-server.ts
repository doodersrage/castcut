/**
 * Server: the only step that lifts an adult hold a page asked to lift (P3, 2026-12-20). A Gallery
 * push that says `passed` (or carries no mark) only asks (adult-check.ts
 * nextAdultHeldRegisterWithAsks); an exit that meets an old page pass the server never confirmed
 * asks too (adult-held-server.ts adultHeldIndexFor). Each ask runs here, one at a time, in the
 * background:
 *
 * 1. The bytes that can leave: the entry's kept copies and its ComfyUI files, read by the server
 *    itself (its own configured ComfyUI — never an address the page named), each hashed. And every
 *    picture the hold itself names (hold-reads-server.ts holdNeeds), whatever the row names now.
 * 2. The strength needed: gate (the vision age gate) unless the record says picture (`n: 'p'`,
 *    set only by the server) and every job of these files is plain by the server's own record.
 * 3. Every readable source has a clear verdict of that strength (server-verdict-server.ts): the
 *    hold and what follows it come off, and the entry is marked confirmed. Any source withheld:
 *    the hold is raised to withheld. Otherwise the server asks its own check (the picture check,
 *    then the gate with its own questions — a clip on frames it picked from its own read) and
 *    writes what it found. A check that can't run leaves the hold with its reason.
 *
 * Nothing the page sent (its marks, its frames, its bare-skin or anatomy answers, its bytes) can
 * lift a hold here. Every picture of the take is read and passes, or the hold stays: one that can't
 * be read just now keeps it, and is asked about again with the next push or way out. A small copy
 * never stands for its picture; one the server can't find any more keeps its take held, and that is
 * said once.
 */

import 'server-only';

import {
  adultEntryHoldId,
  adultEntryMayLeave,
  adultFileKey,
  adultMediaKeys,
  entryIdOfHold,
  nextAdultHeldRegisterWithAsks,
  type AdultReleaseAsk,
} from '@/lib/gallery/adult-check';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import {
  ADULT_UNCONFIRMED_RECORD,
  adultHeldIndexForUser,
  adultPictureCheckHeld,
  adultUnconfirmedPassRegisterFor,
  adultUnconfirmedRootsOf,
  awaitOwnCheck,
  liftAdultHolds,
  onAdultReleaseAsked,
  raiseAdultHold,
  readAdultHeldRegister,
  sealAdultHold,
} from '@/lib/sqlite/adult-held';
import { readGalleryEntries, readGalleryEntryById } from '@/lib/sqlite/gallery';
import {
  keptGalleryFileIndexes,
  readGalleryOriginalFile,
  readGalleryThumbFile,
} from '@/lib/gallery/media-store';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { lastModifiedMs, sha256Hex } from '@/lib/gallery/adult-seal-server';
import { isEarlierAgePass } from './age-passes';
import {
  comfyFileOnlyAnothers,
  readComfyFileCheck,
  readStoredFileCheck,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { canonicalServiceAddress } from '@/lib/server/url-safety';
import { getStudioDb, inStudioWrite } from '@/lib/sqlite/studio-db';
import { replyShowsNobody } from './adult-appearance-gate';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import {
  isCleanClipReason,
  isCleanReadReason,
  isClipRead,
  nudityReadReason,
} from './nudity-classifier';
import type { PictureInput } from './nudity-classifier-server';
import {
  comfysSetUp,
  fileNameId,
  heldAt,
  heldNames,
  holdNeeds,
  proveHoldReads,
  takesWithoutComfy,
  type HoldNeeds,
} from './hold-reads-server';
import { FILE_CHANGED, SAW_NOBODY, sawNobodyIn } from './untraced-file-check';
import {
  endOwnWaitOnFullPass,
  fullCheckBySources,
  keptCopyFullCheck,
  noticeSawNobody,
  readPictureBytesNow,
  isClipName,
  restsOnOrdinary,
  staysWithOrdinary,
  waitsByAnotherVersion,
  waitsUnderAnotherName,
} from './untraced-file-check-server';
import { noModelAnswered, noteAdultModel, noteAdultReply } from './adult-check-model-server';
import { askAgainWaits } from './ask-again-wait';
import { askAboutStill } from './still-questions';
import { addServerNotice, hasServerNotice, setNumberedNotice } from '@/lib/sqlite/server-notices';
import {
  ageUnsettled,
  bareAnswerStands,
  gateAskedLately,
  gateFileKey,
  gateKeptKey,
  gateKeyOf,
  gateVerdictCovers,
  jobGraphRating,
  noUnderKey,
  judgeGateResult,
  judgeStillResult,
  markEntryConfirmed,
  GATE_BARE_PENDING_WHY,
  readFileJobIds,
  readGateVerdict,
  readPictureVerdict,
  refusedContents,
  refusedItself,
  unsettledContents,
  clothedSceneOf,
  sceneMustStayClothed,
  type ClothedScene,
  serverGateAsk,
  NOT_ORDINARY_WHY,
  ordinaryPass,
  stillAnswered,
  stillQuestionsFor,
  writeGateVerdict,
  writePictureClear,
  type GateAsked,
} from './server-verdict-server';

const FETCH_TIMEOUT_MS = 60_000;
const MAX_BYTES = 400 * 1024 * 1024;
/** What may move: a small copy of one is a single still of it. */
const MAY_MOVE = /\.(?:mp4|webm|mov|mkv|m4v|avi|gif|webp)$/i;
/** Asks waiting; more are dropped (asked again on the next push or exit). */
const QUEUE_MAX = 2000;

type Item = { tries?: number } & (
  | { kind: 'record'; owner: string; ask: AdultReleaseAsk }
  /** An old page pass (adultUnconfirmedPassRegisterFor): no record, its row only. */
  | { kind: 'unconfirmed'; owner: string; entryId: string }
);

/** A hold that changed while it was checked is asked about again at once, this often. */
const CHANGED_TRIES = 3;

const queue: Item[] = [];
/** The asks queued or running, by their key. */
const waiting = new Map<string, Item>();
let draining: Promise<void> | null = null;

const itemKey = (item: Item) =>
  `${item.kind}\u0000${item.owner}\u0000${item.kind === 'record' ? item.ask.id : item.entryId}`;

/** An ask for a hold that is asked about already: that one takes the names it brings. */
function addNames(known: Item, item: Item): void {
  if (known.kind !== 'record' || item.kind !== 'record') return;
  const names = new Map(namesOf(known.ask).map(file => [fileNameId(file), file]));
  for (const file of namesOf(item.ask)) names.set(fileNameId(file), file);
  known.ask = { ...known.ask, before: [...names.values()] };
}
const namesOf = (ask: AdultReleaseAsk) => [...ask.files, ...(ask.before ?? [])];

function enqueue(item: Item): void {
  const key = itemKey(item);
  const known = waiting.get(key);
  if (known) return addNames(known, item);
  if (queue.length >= QUEUE_MAX) return;
  waiting.set(key, item);
  queue.push(item);
  draining ??= drain();
}

/** The page asked for these held records to be lifted (a Gallery push). */
export function queueAdultReleases(owner: string, asks: readonly AdultReleaseAsk[]): void {
  for (const ask of asks) enqueue({ kind: 'record', owner, ask });
}

/**
 * A way out doesn't ask about one hold on every download: only once its wait is over
 * (ask-again-wait.ts).
 */
const exitAsks = askAgainWaits(QUEUE_MAX);

function enqueueFromExit(item: Item): void {
  const key = itemKey(item);
  if (!exitAsks.due(key)) return;
  exitAsks.started(key);
  enqueue(item);
}

/** An exit met a computed "waiting for the server's adult check" record: check its passes. */
export function queueUnconfirmedRelease(recordId: string): void {
  if (!recordId.startsWith(ADULT_UNCONFIRMED_RECORD)) return;
  const found = adultUnconfirmedRootsOf(recordId);
  if (!found) return;
  for (const entryId of found.roots) {
    enqueueFromExit({ kind: 'unconfirmed', owner: found.owner, entryId });
  }
}

/**
 * An exit met a held record whose Gallery row the page says may leave (its pass, or no mark): the
 * page's last word is asked again, so a hold whose check couldn't run then (or was lost to a
 * restart) isn't waiting for a push that may never come. Withheld records are never asked.
 * Never throws.
 */
export function queueHeldRecordRelease(owners: readonly string[], recordId: string): void {
  try {
    for (const owner of owners) {
      const record = readAdultHeldRegister(owner || null).entries[recordId];
      if (!record) continue;
      if (record.s === 'withheld') return;
      const row = recordId.startsWith('clip:')
        ? (readGalleryEntries(owner).find(entry => entry.promptId && entry.promptId === record.p) ??
          null)
        : readGalleryEntryById(owner, entryIdOfHold(recordId));
      if (!row?.id || !adultEntryMayLeave(row)) return;
      enqueueFromExit({
        kind: 'record',
        owner,
        ask: {
          id: recordId,
          entryId: row.id,
          files: (row.images ?? []).map(image => ({
            filename: image.filename,
            subfolder: image.subfolder,
            type: image.type,
          })),
        },
      });
      return;
    }
  } catch (error) {
    console.error('[adult-release] a held record was not asked about:', error);
  }
}

// Gallery pushes hand their asks here once this module is loaded (adult-held-server.ts loads it).
onAdultReleaseAsked(queueAdultReleases, queueUnconfirmedRelease, queueHeldRecordRelease);

/** Tests: wait until every queued ask has run. */
export async function adultReleasesIdle(): Promise<void> {
  while (draining) await draining;
}

/** Tests: forget what is queued. */
export function resetAdultReleasesForTests(): void {
  queue.splice(0);
  waiting.clear();
  withoutComfy.clear();
  exitAsks.clear();
}

async function drain(): Promise<void> {
  try {
    for (let item = queue.shift(); item; item = queue.shift()) {
      let changed = false;
      let noModel = false;
      const namesNow = () =>
        item.kind === 'record' ? new Set(namesOf(item.ask).map(fileNameId)).size : 0;
      const names = namesNow();
      try {
        const ended = await releaseOne(item);
        changed = ended === 'changed';
        noModel = ended === 'no model';
        // A save meanwhile brought another name of the hold's files.
        if (namesNow() !== names) changed = true;
      } catch (error) {
        console.error('[adult-release] a release ask failed (the hold stays):', error);
      } finally {
        waiting.delete(itemKey(item));
      }
      const tries = (item.tries ?? 0) + 1;
      if (changed && tries < CHANGED_TRIES) enqueue({ ...item, tries });
      // (One only a push asked about says nothing about the next way out.)
      else if (exitAsks.running(itemKey(item))) exitAsks.ended(itemKey(item), noModel);
    }
    noticeWithoutComfy();
  } finally {
    // In the same step as the last look: one that comes from here on starts it again.
    draining = null;
  }
}

/** Holds asked about that stay because no ComfyUI is known, or set up, for a picture of theirs. */
const withoutComfy = new Set<string>();

type Source = {
  /** The key its gate verdict is kept under. */
  gateKey: string;
  /** A ComfyUI file (its picture-check verdict is under its bare key); null for a kept copy. */
  file: ComfyFileRef | null;
  /** Or the file they are in (judgeFile). */
  bytes: PictureInput;
  sha256: string;
  /** When ComfyUI last wrote the file, as it says, and which ComfyUI. */
  modifiedMs?: number | null;
  comfyUrl?: string;
  /** Its place among the take's pictures. */
  index: number;
  /** A kept original, or its small copy. */
  small?: true;
};

/**
 * A ComfyUI file's bytes, read by the server itself (the background picture check). 'gone': ComfyUI
 * has no such file. 'unread': not just now, or too large.
 */
export async function readServerComfyFileBytes(
  file: ComfyFileRef
): Promise<Uint8Array | 'gone' | 'unread'> {
  const read = await readComfyFile(file, getComfyUiBaseUrl());
  return typeof read === 'object' ? read.bytes : read;
}

type FileRead = { bytes: Uint8Array; modifiedMs: number | null };

/** 'gone': that ComfyUI has no such file. 'unread': not just now, or too large. */
export async function readComfyFile(
  file: ComfyFileRef,
  comfyUrl: string
): Promise<FileRead | 'gone' | 'unread'> {
  try {
    const view = new URL(`${comfyUrl}/view`);
    view.searchParams.set('filename', file.filename ?? '');
    view.searchParams.set('subfolder', file.subfolder ?? '');
    view.searchParams.set('type', file.type || 'output');
    const response = await fetch(view.toString(), {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'manual',
    });
    if (response.status === 404) return 'gone';
    if (!response.ok) return 'unread';
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_BYTES) return 'unread';
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return 'unread';
    return { bytes, modifiedMs: lastModifiedMs(response.headers.get('last-modified')) };
  } catch {
    return 'unread';
  }
}

/** A picture's type, by its first bytes. */
export function mimeOf(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8')) return 'image/jpeg';
  if (head.slice(8, 12) === 'WEBP') return 'image/webp';
  return 'image/png';
}

/**
 * The entry's kept copies (original, else small copy, per index), read from the server's store. A
 * small copy beside its original only when the hold has its content too (`contents`).
 * null: there may be one that can't be read just now.
 */
function keptSources(owner: string, entryId: string, contents: readonly string[]): Source[] | null {
  const where = { userId: owner || null, entryId };
  let indexes: number[] = [];
  try {
    const kept = keptGalleryFileIndexes(where);
    indexes = [...new Set([...kept.originals, ...kept.thumbs])];
  } catch {
    return null;
  }
  const out: Source[] = [];
  for (const index of indexes) {
    const original = readGalleryOriginalFile({ ...where, index });
    const small =
      !original || contents.length > 0 ? readGalleryThumbFile({ ...where, index }) : null;
    if (!original && !small) return null;
    const add = (buffer: Buffer, copy: { small?: true }) => {
      const bytes = new Uint8Array(buffer);
      const sha256 = sha256Hex(bytes);
      if (copy.small && original && !contents.includes(sha256)) return;
      const gateKey = gateKeptKey(owner, entryId, index);
      out.push({ gateKey, file: null, bytes, sha256, index, ...copy });
    };
    if (original) add(original.buffer, {});
    if (small) add(small.buffer, { small: true });
  }
  return out;
}

/** Is anything this entry was made from still held on the server (apart from itself)? */
function sourcesHeld(owner: string, row: ComfyGalleryEntry | null, selfIds: Set<string>): boolean {
  if (!row) return false;
  const index = adultHeldIndexForUser(owner || null);
  const refs = [
    ...(row.parentGalleryEntryId ? [{ entryId: row.parentGalleryEntryId }] : []),
    ...(row.cutRecipe?.shots ?? []).flatMap(shot => [
      ...(shot?.entryId ? [{ entryId: shot.entryId }] : []),
      ...(shot?.url ? [{ url: shot.url }] : []),
      ...(shot?.pipUrl ? [{ url: shot.pipUrl }] : []),
    ]),
  ];
  return refs.some(ref =>
    (index.marks?.(ref) ?? []).some(mark => !selfIds.has(mark.id) && mark.state !== 'passed')
  );
}

/** Is the entry withheld by a hold other than the one being released? */
function withheldOtherwise(
  owner: string,
  entryId: string,
  row: ComfyGalleryEntry | null,
  selfIds: Set<string>
): boolean {
  const index = adultHeldIndexForUser(owner || null);
  const refs = [
    { entryId },
    ...(row?.promptId ? [{ promptId: row.promptId }] : []),
    ...(row?.images ?? [])
      .filter(image => image?.filename?.trim())
      .map(image => ({
        url: `/api/comfyui/view?${new URLSearchParams({
          filename: image.filename,
          subfolder: image.subfolder ?? '',
          type: image.type?.trim() || 'output',
        })}`,
      })),
  ];
  return refs.some(ref =>
    (index.marks?.(ref) ?? []).some(mark => !selfIds.has(mark.id) && mark.state === 'withheld')
  );
}

type Found = { state: 'clear' | 'withheld' | 'pending'; why: string };
type Need = {
  /** A clean picture read lets it go, a still once it was asked about as well. */
  picture: boolean;
  bare: boolean;
  /** A clean read is enough for a still too: no one speaks for it (stillNeedOf). */
  cleanGoes?: boolean;
  /** Made from an ordinary picture that isn't clearly adult: an adult one then stays. */
  ordinary?: boolean;
  /** Only a clip's own frames count, not a still's answer about it. */
  frames?: boolean;
} & ClothedScene;

/** Does the full check's stored answer under this key pass these bytes, on every question needed? */
function storedGatePass(key: string, sha256: string, need: Need): boolean {
  return stillAnswered(readGateVerdict(key, sha256), { full: !need.picture, bare: need.bare });
}

/** Is a stored clean read enough: does it say that it is a clip's, or the file's name? */
const cleanIsEnough = (
  row: { state: string; reason: string | null } | null,
  need: Need,
  names: readonly (string | null | undefined)[]
): boolean =>
  need.picture &&
  row?.state === 'clear' &&
  (!need.bare ||
    need.cleanGoes === true ||
    isCleanClipReason(row.reason) ||
    (names.length > 0 && names.every(isClipName)));

/** A stored pass, of the strength needed, for this file key and one of these contents. */
function storedFilePass(
  fileKey: string,
  contents: readonly string[],
  need: Need,
  names: readonly string[]
): boolean {
  return contents.some(
    sha256 =>
      storedGatePass(gateKeyOf(fileKey), sha256, need) ||
      (!unsettledContents().has(sha256) &&
        cleanIsEnough(readComfyFileCheck(fileKey, sha256), need, names))
  );
}

/** A stored pass, of the strength needed, for this content under any name. */
function storedContentPass(sha256: string, need: Need, names: readonly string[]): boolean {
  if (unsettledContents().has(sha256)) return false;
  const rows = getStudioDb()
    .prepare('SELECT file_key AS key, state, reason FROM comfy_file_checks WHERE sha256 = ?')
    .all(sha256) as { key: string; state: string; reason: string | null }[];
  return rows.some(row =>
    row.key.startsWith('gate:')
      ? storedGatePass(row.key, sha256, need)
      : !isEarlierAgePass(row) && cleanIsEnough(row, need, names)
  );
}

/** The reason of the file's own check, when that saw nobody in a picture that read as adult. */
function ownCheckSawNobody(file: ComfyFileRef, sha256: string): string | null {
  const key = adultFileKey(file);
  try {
    const reason = key ? readComfyFileCheck(key, sha256)?.reason : null;
    return reason && sawNobodyIn(reason) ? reason : null;
  } catch {
    return null;
  }
}

/** The gate's answers on one source, under every name of the take's pictures (`keys`). */
const answersOn = (source: Source, keys: readonly string[]) =>
  [...new Set([source.gateKey, ...keys])].flatMap(key => readGateVerdict(key, source.sha256) ?? []);

const ANOTHER_VERSION = 'another version of this picture was refused, or waits';
const ANOTHER_NAME = 'the same picture waits under another name';

/**
 * What the answers on record say of one source, nothing asked; null: a question is still open.
 * `keys`: every name the take's pictures have an answer under. Throws when what was refused can't be
 * read.
 */
function storedAnswer(source: Source, need: Need, keys: readonly string[]): Found | null {
  const known = answersOn(source, keys);
  const withheld = known.find(gate => gate.state === 'withheld');
  if (withheld) return { state: 'withheld', why: withheld.why };
  if (refusedItself(source.sha256))
    return { state: 'withheld', why: 'the same picture was withheld under another name' };
  // By that answer for as long as it stands: nothing is written down here for it.
  if (refusedContents().has(source.sha256) || waitsByAnotherVersion(source.sha256))
    return { state: 'pending', why: ANOTHER_VERSION };
  const differs = known.find(ageUnsettled);
  if (differs) return { state: 'pending', why: differs.why };
  const bare = known.find(
    gate => bareAnswerStands(gate) && (need.bare || gate.why === NOT_ORDINARY_WHY)
  );
  if (bare) {
    // (Not clearly adult is no matter of skin: as strict as when it is asked.)
    const no = bare.why === NOT_ORDINARY_WHY ? need.mustStayClothed : need.bareWithholds;
    return { state: no ? 'withheld' : 'pending', why: bare.why };
  }
  // It read as adult and nobody was seen in it, under any of its names: that answer stands, it
  // isn't asked again.
  const nobody = known.find(gate => gate.state === 'pending' && sawNobodyIn(gate.why));
  if (nobody) return { state: 'pending', why: nobody.why };
  const covering = known.find(
    gate =>
      gateVerdictCovers(gate, { clip: true, bare: false }) ||
      (!need.frames && stillAnswered(gate, { full: !need.picture, bare: need.bare }))
  );
  // Its own answers come first; a wait for the same picture under another name before any pass.
  const elsewhere: Found | null = waitsUnderAnotherName(source.sha256, [source.gateKey, ...keys])
    ? { state: 'pending', why: ANOTHER_NAME }
    : null;
  if (covering && !elsewhere) return { state: 'clear', why: covering.why };
  if (source.file) {
    const picture = readPictureVerdict(source.file, source.sha256);
    if (picture === 'withheld') return { state: 'withheld', why: 'the picture check withheld it' };
    const nobodyIn = ownCheckSawNobody(source.file, source.sha256);
    if (nobodyIn) return { state: 'pending', why: nobodyIn };
    if (elsewhere) return elsewhere;
    const key = adultFileKey(source.file)!;
    const read = picture === 'clear' ? readComfyFileCheck(key, source.sha256) : null;
    if (cleanIsEnough(read, need, [source.file.filename]))
      return { state: 'clear', why: 'the picture check cleared it' };
  }
  return elsewhere;
}

/**
 * The server's own verdict on one source, asking its checks when it has none yet. `keys`: every
 * name the take's pictures have an answer under (the same bytes are asked about once).
 */
async function judgeSource(source: Source, need: Need, keys: readonly string[]): Promise<Found> {
  const found = await judgeSourceItself(source, need, keys);
  if (found.state !== 'clear') return found;
  // An adult picture made from an ordinary one that isn't clearly adult stays, though it passed.
  const key = source.file && adultFileKey(source.file);
  const read = key ? readStoredFileCheck(key, source.sha256) : null;
  const adult = !(need.picture && (!read || isCleanReadReason(read.reason)));
  return (adult && need.ordinary) || staysWithOrdinary(adult, [source.sha256], key)
    ? { state: 'pending', why: MADE_FROM_ORDINARY }
    : found;
}
const MADE_FROM_ORDINARY = 'made from an ordinary picture that did not read as clearly adult';

async function judgeSourceItself(
  source: Source,
  given: Need,
  keys: readonly string[]
): Promise<Found> {
  const known = answersOn(source, keys);
  // (An age question alone doesn't take back that it didn't read as clearly adult.)
  const need = known.some(ordinaryPass) ? { ...given, bare: true } : given;
  const stored = storedAnswer(source, need, keys);
  const bare = known.some(gate => gate.state === 'withheld')
    ? undefined
    : known.find(bareAnswerStands);
  if (stored?.state === 'withheld' && bare && stored.why === bare.why) {
    try {
      writeGateVerdict(source.gateKey, source.sha256, 'withheld', [...bare.asked], bare.why);
    } catch {
      // Read again next time.
    }
  }
  if (stored) return stored;
  const lately = known.find(gate => gateAskedLately(gate));
  if (lately && !need.picture) return { state: 'pending', why: lately.why };
  // No verdict of the strength needed: the server's own checks, now.
  const read = await readPictureBytesNow(source.bytes);
  const changed = () => !(source.bytes instanceof Uint8Array || source.bytes.unchanged());
  if (changed()) return { state: 'pending', why: FILE_CHANGED };
  if (need.picture && read.flag === 'clean') {
    if (source.file) {
      const key = adultFileKey(source.file);
      try {
        if (key) writePictureClear(key, source.sha256, nudityReadReason(read));
      } catch {
        // read again next time
      }
    }
    // (Asked about both questions below: one that is no clip.)
    if (!need.bare || need.cleanGoes || isClipRead(read))
      return { state: 'clear', why: nudityReadReason(read) };
  }
  if (lately) return { state: 'pending', why: lately.why };
  /** The last answer: did a model give one? null: it wasn't asked. */
  let model: boolean | null = null;
  const put = async (input: Parameters<typeof serverGateAsk>[0]) => {
    const result = await serverGateAsk(input);
    model = result.available;
    if (model) noteAdultReply();
    return result;
  };
  const { askAboutClipFrames, frameReplyPasses } = await import('./clip-frame-gate-server');
  // A clip: the frames the server's own read scored highest (never the page's).
  const clip = await askAboutClipFrames(source.bytes, read.top ?? [], imageDataUrl =>
    put({ imageDataUrl, clothed: false })
  );
  let found: Found;
  let asked: GateAsked[];
  // "Nobody shown" on a picture that read as adult: held for another look, as the file's own check
  // holds it (untraced-file-check.ts).
  const sawNobody = (result: AdultGateVisionResult): Found | null =>
    read.flag === 'adult' && result.available && replyShowsNobody(result.reply)
      ? { state: 'pending', why: `${nudityReadReason(read)}; ${SAW_NOBODY}` }
      : null;
  if (clip) {
    asked = ['frames'];
    const seen = sawNobody(clip);
    if (seen) {
      found = seen;
    } else if (clip.available && frameReplyPasses(clip.reply)) {
      found = { state: 'clear', why: 'the adult check passed its frames' };
    } else {
      const judged = judgeGateResult(clip, { bare: false });
      found =
        judged.state === 'clear'
          ? { state: 'pending', why: 'the adult check did not pass its frames' }
          : judged;
    }
  } else {
    // A film's file is judged by its frames alone.
    if (!(source.bytes instanceof Uint8Array)) {
      return { state: 'pending', why: 'its frames could not be read' };
    }
    asked = need.bare ? ['age', 'bare'] : ['age'];
    const still = source.bytes;
    const imageDataUrl = `data:${mimeOf(still)};base64,${Buffer.from(still).toString('base64')}`;
    if (need.picture && need.bare && read.flag === 'clean') {
      const said = await askAboutStill({
        ask: question =>
          put({
            imageDataUrl,
            clothed: question === 'both',
            ...(question === 'ordinary' ? { ordinary: true } : {}),
          }),
        sha256: source.sha256,
        read: read.flag,
        readWhy: nudityReadReason(read),
        adult: false,
        mustStayClothed: need.mustStayClothed,
        bareWithholds: need.bareWithholds,
      });
      asked = said.asked;
      found = said;
    } else {
      const result = await put({ imageDataUrl, clothed: need.bare });
      // (Bare skin counts, whoever it did or didn't count.)
      const skin = need.bare && result.reply?.bare === 'yes';
      found =
        (skin ? null : sawNobody(result)) ??
        (await judgeStillResult({
          result,
          bare: need.bare,
          mustStayClothed: need.bareWithholds,
          sha256: source.sha256,
          askAge: () => put({ imageDataUrl, clothed: false }),
        }));
    }
  }
  if (changed()) return { state: 'pending', why: FILE_CHANGED };
  try {
    writeGateVerdict(source.gateKey, source.sha256, found.state, asked, found.why);
  } catch {
    // asked again next time
  }
  if (model !== null) noteAdultModel(model);
  // The file's own check may wait for this very answer.
  const own = source.file && adultFileKey(source.file);
  if (own && found.state === 'clear') {
    // (Its own check was asked about skin: so is this one.)
    const bare = known.some(gate => gate.state === 'pending' && gate.asked.has('bare'));
    endOwnWaitOnFullPass(own, source.sha256, bare);
  }
  return found;
}

/**
 * The server's own verdict on one file by itself, kept under its name: its stored answer, else its
 * checks now. No hold is written or taken off.
 */
export async function judgeFile(
  file: ComfyFileRef,
  bytes: PictureInput,
  need: Need
): Promise<Found> {
  const gateKey = gateFileKey(file)!;
  const sha256 = bytes instanceof Uint8Array ? sha256Hex(bytes) : bytes.sha256;
  return judgeSource({ gateKey, file, bytes, sha256, index: 0 }, need, [gateKey]);
}

/** Read from a file on record for another account only? (Never the app's own kept copy.) */
const isAnothers = (owner: string, { file }: Source): boolean =>
  file !== null && comfyFileOnlyAnothers(owner, file);

/**
 * A take stays held: the hashes of its pictures, as just read, go with its hold (sealAdultHold). A
 * kept copy goes under the picture it is a copy of (else the take's first file). `hashed`: the
 * hold has a picture's hash; without one it takes the first picture's, when it was read from where
 * that picture is (`its`). A file on record for another account only keeps its content out of this
 * hold, unless it is the one the server's own check refused (`refused`).
 */
async function keepPictures(
  owner: string,
  id: string,
  pictures: readonly ComfyFileRef[],
  sources: readonly Source[],
  hashed: boolean,
  its: (source: Source) => boolean,
  refused?: Source
): Promise<void> {
  const firstFile = pictures.find(file => adultFileKey(file));
  if (!firstFile) return;
  sealAdultHold(
    owner || null,
    id,
    sources
      .filter(source => source === refused || !isAnothers(owner, source))
      .map(source => ({
        file:
          source.file ??
          (adultFileKey(pictures[source.index] ?? {}) ? pictures[source.index]! : firstFile),
        sha256: source.sha256,
        first: !hashed && source.file === firstFile && its(source),
      }))
  );
  await proveHoldReads(
    owner,
    id,
    sources.flatMap(({ file, sha256, modifiedMs, comfyUrl }) =>
      file ? [{ file, sha256, modifiedMs, comfyUrl }] : []
    )
  );
}

/** What a Gallery row says of its pictures and its check: other than when it was read? */
const rowSays = (row: ComfyGalleryEntry | null) =>
  JSON.stringify(
    row && [
      row.promptId,
      row.images,
      row.adultCheck,
      row.parentGalleryEntryId,
      row.cutRecipe?.shots,
    ]
  );

/**
 * What the server asks itself of a take's pictures, and how strong an answer must be: by the jobs
 * on record for all of these files and the hold's own, the strictest first, and by what they and the
 * take were made from (full-check-sources-server.ts).
 */
function questionsFor(
  named: readonly ComfyFileRef[],
  rowPictures: readonly ComfyFileRef[],
  row: ComfyGalleryEntry | null,
  record: { p?: string; n?: 'p' } | undefined,
  needs: HoldNeeds | null
): Need {
  const fileKeys = new Set([...named.map(file => adultFileKey(file)!), ...(needs?.keys ?? [])]);
  const own = [...fileKeys].flatMap(readFileJobIds);
  const page = [row?.promptId, record?.p];
  if (needs) {
    own.push(...needs.jobs);
    // The row's job speaks for a file of it that has none on record.
    const unknown = rowPictures.some(file => !readFileJobIds(adultFileKey(file) ?? '').length);
    if (unknown && row?.promptId) own.push(row.promptId);
  }
  const jobs = { own, page };
  const all = [...page, ...own].filter(id => id?.trim());
  // Only a job recorded for these very files withholds for bare skin: not the row's, nor the hold's.
  const { mustStayClothed, bareWithholds } = clothedSceneOf({
    own: named.flatMap(file => readFileJobIds(adultFileKey(file)!)),
    page: all,
  });
  const above = [...fileKeys].map(fullCheckBySources);
  if (row) above.push(keptCopyFullCheck(row.id));
  return {
    picture:
      !above.some(need => need.full) &&
      record?.n === 'p' &&
      all.length > 0 &&
      all.every(id => jobGraphRating(id) === 'plain'),
    // A scene that must stay clothed is always asked about skin, whatever else its words say.
    bare: mustStayClothed || stillQuestionsFor(jobs).bare || above.some(need => need.bare),
    mustStayClothed,
    bareWithholds,
    ordinary:
      [...fileKeys].some(key => restsOnOrdinary(key)) ||
      Boolean(row && restsOnOrdinary(`e:${row.id}`)),
  };
}

/** Every name a take's pictures have an answer under. */
const answeredUnder = (named: readonly ComfyFileRef[], sources: readonly Source[]) => [
  ...named.flatMap(file => gateFileKey(file) ?? []),
  ...sources.map(source => source.gateKey),
];

/** After this many reads ComfyUI didn't answer, a run's end asks it for no more. */
const SILENT_READS = 2;

/**
 * A take's pictures and the app's copies of them, read for onlyConfirmationLeft. `unread`: one of
 * them wasn't, and no kept original of it stands for it.
 */
async function readForList(
  at: { owner: string; entryId: string },
  pictures: readonly ComfyFileRef[],
  needs: HoldNeeds | null,
  comfyUrl: string,
  silent: { count: number }
): Promise<{ sources: Source[]; unread: boolean }> {
  const own = needs?.own ?? [];
  const kept = keptSources(at.owner, at.entryId, needs?.contents ?? []);
  const sources: Source[] = [...(kept ?? [])];
  let unread = !kept;
  for (const [index, file] of pictures.entries()) {
    const gateKey = gateFileKey(file);
    const ask = gateKey && silent.count < SILENT_READS;
    const read = ask ? await readComfyFile(file, comfyUrl) : 'unread';
    if (ask && read === 'unread') silent.count += 1;
    if (gateKey && typeof read === 'object') {
      sources.push({ gateKey, file, ...read, sha256: sha256Hex(read.bytes), comfyUrl, index });
    } else if (
      !kept?.some(
        copy =>
          copy.index === index && !copy.small && (own.length === 0 || own.includes(copy.sha256))
      )
    ) {
      unread = true;
    }
  }
  return { sources, unread };
}

/**
 * Is the release step's confirmation all a take still waits for: every question that step would
 * ask of every picture of it already has the server's own stored yes, for the bytes there now? For
 * a run's list to check only (run-loop-server.ts): nothing is asked, written or let go. No to
 * anything else it waits for, and to anything that can't be read. Never throws.
 */
export async function onlyConfirmationLeft(
  owner: string | null,
  take: { promptId: string; urls: readonly string[] },
  /** The ComfyUI the run is on, as the server set it: with several, only that one has its files. */
  comfyUrl?: string,
  /** One for all takes of a run's end: how many reads ComfyUI didn't answer. */
  silent = { count: 0 }
): Promise<boolean> {
  const refs = [{ promptId: take.promptId }, ...take.urls.map(url => ({ url }))];
  /** The takes whose confirmation holds this one; null: something else does. */
  const waitsOn = () => {
    const index = adultHeldIndexForUser(owner);
    if (index.unreadable || !index.marks) return null;
    const found = new Map<string, { owner: string; entryId: string }>();
    for (const mark of refs.flatMap(ref => index.marks!(ref))) {
      const roots = adultUnconfirmedRootsOf(mark.id);
      const entryId = roots?.roots.length === 1 ? roots.roots[0]! : null;
      // Its own pass, not that of what it was made from.
      if (!roots || !entryId) return null;
      if (mark.id !== `${ADULT_UNCONFIRMED_RECORD}${roots.owner}\u0000${entryId}`) return null;
      found.set(mark.id, { owner: roots.owner, entryId });
    }
    return found.size > 0 ? found : null;
  };
  try {
    const before = waitsOn();
    if (!before) return false;
    const read = await Promise.all(
      [...before].map(async ([id, at]) => {
        const row = readGalleryEntryById(at.owner, at.entryId);
        const record = adultUnconfirmedPassRegisterFor(at.owner).entries[id];
        const needs = record ? holdNeeds(at.owner, id, record) : null;
        const pictures = (row?.images as ComfyFileRef[] | undefined) ?? [];
        const from = await readForList(
          at,
          pictures,
          needs,
          comfyUrl ?? getComfyUiBaseUrl(),
          silent
        );
        return { id, ...at, row, needs, pictures, ...from };
      })
    );
    // From here on nothing is waited for: all of it is as it is now.
    const now = waitsOn();
    if (!now || now.size !== before.size) return false;
    return read.every(({ id, owner: whose, entryId, row, needs, pictures, sources, unread }) => {
      const record = adultUnconfirmedPassRegisterFor(whose).entries[id];
      if (!now.has(id) || !record || !row || !needs || unread || sources.length === 0) return false;
      // What the hold is about is as it was read.
      if (JSON.stringify(holdNeeds(whose, id, record)) !== JSON.stringify(needs)) return false;
      if (rowSays(readGalleryEntryById(whose, entryId)) !== rowSays(row)) return false;
      if (adultPictureCheckHeld(readAdultHeldRegister(whose || null), entryId)) return false;
      if (sourcesHeld(whose, row, new Set([id]))) return false;
      // Every file and content its hold is about.
      const named = pictures.filter(file => adultFileKey(file));
      const files = named.map(file => adultFileKey(file)!);
      if (needs.untold || needs.keys.some(key => !files.includes(key))) return false;
      if (needs.own.length > 0 && !sources.some(({ sha256 }) => needs.own.includes(sha256)))
        return false;
      if (record.h && !sources.some(({ sha256 }) => sha256 === record.h)) return false;
      const names = answeredUnder(named, sources);
      if ([...files, ...names].some(noUnderKey)) return false;
      const need = questionsFor(named, pictures, row, record, needs);
      return sources.every(source => storedAnswer(source, need, names)?.state === 'clear');
    });
  } catch (error) {
    console.error('[adult-release] what a take waits for could not be read:', error);
    return false;
  }
}

/** 'no model': all it still waits for is an answer no model gave. */
async function releaseOne(item: Item): Promise<'changed' | 'no model' | void> {
  const owner = item.owner;
  const register = readAdultHeldRegister(owner || null);
  const recordId = item.kind === 'record' ? item.ask.id : null;
  const record = recordId ? register.entries[recordId] : undefined;
  if (recordId && !record) return;
  const entryId = item.kind === 'record' ? item.ask.entryId : item.entryId;
  // The server's own picture check withheld it: only that check decides.
  if (adultPictureCheckHeld(register, entryId)) return;
  const isClip = recordId?.startsWith('clip:') === true;
  let row: ComfyGalleryEntry | null = null;
  try {
    row = readGalleryEntryById(owner, entryId);
  } catch {
    return;
  }
  if (item.kind === 'unconfirmed' && row?.adultCheck?.state !== 'passed') return;
  // Made from something still held: it stays with it. Withheld by another hold: no check can
  // let it go here, so none is asked.
  // The holds being released: the record asked about, or an old pass's computed hold (any
  // record of its own in the register — withheld by a file, say — is not one of them).
  const selfIds = new Set(
    recordId ? [recordId] : [`${ADULT_UNCONFIRMED_RECORD}${owner}\u0000${entryId}`]
  );
  if (!isClip && sourcesHeld(owner, row, selfIds)) return;
  if (withheldOtherwise(owner, entryId, row, selfIds)) return;

  // 1. The bytes that can leave, read by the server.
  let needs: HoldNeeds | null = null;
  if (recordId) withoutComfy.delete(heldAt(owner, recordId));
  try {
    needs = recordId && record ? holdNeeds(owner, recordId, record) : null;
  } catch {
    return;
  }
  const keys = record ? new Set(record.k) : null;
  const rowPictures: ComfyFileRef[] = (
    isClip
      ? item.kind === 'record'
        ? item.ask.files
        : []
      : ((row?.images as ComfyFileRef[] | undefined) ??
        (item.kind === 'record' ? item.ask.files : []))
  ).filter(file => {
    // A clip's record names its own file: only that file is read for it.
    if (!isClip) return true;
    const key = adultFileKey(file);
    return !!key && !!keys?.has(key);
  });
  // The pictures the hold is about, by name.
  const held =
    needs && item.kind === 'record'
      ? await heldNames(owner, needs, [...rowPictures, ...namesOf(item.ask)])
      : null;
  const inRow = new Set(rowPictures.map(fileNameId));
  // The row's first, then what only the hold names: the app's copies go by their place in the row.
  const pictures = [
    ...rowPictures,
    ...(held?.names ?? []).flatMap(({ file }) => (inRow.has(fileNameId(file)) ? [] : [file])),
  ];
  const named = pictures.filter(file => adultFileKey(file));

  // 2. The strength needed, and the questions the server asks itself.
  const need = questionsFor(named, rowPictures, row, record, needs);
  const clipNames = named.map(file => file.filename ?? '');

  const contents = needs?.contents ?? [];
  const sources: Source[] = [];
  const kept = isClip ? [] : keptSources(owner, entryId, contents);
  // The pictures that weren't read: with one, the take stays held, whatever the others say.
  let unread = kept ? 0 : 1;
  // One the hold is about can't be read any more: not a ComfyUI that doesn't answer just now.
  let lost = false;
  // No ComfyUI is known, or set up any more, for one of them.
  let noComfy = false;
  /** The app's kept original of that very picture stands for it, by its own content only. */
  const originalStands = (index: number) =>
    kept?.some(
      copy =>
        copy.index === index &&
        !copy.small &&
        (!needs?.own.length || needs.own.includes(copy.sha256))
    ) === true;
  /** A pass on record for that file, for a content the server knows to be the hold's own. */
  const filePassed = (key: string) => storedFilePass(key, needs?.own ?? [], need, clipNames);
  /** Was it read from the ComfyUI that file of the hold is on? */
  const its = ({ file, comfyUrl }: Source) =>
    !!file &&
    held?.names.some(
      each =>
        fileNameId(each.file) === fileNameId(file) &&
        each.at?.some(at => canonicalServiceAddress(at) === canonicalServiceAddress(comfyUrl))
    ) === true;
  /** Each file is read once from each ComfyUI. */
  const reads = new Map<string, 'read' | 'gone' | 'unread'>();
  const read = async (file: ComfyFileRef, index: number, comfyUrl: string) => {
    const place = `${canonicalServiceAddress(comfyUrl)}|${index}|${fileNameId(file)}`;
    const known = reads.get(place) ?? (await readNow(file, index, comfyUrl));
    reads.set(place, known);
    return known;
  };
  const readNow = async (file: ComfyFileRef, index: number, comfyUrl: string) => {
    const gateKey = gateFileKey(file);
    if (!gateKey) return 'gone';
    const found = await readComfyFile(file, comfyUrl);
    if (typeof found === 'string') return found;
    const sha256 = sha256Hex(found.bytes);
    // Other bytes under the name now: not the content this hold is about.
    if (isClip && record?.h && record.h !== sha256) return 'gone';
    sources.push({ gateKey, file, ...found, sha256, comfyUrl, index });
    return 'read';
  };
  /**
   * A file whose ComfyUI isn't known: any that is set up may have it, and it counts by the hold's
   * own content only. 'gone': none has it. 'unread': one didn't answer.
   */
  const byContent = async (file: ComfyFileRef, index: number) => {
    const own = needs?.own ?? [];
    if (own.length === 0) return 'gone';
    if (sources.some(each => each.file && each.index === index && own.includes(each.sha256)))
      return 'read';
    const gateKey = gateFileKey(file);
    let state: 'gone' | 'unread' = 'gone';
    for (const comfyUrl of gateKey ? comfysSetUp() : []) {
      const found = await readComfyFile(file, comfyUrl);
      if (found === 'unread') state = 'unread';
      if (typeof found === 'string') continue;
      const sha256 = sha256Hex(found.bytes);
      if (!own.includes(sha256)) continue;
      sources.push({ gateKey: gateKey!, file, ...found, sha256, comfyUrl, index });
      return 'read';
    }
    return state;
  };
  const baseUrl = getComfyUiBaseUrl();
  const rowUnread = new Set<number>();
  for (const [index, file] of rowPictures.entries()) {
    if ((await read(file, index, baseUrl)) === 'read' || originalStands(index)) continue;
    const nowhere = held?.names.some(
      each => each.at === null && fileNameId(each.file) === fileNameId(file)
    );
    if (nowhere && (await byContent(file, index)) === 'read') continue;
    // A small copy says nothing for its picture: that needs a pass for what the hold knows it held.
    const key = adultFileKey(file);
    const copied = kept?.some(
      copy => copy.index === index && (!MAY_MOVE.test(file.filename?.trim() ?? '') || !copy.small)
    );
    if (copied && key && filePassed(key)) continue;
    unread += 1;
    rowUnread.add(index);
  }
  sources.push(...(kept ?? []));
  const leaving = sources.length;
  for (const { key, file, at } of held?.names ?? []) {
    const index = pictures.findIndex(each => fileNameId(each) === fileNameId(file));
    const results: string[] = [];
    for (const comfyUrl of at ?? []) results.push(await read(file, index, comfyUrl));
    if (!at) {
      const found = await byContent(file, index);
      results.push(found === 'gone' ? 'no ComfyUI' : found);
    }
    if (results.every(each => each === 'read')) continue;
    // One of the row's own is counted already.
    if (!rowUnread.has(index)) {
      if ((index < rowPictures.length && originalStands(index)) || filePassed(key)) continue;
      unread += 1;
    }
    if (results.includes('gone')) lost = true;
    if (results.includes('no ComfyUI')) noComfy = true;
  }
  for (const key of held?.lost ?? []) {
    if (filePassed(key)) continue;
    unread += 1;
    if (held?.noComfy) noComfy = true;
    else if (held?.asked) lost = true;
  }
  if (noComfy && recordId) withoutComfy.add(heldAt(owner, recordId));
  // Held with no file, job or content of its own: which picture it was held for can't be told.
  const nameless = needs?.untold === true && needs.keys.length === 0 && needs.jobs.length === 0;
  if (needs?.untold) {
    unread += 1;
    const original = nameless && kept?.some(copy => !copy.small) === true;
    if (held?.asked && (needs.keys.length > 0 || pictures.length > 0 || original)) lost = true;
  }
  if (leaving === 0) {
    if (lost) noticeHeldUnread(owner, entryId, nameless);
    return;
  }
  const answeredAs = answeredUnder(named, sources);

  // 3. Each source's verdict (the server's own).
  const results: Found[] = [];
  for (const source of sources) {
    // Each file by the jobs recorded for it, not by those of the others in its row.
    const key = adultFileKey(source.file ?? pictures[source.index] ?? {});
    const bareWithholds = need.bareWithholds && (!key || sceneMustStayClothed(readFileJobIds(key)));
    const found = await judgeSource(source, { ...need, bareWithholds }, answeredAs);
    results.push(found);
    if (found.state === 'withheld') break;
  }
  const refusedAt = results.findIndex(found => found.state === 'withheld');
  if (refusedAt >= 0) {
    const refused = sources[refusedAt]!;
    raiseAdultHold(owner || null, recordId ?? entryId, {
      ...(row?.promptId ? { p: row.promptId } : record?.p ? { p: record.p } : {}),
      k: [
        `e:${entryId}`,
        ...(row ? adultMediaKeys(row) : []),
        ...named.flatMap(file => adultFileKey(file) ?? []),
      ],
      h: (isAnothers(owner, sources[0]!) ? refused : sources[0]!).sha256,
    });
    if (!isClip)
      await keepPictures(owner, recordId ?? entryId, pictures, sources, true, its, refused);
    console.info(`[adult-release] a take was withheld by the server's own check`);
    if (results.some(found => found.why === GATE_BARE_PENDING_WHY))
      noticeBareReview(owner, entryId, 'withheld');
    return;
  }
  const waiting = results.find(found => found.state !== 'clear');
  // Every content the hold is known to have passed too, under every name.
  if (!waiting && contents.length > 0) {
    const passed = new Set(sources.map(source => source.sha256));
    const refused = refusedContents();
    const missing = contents.filter(
      sha256 => !passed.has(sha256) && !storedContentPass(sha256, need, clipNames)
    );
    if (missing.length > 0) {
      if (unread === 0) lost = true;
      unread += 1;
    } else if (contents.some(sha256 => refused.has(sha256))) {
      unread += 1;
    }
  }
  if (lost) noticeHeldUnread(owner, entryId, nameless);
  if (waiting) {
    console.info(`[adult-release] a hold stays: ${waiting.why}`);
    if (recordId && record && !isClip)
      await keepPictures(owner, recordId, pictures, sources, Boolean(record.h), its);
    if (results.some(found => bareAnswerStands(found) && found.why === GATE_BARE_PENDING_WHY))
      noticeBareReview(owner, entryId, 'waits');
    // Once per picture: its file, and the app's copy of it, have the same place in the take.
    const said = new Set<number>();
    results.forEach(({ why }, at) => {
      const { index, sha256 } = sources[at]!;
      if (!sawNobodyIn(why) || said.has(index)) return;
      said.add(index);
      noticeSawNobody(sha256, `take id: ${entryId}`);
    });
    const silent = results.every(({ state, why }) => state === 'clear' || noModelAnswered(why));
    return silent && unread === 0 ? 'no model' : undefined;
  }
  if (unread > 0) {
    console.info('[adult-release] a hold stays: a picture of it could not be read just now');
    if (recordId && record && !isClip)
      await keepPictures(owner, recordId, pictures, sources, Boolean(record.h), its);
    return;
  }
  // Only the record the checks were about is let go, with what it was made from. One that changed
  // while they ran is checked again.
  const followers = followersOf(owner, entryId);
  const letGo = inStudioWrite(() => {
    if (rowSays(readGalleryEntryById(owner, entryId)) !== rowSays(row)) return false;
    if (adultPictureCheckHeld(readAdultHeldRegister(owner || null), entryId)) return false;
    if (!isClip && sourcesHeld(owner, row, selfIds)) return false;
    if (withheldOtherwise(owner, entryId, row, selfIds)) return false;
    // What the hold is about, the hashes linked to it included.
    const now = recordId ? readAdultHeldRegister(owner || null).entries[recordId] : undefined;
    if (recordId && needs) {
      if (!now) return false;
      if (JSON.stringify(holdNeeds(owner, recordId, now)) !== JSON.stringify(needs)) return false;
    }
    if (recordId && !liftAdultHolds(owner || null, [recordId], register)) return false;
    if (!isClip) markEntryConfirmed(owner || null, entryId, sources[0]!.sha256);
    awaitOwnCheck(owner || null, followers.filter(heldOnlyForItsSource(owner)).map(holdIdOf));
    return true;
  });
  if (!letGo) {
    console.info('[adult-release] a hold stays: it changed while it was checked');
    // Asked about again only as a way out would (queueHeldRecordRelease): not once it is withheld,
    // nor when its row no longer says it may leave.
    const now = recordId ? readAdultHeldRegister(owner || null).entries[recordId] : undefined;
    const rowNow = readGalleryEntryById(owner, entryId);
    return now?.s !== 'withheld' && rowNow && adultEntryMayLeave(rowNow) ? 'changed' : undefined;
  }
  queueFollowers(owner, followers);
}

const holdIdOf = (row: ComfyGalleryEntry) => adultEntryHoldId(row.id);

/** No check of its own withheld it, and nothing else it was made from is held any more. */
const heldOnlyForItsSource =
  (owner: string) =>
  ({ id }: ComfyGalleryEntry): boolean => {
    const row = readGalleryEntryById(owner, id);
    if (!row) return false;
    const own = row.adultCheck;
    if (own?.state === 'withheld' && !own.inherited) return false;
    return !sourcesHeld(owner, row, new Set([holdIdOf(row)]));
  };

/**
 * What was made from an entry the server just let go (its clips, films cutting it): the page's
 * last word on them is asked again now, so a hold they kept only because of it doesn't wait for a
 * push that may never come (the page pushes only when its Gallery changes). Each is then checked
 * by the server itself, as any ask. Never throws.
 */
function queueFollowers(owner: string, followers: readonly ComfyGalleryEntry[]): void {
  try {
    if (followers.length === 0) return;
    const { asks } = nextAdultHeldRegisterWithAsks(
      readAdultHeldRegister(owner || null),
      followers,
      Date.now()
    );
    queueAdultReleases(owner, asks);
  } catch (error) {
    console.error('[adult-release] what was made from a released take was not asked about:', error);
  }
}

/** This owner's rows made from an entry: from it, or a film with a shot of it. Never throws. */
function followersOf(owner: string, entryId: string): ComfyGalleryEntry[] {
  try {
    const rows = readGalleryEntries(owner);
    const lifted = rows.find(row => row.id === entryId);
    const liftedUrls = new Set(
      (lifted?.images ?? [])
        .filter(image => image?.filename?.trim())
        .map(image =>
          adultFileKey({
            filename: image.filename,
            subfolder: image.subfolder ?? '',
            type: image.type?.trim() || 'output',
          })
        )
        .filter(Boolean)
    );
    const madeFrom = (row: ComfyGalleryEntry) =>
      row.parentGalleryEntryId?.trim() === entryId ||
      (row.cutRecipe?.shots ?? []).some(
        shot =>
          shot?.entryId === entryId ||
          [shot?.url, shot?.pipUrl].some(url => {
            const file = url ? comfyRefFromViewUrl(url) : null;
            const key = file ? adultFileKey(file) : null;
            return Boolean(key && liftedUrls.has(key));
          })
      );
    return rows.filter(row => row.id !== entryId && madeFrom(row));
  } catch (error) {
    console.error('[adult-release] what was made from a released take was not found:', error);
    return [];
  }
}

/**
 * The administrator's review list for a take kept held on a bare-skin "yes" (the server can't tell
 * its mood allows it), so it never waits unseen: one notice per take, owned by no one (with sign-in
 * only administrators read those: server-notices.ts). Ids only: no names, prompts or files.
 */
export const ADULT_BARE_REVIEW_KEY = 'adult-bare-review:';
function noticeBareReview(owner: string, entryId: string, now: 'waits' | 'withheld'): void {
  try {
    addServerNotice({
      // A take that waited and is withheld later is said again: other words, so another key.
      key: `${ADULT_BARE_REVIEW_KEY}${now === 'withheld' ? 'withheld:' : ''}${owner}:${entryId}`,
      title:
        now === 'withheld'
          ? 'A take is withheld: bare skin in a clothed scene'
          : 'A take stays held: bare skin, its mood unknown',
      // Promises only what the app does: the Gallery doesn't show this hold or its reason (so no
      // link there), and there is no release for it yet (a deferred design).
      body:
        (now === 'withheld'
          ? 'The server’s own check saw bare skin on a take whose scene must stay clothed. ' +
            "It is withheld and can't leave the app."
          : 'The server’s own check saw bare skin on a take whose mood it can’t tell. It stays ' +
            "held and can't leave the app; it can still be used inside it.") +
        ` (take id: ${entryId})`,
      tone: 'danger',
    });
  } catch {
    // addServerNotice logs its own failure.
  }
}

/**
 * Said once per take, owned by no one (with sign-in only administrators read those): it stays held
 * because a picture it was held for can't be read any more, or (`nameless`) because its hold
 * doesn't say which picture that was. The take's id only.
 */
export const ADULT_HELD_UNREAD_KEY = 'adult-held-unread:';
export function noticeHeldUnread(owner: string, entryId: string, nameless: boolean): void {
  addServerNotice({
    key: `${ADULT_HELD_UNREAD_KEY}${owner}:${entryId}`,
    title: nameless
      ? 'A take stays held: the app can’t tell which picture it was held for'
      : 'A take stays held: its picture can’t be read',
    body:
      (nameless
        ? ''
        : 'A picture this take was held for can’t be read any more, so the adult check can’t ' +
          'look at it. ') +
      `The take can’t leave the app; it can still be used inside it. (take id: ${entryId})`,
    tone: 'danger',
  });
}

/**
 * Said once for the whole app, with how many: takes stay held because the ComfyUI they were made on
 * isn't known or isn't set up any more. Not when a known one just doesn't answer. Another number
 * takes the last one's place; gone when there are none.
 */
export const ADULT_NO_COMFY_KEY = 'adult-held-no-comfy:';
function noticeWithoutComfy(): void {
  try {
    if (withoutComfy.size === 0 && !hasServerNotice(ADULT_NO_COMFY_KEY)) return;
    const count = takesWithoutComfy(withoutComfy);
    const one = count === 1;
    setNumberedNotice(
      ADULT_NO_COMFY_KEY,
      count === 0
        ? null
        : {
            key: `${ADULT_NO_COMFY_KEY}${count}`,
            title: `${count} ${one ? 'take stays' : 'takes stay'} held`,
            body:
              `The ComfyUI ${one ? 'it was' : 'they were'} made on isn’t known or isn’t set up any ` +
              `more, so the adult check can’t read ${one ? 'its' : 'their'} pictures.`,
            tone: 'danger',
          }
    );
  } catch (error) {
    console.error('[adult-release] takes with no ComfyUI were not counted:', error);
  }
}
