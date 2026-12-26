import 'server-only';

/**
 * Pictures the app keeps its own copy of, on their way out of it (a Gallery ZIP, a Pictures
 * backup, a cloud engine): may the copy go?
 *
 * - A Gallery entry's kept copy whose source no one could be traced to (2026-12-08 rule) goes
 *   once the picture check let it go. Copies kept before they were linked to their source are
 *   linked and checked here, the first time they are used; nothing is checked in bulk.
 * - What the app saved itself (a tool's result, a poster, a film, an import: own-saves.ts) has its
 *   Gallery check, and goes when what it was made from may. Told only from the server's own row,
 *   never from what the page sends with the ask, and never one the server linked to a file no one
 *   could be traced to.
 * - A kept file past the images its entry lists is checked as itself: nothing says what it is.
 * - A copy with no Gallery row (what a deleted take left, a Story still, a plate) has every kept
 *   file checked, used as a source too. One the server linked to the file it is a copy of is judged
 *   by that file's check of the same bytes: passed there, it goes; cut short there, the check runs
 *   again on the kept bytes, so it can clear though the file itself is gone.
 * - The identity lock goes when what it was saved from may. One saved before that was recorded
 *   has its own picture check, on its first use.
 *
 * 'waiting': the picture check hasn't let it go yet. 'adult': the adult check withheld it, hasn't
 * passed it, or can't tell. Neither leaves; whoever asks counts it and says why.
 */

import { comfyReaderForOwner, untracedFileState } from '../comfyui/file-read-server';
import { resolveComfyFileAccessFor } from '../comfyui/file-access-server';
import {
  OWNED_ENGINE_IDS,
  engineFileUntraced,
  isOwnedEngineId,
  type OwnedEngineId,
} from '../engine/engine-file-owner-server';
import {
  comfyFileOwners,
  comfyFileOwnersByKey,
  readComfyFileCheck,
} from '../sqlite/comfy-file-owners';
import { queuedOutputNeedsLeaveCheck } from './tool-output-check';
import {
  adultFileKey,
  adultLegacyFilmKind,
  adultShotRefs,
  type AdultHeldIndex,
  type AdultLinkSource,
  type AdultMediaRef,
  type AdultShotLike,
} from '../gallery/adult-check';
import { sha256Hex } from '../gallery/adult-seal-server';
import {
  keptGalleryFileIndexes,
  readGalleryOriginalFile,
  readGalleryThumbFile,
  readIdentityFile,
} from '../gallery/media-store';
import { ownSaveMadeOf } from '../gallery/own-saves';
import {
  adultHeldContentElsewhere,
  adultEntryLinks,
  adultFileLinkedFor,
  adultFileMadeFrom,
  adultKeptCopySources,
  recordAdultHeldDerived,
  recordAdultKeptCopy,
  recordAdultMadeCopy,
} from '../sqlite/adult-held';
import { readGalleryEntryForCheck } from '../sqlite/gallery';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { keptMediaOf } from './kept-media-address';
import { mayBeUntracedAddress, untracedAddressLeaving } from './untraced-egress-server';
import { adultHeldIndexFor } from '../gallery/adult-held-server';
import {
  gateNeededFor,
  untracedCheckKey,
  untracedHoldFailureCount,
} from './untraced-file-check-server';
import { fileAskedAboutBareSkin, refusedContents } from './server-verdict-server';
import { heldForPictureCheckOnly } from './untraced-waiting';

export type LeavingVerdict = 'go' | 'waiting' | 'adult';

type FileRef = { filename: string; subfolder: string; type: string };
type KeptSource = {
  engineId?: string;
  images?: readonly { filename?: string; subfolder?: string; type?: string }[];
};

const scopeOf = (owner: string | null | undefined): string => {
  const id = owner?.trim() ?? '';
  return id === '_global' ? '' : id;
};

/** A source's verdict; 'unknown': it is gone, or can't be read, so nothing can be told from it. */
type SourceVerdict = LeavingVerdict | 'unknown';
const STRICTNESS: SourceVerdict[] = ['go', 'unknown', 'waiting', 'adult'];
const stricter = <T extends SourceVerdict>(a: T, b: T): T =>
  STRICTNESS.indexOf(b) > STRICTNESS.indexOf(a) ? b : a;

/** One ask: who for, and the entries on the way to the one being judged (the last). */
type Asked = {
  owner: string;
  index: AdultHeldIndex;
  comfyUrl: string;
  path: readonly string[];
  /** The sources judged already (a film's shots may share one). */
  judged: Map<string, SourceVerdict>;
  /** What couldn't be read or written on the way. */
  failures: unknown[];
  /** Filled in, when set: which of the asked entry's own kept pictures wait. */
  waitingAt?: Set<number>;
};

const askFor = (
  owner: string | null,
  index: AdultHeldIndex,
  comfyUrl: string,
  path: readonly string[] = []
): Asked => ({ owner: scopeOf(owner), index, comfyUrl, path, judged: new Map(), failures: [] });

/** As deep as the walk up a take's sources goes (adult-check.ts). */
const MAX_DEPTH = 32;

/** What the held list says of this: nothing ('go'), only waiting for the picture check, or held. */
function heldVerdict(index: AdultHeldIndex, ref: AdultMediaRef): LeavingVerdict {
  if (!index.held(ref)) return 'go';
  return heldForPictureCheckOnly(index, ref) ? 'waiting' : 'adult';
}

const viewAddress = (engine: string | null, file: FileRef): string =>
  `/api/${engine ?? 'comfyui'}/view?${new URLSearchParams(file)}`;

/** No one can be traced to it (looked up first, as opening it would). */
async function untracedSource(
  owner: string,
  engine: string | null,
  file: FileRef,
  comfyUrl: string
): Promise<boolean> {
  const address = viewAddress(engine, file);
  if (!mayBeUntracedAddress(address)) return false;
  if (engine) return true;
  await resolveComfyFileAccessFor(comfyReaderForOwner(owner), file, { comfyUrl });
  return mayBeUntracedAddress(address);
}

/** May an entry something was made from go? Asked as if it were to leave itself. */
async function sourceLeaving(entryId: string, asked: Asked): Promise<SourceVerdict> {
  // A loop (a broken parent link) or a very long chain: nothing can be told from it.
  if (asked.path.includes(entryId) || asked.path.length > MAX_DEPTH) return 'unknown';
  const known = asked.judged.get(entryId);
  if (known) return known;
  const verdict = await entryLeaving(entryId, asked);
  asked.judged.set(entryId, verdict);
  return verdict;
}

/** May what is at this address go? */
async function addressLeaving(url: string, asked: Asked): Promise<SourceVerdict> {
  const { owner, index } = asked;
  const kept = keptMediaOf(url);
  if (kept?.identity) return identityLockLeaving(owner, index) ?? 'unknown';
  if (kept) return sourceLeaving(kept.entryId, asked);
  const verdict = await toolSourceLeaving(url, asked);
  if (!mayBeUntracedAddress(url)) return verdict;
  const read = await untracedAddressLeaving(url, {
    userId: owner || null,
    reader: comfyReaderForOwner(owner),
  });
  return stricter<SourceVerdict>(verdict, read === 'unread' ? 'unknown' : read);
}

/**
 * A tool's own file follows what the tool made it from through its link (the held list): asked
 * about here as well, so a check of that which couldn't run is tried again.
 */
async function toolSourceLeaving(url: string, asked: Asked): Promise<LeavingVerdict> {
  let verdict: LeavingVerdict = 'go';
  if (asked.path.includes(url) || asked.path.length > MAX_DEPTH) return verdict;
  const next = { ...asked, path: [...asked.path, url] };
  for (const source of adultFileMadeFrom(asked.owner, url)) {
    const each = await addressLeaving(source, next);
    // Gone: its link says whether it is held.
    if (each !== 'unknown') verdict = stricter(verdict, each);
  }
  return verdict;
}

/** How long a save waits for what it was made from to be asked about (both sources together). */
let sourceAskLimitMs = 5_000;
/** Tests: a shorter wait (null: the real one). */
export function setSourceAskLimitForTests(ms: number | null): void {
  sourceAskLimitMs = ms ?? 5_000;
}

/**
 * These answers, each null when it hasn't come within the limit (one wait for them all). A late one
 * carries on in the background, so its check still starts and its hold is still recorded; a late
 * failure changes nothing here.
 */
async function answersInTime(
  asks: readonly (Promise<SourceVerdict> | null)[]
): Promise<(SourceVerdict | null)[]> {
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>(resolve => {
    timer = setTimeout(() => {
      late = true;
      resolve(null);
    }, sourceAskLimitMs);
  });
  for (const ask of asks) {
    ask?.catch(error => {
      if (late) console.error('[file-owner] a source could not be asked about, late:', error);
    });
  }
  try {
    return await Promise.all(asks.map(ask => ask && Promise.race([ask, limit])));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A tool's result or a poster just linked to what it was made from, before its copy is written:
 * each source asked about as it will be when the copy leaves, so its check starts and its hold is
 * recorded now, and outlives it. Kept on the link: whether each could be told from. One still
 * waiting, or not answered in time, counts as not told: if it is gone later, the copy has its own
 * check. Nothing waits for a check. Throws when a hold or the link can't be written: the copy is
 * then not kept.
 */
export async function judgeMadeFrom(
  owner: string | null,
  entryId: string,
  source: { url?: string; entryId?: string },
  comfyUrl: string
): Promise<void> {
  const failed = untracedHoldFailureCount();
  const asked = askFor(owner, adultHeldIndexFor(owner), comfyUrl, [entryId]);
  // Both asked at once: one that hangs never keeps the other from being asked.
  const [url, entry] = await answersInTime([
    source.url ? addressLeaving(source.url, asked) : null,
    source.entryId ? sourceLeaving(source.entryId, asked) : null,
  ]);
  if (asked.failures.length > 0) throw asked.failures[0];
  if (untracedHoldFailureCount() > failed) throw new Error('a hold could not be recorded');
  const index = adultHeldIndexFor(owner);
  if (index.unreadable) throw new Error('the held list could not be read');
  const told = (answer: SourceVerdict | null, ref: AdultMediaRef) =>
    answer === 'go' || (answer === 'adult' && index.held(ref));
  recordAdultMadeCopy(owner, entryId, source, {
    url: told(url ?? null, { url: source.url }),
    entryId: told(entry ?? null, { entryId: source.entryId }),
  });
}

/** May a shot of a film go: its entry, its clip and what is over it? */
async function shotLeaving(shot: AdultShotLike, asked: Asked): Promise<SourceVerdict> {
  let verdict: SourceVerdict = 'go';
  for (const ref of adultShotRefs(shot)) verdict = stricter(verdict, heldVerdict(asked.index, ref));
  const entryId = shot.entryId?.trim();
  const url = shot.url?.trim();
  const own = [
    ...(entryId ? [await sourceLeaving(entryId, asked)] : []),
    ...(url ? [await addressLeaving(url, asked)] : []),
  ];
  // Either tells what it is (a run's clip has no entry; an entry's clip may have left ComfyUI).
  const told = own.filter(each => each !== 'unknown');
  for (const each of told.length ? told : (['unknown'] as const)) verdict = stricter(verdict, each);
  const over = shot.pipUrl?.trim();
  return over ? stricter(verdict, await addressLeaving(over, asked)) : verdict;
}

/**
 * May something the app saved itself go, by what it was made from? Null: that can't be told, so
 * its own picture is checked. (Its own hold, and the server's links to what it was made from, are
 * in the held list, which is asked first.)
 */
async function ownSaveLeaving(
  row: ComfyGalleryEntry,
  madeOf: 'source' | 'shots' | 'nothing',
  links: ReturnType<typeof adultEntryLinks>,
  asked: Asked
): Promise<LeavingVerdict | null> {
  let verdict: SourceVerdict = 'go';
  if (madeOf === 'source') {
    const parent = row.parentGalleryEntryId?.trim();
    const named = links.madeFrom ?? [];
    let told = false;
    // Where it was read from can't be told, now or when it was saved.
    let untold = false;
    for (const source of [...(parent ? [{ e: parent } as AdultLinkSource] : []), ...named]) {
      const each = source.a
        ? await addressLeaving(source.a, asked)
        : await sourceLeaving(source.e ?? '', asked);
      if (each === 'unknown') {
        if (source.a && !source.ok) untold = true;
        continue;
      }
      told = true;
      verdict = stricter(verdict, each);
    }
    // Every source gone since: the link says whether they could all be told from when it was saved
    // (and the held list, which of them is held).
    if (!told) untold = named.length === 0 || named.some(source => !source.ok);
    if (verdict === 'go' && untold) return null;
  } else if (madeOf === 'shots') {
    const shots = (row.cutRecipe?.shots ?? []) as readonly AdultShotLike[];
    if (shots.length === 0) verdict = 'unknown';
    for (const shot of shots) verdict = stricter(verdict, await shotLeaving(shot, asked));
    // Its shots are gone or were never listed: the server's link to them, or the older-film rule
    // (adultLegacyFilmHeld, in the held list), still says whether it may go.
    if (verdict === 'unknown' && (links.film || adultLegacyFilmKind(row))) verdict = 'go';
  }
  return verdict === 'unknown' ? null : verdict;
}

/**
 * One of an entry's kept files put to its picture check (started here the first time; after that,
 * its answer): its original when it has one, else its small copy. `source`: the file its original
 * is a copy of, which the check is then recorded as; null: checked as itself. Undefined: no kept
 * file. Null: the check doesn't apply (not a picture or a clip). Throws when the link to its source
 * can't be written. `link: false`: the entry isn't linked to the file checked (recordAdultKeptCopy),
 * so how its other exits judge it is left as it was; the check and its hold are the same.
 */
export function keptFileCheckState(
  input: Parameters<typeof keptFileCheck>[0]
): ReturnType<typeof untracedFileState> | undefined {
  return keptFileCheck(input)?.state;
}

/** keptFileCheckState, with the file it was checked as and the checked bytes' sha256. */
export function keptFileCheck(input: {
  owner: string | null;
  entryId: string;
  index: number;
  source: FileRef | null;
  engineId: string | null;
  link?: boolean;
  /** Queue its check again though one started lately (a restart cut it short). */
  requeue?: boolean;
  /** Its entry has no Gallery row: judged by the file it was linked to as a copy of, if any. */
  withoutRow?: boolean;
}): { state: ReturnType<typeof untracedFileState>; file: FileRef; sha256: string } | undefined {
  const { entryId, index, source, engineId } = input;
  const owner = scopeOf(input.owner);
  const where = { userId: owner || null, entryId, index };
  const original = readGalleryOriginalFile(where);
  const kept = original ?? readGalleryThumbFile(where);
  if (!kept) return undefined;
  const unknownType = kept.contentType === 'application/octet-stream';
  const extension = /\.[a-z0-9]{1,8}$/i.exec(original?.filename ?? '')?.[0] ?? '';
  const checked =
    original && source
      ? source
      : {
          filename: original ? `original-${index}${extension}` : `thumb-${index}.webp`,
          subfolder: `gallery-media/${owner || '_global'}/${entryId}`,
          type: 'kept',
        };
  const sha256 = sha256Hex(kept.buffer);
  const linked = input.withoutRow ? linkedSourceOf(owner, entryId, checked, sha256) : null;
  if (input.link !== false && !linked?.fileKey) {
    recordAdultKeptCopy(owner, entryId, { file: checked, sha256 });
  }
  // Saved as something the picture check doesn't read (sound, a mesh), but a picture by its bytes.
  const mislabelled = /^(?:image|video)\//i.test(kept.contentType)
    ? null
    : pictureTypeOf(kept.buffer);
  const state = untracedFileState({
    file: checked,
    sha256,
    // Nothing says what kind of file it is: read as a picture, which lets nothing by unread.
    contentType:
      mislabelled ?? (!unknownType ? kept.contentType : source || extension ? null : 'image/png'),
    bytes: kept.buffer,
    keptBy: owner,
    load: async () => {
      const again = original ? readGalleryOriginalFile(where) : readGalleryThumbFile(where);
      if (!again) throw new Error('the file is gone');
      return again.buffer;
    },
    ...(original && source && engineId ? { engine: engineId } : {}),
    ...(input.requeue ? { requeue: true } : {}),
    // A copy of a job's output the app queued: it waits for the server's own check, said as that.
    ...(original && source && sourceTraced(source, engineId) ? { traced: true } : {}),
    ...(linked ?? {}),
  });
  return { state, file: checked, sha256 };
}

/** What a picture (or an AVI clip) is, by the file's first bytes; null: not one of those known. */
function pictureTypeOf(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (/^(?:\x89PNG|\xff\xd8\xff|GIF8|BM)/.test(head)) return 'image/png';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/png';
  if (head.startsWith('RIFF') && head.endsWith('AVI ')) return 'video/x-msvideo';
  // Classic and big TIFF, either byte order.
  if (/^(?:II[*+]\0|MM\0[*+])/.test(head)) return 'image/tiff';
  const text = Buffer.from(bytes.subarray(0, 65_536)).toString('utf8');
  return /^\ufeff?\s*</.test(text) && /<(?:\w+:)?svg[\s>]/i.test(text) ? 'image/svg+xml' : null;
}

/**
 * The file a kept copy with no Gallery row was linked to as a copy of (recordAdultKeptCopy), when
 * that file's check was asked for on these very bytes (their sha256): the copy is checked as it, so
 * a pass there counts and one cut short is finished here. The strictest answer when there are
 * several. No such check: only whether the job that made one of them asks for the gate, which then
 * holds for the copy too. Throws when the links or the checks can't be read.
 */
function linkedSourceOf(
  owner: string,
  entryId: string,
  own: FileRef,
  sha256: string
): { fileKey?: string; engine?: string; traced?: boolean; needsGate?: boolean; bare?: boolean } {
  const ownKey = adultFileKey(own);
  const sources = adultKeptCopySources(owner, entryId);
  const keys = sources.filter(key => key.startsWith('f:') && key !== ownKey);
  const gate = {
    ...(keys.some(key => gateNeededFor(key)) ? { needsGate: true } : {}),
    ...(keys.some(key => fileAskedAboutBareSkin(key)) ? { bare: true } : {}),
  };
  const rank = { clear: 0, pending: 1, withheld: 2 };
  let found: { fileKey: string; engine?: string; rank: number } | null = null;
  for (const fileKey of sources.includes(`h:${sha256}`) ? keys : []) {
    for (const engine of [undefined, ...OWNED_ENGINE_IDS]) {
      const check = readComfyFileCheck(untracedCheckKey(fileKey, engine), sha256);
      if (!check || (found && found.rank >= rank[check.state])) continue;
      found = { fileKey, ...(engine ? { engine } : {}), rank: rank[check.state] };
    }
  }
  if (!found) return gate;
  const { rank: _rank, ...source } = found;
  const traced =
    !source.engine &&
    comfyFileOwnersByKey(source.fileKey).some(
      row => row.origin === 'output' || row.origin === 'before'
    );
  return { ...source, ...(traced ? { traced } : {}), ...gate };
}

/** Is the file a kept copy was made from a job's output the app queued? Never throws. */
function sourceTraced(source: FileRef, engineId: string | null): boolean {
  try {
    const file = {
      filename: source.filename,
      subfolder: source.subfolder ?? '',
      type: source.type || 'output',
    };
    return engineId
      ? !engineFileUntraced(engineId as OwnedEngineId, file)
      : queuedOutputNeedsLeaveCheck(file, comfyFileOwners(file));
  } catch {
    return false;
  }
}

/** Is this Gallery entry an import (own-saves.ts 'upload'): the account's own upload? Never throws. */
export function isGalleryImportEntry(owner: string | null, entryId: string): boolean {
  try {
    const row = readGalleryEntryForCheck(scopeOf(owner), entryId);
    return !!row && row !== 'unreadable' && ownSaveMadeOf(row) === 'nothing';
  } catch {
    return false;
  }
}

/**
 * May this entry's kept copies go? Reads a copy only when its source is untraced or no Gallery row
 * speaks for it.
 */
export async function keptCopyLeaving(input: {
  owner: string | null;
  entryId: string;
  index: AdultHeldIndex;
  comfyUrl: string;
  /** The entry as the page sent it, for one the server has no row of. */
  sent?: KeptSource & { promptId?: string };
}): Promise<LeavingVerdict> {
  const verdict = await entryLeaving(
    input.entryId,
    askFor(input.owner, input.index, input.comfyUrl),
    input.sent
  );
  // Only a source's picture can be 'unknown'.
  if (verdict !== 'go') return verdict === 'unknown' ? 'waiting' : verdict;
  return keptContentLeaving(scopeOf(input.owner), input.entryId, input.index);
}

/**
 * An entry's kept copies wait (keptCopyLeaving): does this one of its pictures wait only because
 * another does? For what a refusal says; never throws (can't tell: no).
 */
export async function keptTakeWaitsOnAnother(input: {
  owner: string | null;
  entryId: string;
  /** Which of its pictures was asked for (0: the first). */
  picture: number;
  index: AdultHeldIndex;
  comfyUrl: string;
}): Promise<boolean> {
  try {
    const owner = scopeOf(input.owner);
    const kept = keptGalleryFileIndexes({ userId: owner || null, entryId: input.entryId });
    if (new Set([...kept.originals, ...kept.thumbs]).size < 2) return false;
    const waitingAt = new Set<number>();
    const asked = { ...askFor(input.owner, input.index, input.comfyUrl), waitingAt };
    const verdict = await entryLeaving(input.entryId, asked);
    if (verdict === 'adult') return false;
    if (verdict === 'go') keptContentLeaving(owner, input.entryId, input.index, waitingAt);
    return waitingAt.size > 0 && !waitingAt.has(input.picture);
  } catch {
    return false;
  }
}

/**
 * An entry's kept files by what is known of their content: a stored "no" about the same bytes, then
 * the held lists (the account's own and the shared one, `index`, then the install's others).
 * Nothing is read when there is no such answer and no list has a content hash. Never throws.
 */
function keptContentLeaving(
  owner: string,
  entryId: string,
  index: AdultHeldIndex,
  waitingAt?: Set<number>
): LeavingVerdict {
  try {
    const elsewhere = adultHeldContentElsewhere(owner);
    const refused = refusedContents();
    if (!elsewhere && !index.hashes && refused.size === 0) return 'go';
    let verdict: LeavingVerdict = 'go';
    const where = { userId: owner || null, entryId };
    const kept = keptGalleryFileIndexes(where);
    for (const [indexes, read] of [
      [kept.originals, readGalleryOriginalFile],
      [kept.thumbs, readGalleryThumbFile],
    ] as const) {
      for (const at of indexes) {
        const file = read({ ...where, index: at });
        const sha256 = file ? sha256Hex(file.buffer) : null;
        if (sha256 && refused.has(sha256)) return 'adult';
        const own = sha256 ? heldVerdict(index, { sha256 }) : 'waiting';
        const other = sha256 ? elsewhere?.(sha256) : null;
        if (own === 'adult' || other === 'withheld') return 'adult';
        if (own === 'waiting' || other) {
          verdict = 'waiting';
          waitingAt?.add(at);
        }
      }
    }
    return verdict;
  } catch (error) {
    console.error('[file-owner] a kept copy could not be checked before it left:', error);
    return 'adult';
  }
}

/**
 * keptCopyLeaving, for the entry asked about (`asked.path` empty) or one something was made from:
 * then its pictures with no kept copy are asked about where they are, too.
 */
async function entryLeaving(
  entryId: string,
  asked: Asked,
  sent?: KeptSource & { promptId?: string }
): Promise<SourceVerdict> {
  const { owner, index: heldIndex, comfyUrl } = asked;
  const isSource = asked.path.length > 0;
  const held = heldVerdict(heldIndex, { entryId, promptId: sent?.promptId });
  if (held === 'adult') return 'adult';
  // Held for the picture check: left out this time, and asked for again below.
  let verdict: SourceVerdict = held;
  /**
   * One kept file: of `source` (its original is checked as that file), or of nothing known.
   * Only its small copy left: checked as itself, not as the file it was made from.
   */
  const checked = new Set<number>();
  const check = (
    index: number,
    source: FileRef | null,
    engineId: string | null,
    link = true
  ): boolean => {
    if (source === null && checked.has(index)) return true;
    if (source === null) checked.add(index);
    const state = keptFileCheckState({ owner, entryId, index, source, engineId, link });
    if (state === undefined) return false;
    if (state === 'withheld') verdict = 'adult';
    else if (state === 'pending' || state === 'unheld') {
      verdict = stricter(verdict, 'waiting');
      if (!isSource) asked.waitingAt?.add(index);
    }
    return true;
  };
  try {
    const row = readGalleryEntryForCheck(owner, entryId);
    if (row === 'unreadable') return 'adult';
    const files = row
      ? keptGalleryFileIndexes({ userId: owner || null, entryId })
      : { originals: [], thumbs: [] };
    const madeOf = row && [...files.originals, ...files.thumbs].includes(0) && ownSaveMadeOf(row);
    const links = madeOf ? adultEntryLinks(owner, entryId) : null;
    let own: LeavingVerdict | null = null;
    if (row && madeOf && links && !links.kept) {
      own = await ownSaveLeaving(row, madeOf, links, { ...asked, path: [...asked.path, entryId] });
      // The same picture held under another name.
      const copy =
        own && heldIndex.size > 0 && readGalleryOriginalFile({ userId: owner || null, entryId });
      if (copy) own = stricter(own!, heldVerdict(heldIndex, { sha256: sha256Hex(copy.buffer) }));
      if (own) verdict = stricter(verdict, own);
    }
    const ownKind = row ? ownSaveMadeOf(row) : null;
    const pageNamedSource =
      ownKind === 'source' && !adultEntryLinks(owner, entryId).madeFrom?.length;
    if (row && (ownKind === 'nothing' || pageNamedSource)) {
      // An import (own-saves.ts 'upload'): the account's own upload. And a result with a named
      // source but no server link to it. Either gets the picture check itself before it leaves,
      // whatever mark it was saved with (adult/tool-output-check.ts: every own upload is checked).
      // The source's
      // holds still apply as well (ownSaveLeaving above): its own check doesn't link the entry to
      // the file checked, so they are still asked for next time.
      for (const index of new Set([...files.originals, ...files.thumbs])) {
        check(index, null, null, ownKind === 'nothing');
      }
    }
    const source: KeptSource | null = row ?? sent ?? null;
    const engine = source?.engineId?.trim() ?? '';
    const engineId = isOwnedEngineId(engine) ? engine : null;
    for (const [index, image] of (own ? [] : (source?.images ?? [])).entries()) {
      const filename = image?.filename?.trim();
      if (!filename) continue;
      const file = {
        filename,
        subfolder: image.subfolder?.trim() ?? '',
        type: image.type?.trim() || 'output',
      };
      const address = viewAddress(engineId, file);
      if (isSource) {
        const marked = heldVerdict(heldIndex, { url: address, promptId: row?.promptId });
        if (marked === 'adult') return 'adult';
        verdict = stricter(verdict, marked);
      } else if (heldVerdict(heldIndex, { url: address, promptId: row?.promptId }) === 'adult') {
        // Its file is held already: no check of it is started (it couldn't let it go).
        return 'adult';
      }
      if (!(await untracedSource(owner, engineId, file, comfyUrl))) continue;
      if (check(index, file, engineId) || !isSource) continue;
      verdict = stricter(verdict, await addressLeaving(address, asked));
    }
    if (row) {
      for (const index of new Set([...files.originals, ...files.thumbs])) {
        if (!row.images?.[index]?.filename?.trim()) check(index, null, null);
      }
    } else {
      // No row says what it is (a plate kept from pixels, a Story still, what a deleted take left):
      // every kept file gets the picture check — never let go unread. One saved with what it was
      // made from (madeFromUrl) follows that picture's hold too (heldVerdict above): the page's
      // word can only add a hold, never stand in for the check. What the page sends about it
      // (`sent`) changes neither.
      const kept = keptGalleryFileIndexes({ userId: owner || null, entryId });
      const indexes = new Set([...kept.originals, ...kept.thumbs]);
      // Nothing of it is here: as a source, nothing can be told from it.
      if (indexes.size === 0 && isSource && verdict === 'go') return 'unknown';
      for (const index of indexes) {
        const state = keptFileCheckState({
          owner,
          entryId,
          index,
          source: null,
          engineId: null,
          withoutRow: true,
        });
        if (state === 'withheld') verdict = 'adult';
        // Undefined: gone since it was listed.
        else if (state === 'pending' || state === 'unheld' || state === undefined) {
          verdict = stricter(verdict, 'waiting');
        }
      }
      // Held by what it was made from: asked about as well, so a check of that which couldn't run
      // is tried again.
      if (held === 'waiting') {
        const next = { ...asked, path: [...asked.path, entryId] };
        for (const source of adultEntryLinks(owner, entryId).madeFrom ?? []) {
          const each = source.a
            ? await addressLeaving(source.a, next)
            : await sourceLeaving(source.e ?? '', next);
          if (each !== 'unknown') verdict = stricter(verdict, each);
        }
      }
    }
  } catch (error) {
    // Its row, its link or its hold can't be read or written: it doesn't go.
    asked.failures.push(error);
    console.error('[file-owner] a kept copy could not be checked before it left:', error);
    return 'adult';
  }
  return verdict;
}

/** The identity lock as a file the adult record can name (its owner's own). */
export function identityLockRef(owner: string | null | undefined): FileRef {
  return {
    filename: 'identity-lock.png',
    subfolder: `identity/${scopeOf(owner) || '_global'}`,
    type: 'kept',
  };
}

/**
 * The lock about to be written, linked to what it was saved from (its address and entry; an
 * upload has only its content): held while that is. Throws when it can't be recorded — the lock
 * is then not saved.
 */
export function linkIdentityLock(
  owner: string | null | undefined,
  source: { url?: string; entryId?: string },
  bytes: Uint8Array
): void {
  recordAdultHeldDerived(owner ?? null, { ...source, sha256: sha256Hex(bytes) }, [
    identityLockRef(owner),
  ]);
}

/** May the identity lock go? Null: there is none. */
export function identityLockLeaving(
  ownerId: string | null | undefined,
  index: AdultHeldIndex
): LeavingVerdict | null {
  const owner = scopeOf(ownerId);
  try {
    const lock = readIdentityFile({ userId: owner || null });
    if (!lock) return null;
    if (index.unreadable) return 'adult';
    const file = identityLockRef(owner);
    const sha256 = sha256Hex(lock.buffer);
    const ref = { url: `/view?${new URLSearchParams(file)}`, sha256 };
    const held = index.held(ref);
    if (held && !heldForPictureCheckOnly(index, ref)) return 'adult';
    if (!held && adultFileLinkedFor(owner, file, sha256)) return 'go';
    // What it was saved from waits for its check, or was never recorded: these bytes' own check.
    const state = untracedFileState({
      file,
      sha256,
      contentType: lock.contentType.startsWith('image/') ? lock.contentType : 'image/png',
      bytes: lock.buffer,
      load: async () => {
        const again = readIdentityFile({ userId: owner || null });
        if (!again) throw new Error('the file is gone');
        return again.buffer;
      },
    });
    if (state === 'withheld') return 'adult';
    return state === 'clear' ? 'go' : 'waiting';
  } catch (error) {
    console.error('[file-owner] the identity lock could not be checked before it left:', error);
    return 'adult';
  }
}
