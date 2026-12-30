import 'server-only';
import { givingWay } from '../server/give-way';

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

import {
  comfyReaderForOwner,
  pictureCheckApplies,
  untracedFileState,
} from '../comfyui/file-read-server';
import { resolveComfyFileAccessFor } from '../comfyui/file-access-server';
import {
  OWNED_ENGINE_IDS,
  engineFileUntraced,
  isOwnedEngineId,
  type OwnedEngineId,
} from '../engine/engine-file-owner-server';
import {
  COMFY_OWNER_ADMIN,
  comfyFileOwners,
  comfyFileOwnersByKey,
  readComfyFileCheck,
  readStoredFileCheck,
} from '../sqlite/comfy-file-owners';
import { goesByItsRow, queuedOutputNeedsLeaveCheck } from './tool-output-check';
import {
  adultFileKey,
  adultLegacyFilmKind,
  adultRefKeys,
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
import { keptGalleryFile } from '../gallery/kept-files';
import { ownSaveMadeOf } from '../gallery/own-saves';
import {
  adultHeldContentElsewhere,
  adultEntryLinks,
  adultFileLinkedFor,
  adultFileMadeFrom,
  adultFileSources,
  adultFilmLinkedParts,
  adultFilmsOfFile,
  adultHeldElsewhere,
  galleryRowsListing,
  adultKeptCopySources,
  recordAdultHeldDerived,
  recordAdultKeptCopy,
  recordAdultMadeCopy,
} from '../sqlite/adult-held';
import { readGalleryEntryForCheck } from '../sqlite/gallery';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { comfyRefFromViewUrl } from '../storage/media-backup-refs';
import { needOfContent, needWithoutRow } from './kept-file-need-server';
import { keptFileRef, keptMediaOf } from './kept-media-address';
import { nudityClassifierEnabled } from './nudity-classifier';
import { mayBeUntracedAddress, readToLeave } from './untraced-egress-server';
import { adultHeldIndexFor } from '../gallery/adult-held-server';
import {
  contentFullCheck,
  keptCopyFullCheck,
  staysWithOrdinary,
  stillNeedOf,
  untracedCheckKey,
  untracedHoldFailureCount,
  waitsByAnotherVersion,
  waitsUnderAnotherName,
} from './untraced-file-check-server';
import {
  NOT_ORDINARY_WHY,
  bareAnswerStands,
  contentWaitsForPerson,
  gateAnswersOnContent,
  gateAnswersOnFile,
  gateKeyOf,
  readGateVerdict,
  refusedContents,
  refusedFile,
  ageUnsettled,
  stillAnswered,
  nobodySeenIn,
  unsettledContents,
  waitingContents,
} from './server-verdict-server';
import { engineOfViewPath } from '../engine/engine-view-type';
import { heldForPictureCheckOnly } from './untraced-waiting';
import { heldElsewhere, onlyNotChecked, withEveryList } from './shared-lists-server';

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
  /** The same, by address. */
  answers: Map<string, SourceAnswer>;
  /** What couldn't be read or written on the way. */
  failures: unknown[];
  /** Told to the caller: something waits because what it was made from couldn't be read just now. */
  notes: KeptNotes;
  /** Filled in, when set: which of the asked entry's own kept pictures wait. */
  waitingAt?: Set<number>;
  /** An entry with no row: only what is known of its files, no check is started. */
  knownOnly?: boolean;
};

const askFor = (
  owner: string | null,
  index: AdultHeldIndex,
  comfyUrl: string,
  path: readonly string[] = []
): Asked => ({
  owner: scopeOf(owner),
  index,
  comfyUrl,
  path,
  judged: new Map(),
  answers: new Map(),
  failures: [],
  notes: {},
});

/** As deep as the walk up a take's sources goes (adult-check.ts). */
const MAX_DEPTH = 32;

/** What the held list says of this: nothing ('go'), only waiting for the picture check, or held. */
function heldVerdict(index: AdultHeldIndex, ref: AdultMediaRef): LeavingVerdict {
  if (!index.held(ref)) return 'go';
  return heldForPictureCheckOnly(index, ref) ? 'waiting' : 'adult';
}

const viewAddress = (engine: string | null, file: FileRef): string =>
  `/api/${engine ?? 'comfyui'}/view?${new URLSearchParams(file)}`;

/**
 * What a Gallery row goes by, as the held lists are asked about it: the take, its job, its files,
 * and a film's shots.
 */
export function galleryRowRefs(
  row: KeptSource & Pick<ComfyGalleryEntry, 'id' | 'cutRecipe'> & { promptId?: string }
): AdultMediaRef[] {
  return [
    { entryId: row.id, promptId: row.promptId },
    ...rowFileRefs(row),
    ...(row.cutRecipe?.shots ?? []).flatMap(adultShotRefs),
  ];
}

function rowFileRefs(row: KeptSource): AdultMediaRef[] {
  const engine = row.engineId?.trim() ?? '';
  return [
    ...(row.images ?? []).flatMap(image => {
      const filename = image?.filename?.trim();
      if (!filename) return [];
      const file = {
        filename,
        subfolder: image.subfolder?.trim() ?? '',
        type: image.type?.trim() || 'output',
      };
      return [{ url: viewAddress(isOwnedEngineId(engine) ? engine : null, file) }];
    }),
  ];
}

/** galleryRowRefs of an entry by its id (without a row that reads, its id), and its own files. */
function keptEntryRefs(owner: string | null, entryId: string) {
  const row = readGalleryEntryForCheck(scopeOf(owner), entryId);
  return row && row !== 'unreadable'
    ? {
        refs: galleryRowRefs(row),
        files: keptContentsOf(owner, row),
        copies: keptOriginalsOf(row),
      }
    : { refs: [{ entryId }], files: [], copies: new Map<string, KeptOriginal>() };
}

type KeptOriginal = { entryId: string; index: number; source: FileRef };

/**
 * An entry's pictures, by the key each is checked under: ComfyUI's files, or the app's own copies of
 * what a tool saved. May throw.
 */
export function stillsOfEntry(
  owner: string,
  entryId: string
): { key: string; name: string; index: number; file: FileRef | null }[] {
  const row = readGalleryEntryForCheck(owner, entryId);
  if (!row || row === 'unreadable' || isOwnedEngineId(row.engineId?.trim() ?? '')) return [];
  const kept = keptGalleryFileIndexes({ userId: owner || null, entryId }).originals;
  const named = ownSaveMadeOf(row) ? [] : [...keptOriginalsOf(row)];
  const own = kept.filter(index => !named.some(([, copy]) => copy.index === index));
  return [
    ...named.map(([key, { index, source }]) => ({
      ...{ key, name: source.filename, index, file: source },
    })),
    ...own.flatMap(index => {
      const where = { userId: owner || null, entryId, index };
      const file = keptFileRef(
        owner,
        entryId,
        index,
        // (Not its bytes: a whole library is listed by this.)
        keptGalleryFile(where)?.filename ?? ''
      );
      const key = adultFileKey(file);
      return key ? [{ key, name: file.filename, index, file: null }] : [];
    }),
  ].filter(({ name }) => pictureCheckApplies(name, null));
}

/** Which of a row's pictures is a copy of each ComfyUI file it names, by the file's key. */
function keptOriginalsOf(row: KeptSource & { id: string }): Map<string, KeptOriginal> {
  const found = new Map<string, KeptOriginal>();
  if (isOwnedEngineId(row.engineId?.trim() ?? '')) return found;
  (row.images ?? []).forEach((image, index) => {
    const source = {
      filename: image?.filename?.trim() ?? '',
      subfolder: image?.subfolder?.trim() ?? '',
      type: image?.type?.trim() || 'output',
    };
    const key = adultFileKey(source);
    if (key && !found.has(key)) found.set(key, { entryId: row.id, index, source });
  });
  return found;
}

/** keptOwnFullCheck of this entry's copy of a file; null: it keeps no original of it. */
export function keptCopyOwnCheck(
  owner: string | null,
  entryId: string,
  fileKey: string
): LeavingVerdict | null {
  const copy = keptEntryRefs(owner, entryId).copies.get(fileKey);
  return copy ? keptOwnFullCheck(scopeOf(owner), [copy]) : null;
}

/**
 * These kept originals by their own full check, bare skin asked too, each on its own bytes: started
 * if it hasn't run. The strictest; null: one has no kept original. Can't be told: 'adult'.
 */
function keptOwnFullCheck(
  owner: string,
  copies: readonly KeptOriginal[]
): 'go' | 'waiting' | 'adult' | null {
  // (With no check to run, nothing can pass it.)
  if (!nudityClassifierEnabled()) return 'waiting';
  let verdict: LeavingVerdict = 'go';
  for (const { entryId, index, source } of copies) {
    if (!readGalleryOriginalFile({ userId: owner || null, entryId, index })) return null;
    const checked = keptFileCheck({
      owner,
      entryId,
      index,
      source,
      engineId: null,
      link: false,
      full: { bare: true },
    });
    const state = checked?.state;
    verdict = stricter(
      verdict,
      state === 'clear' ? 'go' : state === 'pending' ? 'waiting' : 'adult'
    );
  }
  return verdict;
}

/** The content of a row's kept originals, by the key of the file each is a copy of; read once. */
function keptContentsOf(
  owner: string | null,
  row: KeptSource & { id: string }
): [string, () => string | null][] {
  const where = { userId: scopeOf(owner) || null, entryId: row.id };
  return (row.images ?? []).flatMap((image, index) => {
    let content: string | null | undefined;
    const read = () => {
      if (content !== undefined) return content;
      const file = readGalleryOriginalFile({ ...where, index });
      return (content = file ? sha256Hex(file.buffer) : null);
    };
    return rowFileRefs({ ...row, images: [image] })
      .flatMap(adultRefKeys)
      .map((key): [string, () => string | null] => [key, read]);
  });
}

const identityLockAddress = (owner: string | null | undefined): AdultMediaRef => ({
  url: `/view?${new URLSearchParams(identityLockRef(owner))}`,
});

/**
 * `index` (the account's own list) with what every other list holds of these entries' kept copies
 * and of the identity lock (`lock`): keptCopyLeaving and identityLockLeaving then follow it. Rows
 * that can't be read throw.
 */
export async function withEveryListOfKept(
  index: AdultHeldIndex,
  owner: string | null,
  kept: {
    entryIds?: Iterable<string>;
    lock?: boolean;
    refs?: readonly AdultMediaRef[];
    /** Aborted: no one waits for the answer, so it stops (throws). */
    signal?: AbortSignal;
  }
): Promise<AdultHeldIndex> {
  const entries: ReturnType<typeof keptEntryRefs>[] = [];
  const giveWay = givingWay();
  for (const entryId of kept.entryIds ?? []) {
    await giveWay();
    kept.signal?.throwIfAborted();
    entries.push(keptEntryRefs(owner, entryId));
  }
  const refs = entries.flatMap(entry => entry.refs);
  const named = new Set(refs.flatMap(adultRefKeys));
  return withEveryList(
    index,
    scopeOf(owner) || null,
    [...refs, ...(kept.lock ? [identityLockAddress(owner)] : []), ...(kept.refs ?? [])],
    {
      contents: new Map(entries.flatMap(entry => entry.files)),
      check: fileKey => {
        const at = entries.flatMap(entry => entry.copies.get(fileKey) ?? []);
        return at.length > 0 ? keptOwnFullCheck(scopeOf(owner), at) : null;
      },
      // (One that a kept copy is of, or was made from, is asked about as that: the stricter.)
      sent: (kept.refs ?? []).filter(ref => !adultRefKeys(ref).some(key => named.has(key))),
    }
  );
}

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

/** Is the kept original the very bytes the server confirmed this file's row with? */
function keptAsConfirmed(owner: string, entryId: string, index: number, file: FileRef): boolean {
  const kept = readGalleryOriginalFile({ userId: owner || null, entryId, index });
  return kept !== null && !mayBeUntracedAddress(viewAddress(null, file), sha256Hex(kept.buffer));
}

/** May an entry something was made from go? Asked as if it were to leave itself. */
async function sourceLeaving(entryId: string, asked: Asked): Promise<SourceVerdict> {
  // A loop, or a very long chain.
  if (asked.path.includes(entryId)) return 'unknown';
  if (asked.path.length > MAX_DEPTH) return 'waiting';
  const known = asked.judged.get(entryId);
  if (known) return known;
  const verdict = await entryLeaving(entryId, asked);
  asked.judged.set(entryId, verdict);
  return verdict;
}

/** May what is at this address go? */
async function addressLeaving(url: string, asked: Asked): Promise<SourceVerdict> {
  return (await askAddress(url, asked)).verdict;
}

/**
 * What asking about a source gave. `full`: it is gone, and whatever was made from it needs the full
 * check instead (`bare`: with the bare-skin question). `unread`: it waits only because it couldn't
 * be reached.
 */
type SourceAnswer<V extends SourceVerdict = SourceVerdict> = {
  verdict: V;
  full: boolean;
  bare: boolean;
  unread: boolean;
};
export type MadeFromAnswer = SourceAnswer<LeavingVerdict>;

/** Both together: the stricter answer, and all that either asks for. */
export function stricterMadeFrom<V extends SourceVerdict>(
  a: SourceAnswer<V>,
  b: SourceAnswer<V>
): SourceAnswer<V> {
  const verdict = stricter<V>(a.verdict, b.verdict);
  return {
    verdict,
    full: a.full || b.full,
    bare: a.bare || b.bare,
    // Said only when nothing else keeps it.
    unread: [a, b].filter(each => each.verdict === verdict).every(each => each.unread),
  };
}

const said = <V extends SourceVerdict>(verdict: V, unread = false): SourceAnswer<V> => ({
  verdict,
  full: false,
  bare: false,
  unread,
});

/** What the link says its sources held; empty: not known. */
type Contents = ReadonlySet<string>;
const NOT_KNOWN: Contents = new Set();

/** The key of a source's file, and the one its picture check is kept under. */
function sourceKeys(url: string): { key: string; checkKey: string }[] {
  const engine = engineOfViewPath(new URL(url, 'http://castcut.local').pathname);
  return adultRefKeys({ url })
    .filter(key => key.startsWith('f:'))
    .map(key => ({ key, checkKey: untracedCheckKey(key, engine) }));
}

/** Did the server's own check pass this content under this name, on what it needs to be asked? */
const gatePassed = (key: string, sha256: string, need: { full: boolean; skin: boolean }) =>
  stillAnswered(readGateVerdict(gateKeyOf(key), sha256), { full: need.full, bare: need.skin });

/** A stored yes, of the strength this file needs, about what the link says it held. */
function passedThen(url: string, contents: Contents): boolean {
  return sourceKeys(url).some(({ key, checkKey }) => {
    const engine = checkKey === key ? null : 'another';
    const name = comfyRefFromViewUrl(url)?.filename;
    const need = stillNeedOf(key, { engine, name });
    return [...contents].some(sha256 => {
      if (unsettledContents().has(sha256)) return false;
      const full = gatePassed(key, sha256, need);
      const read = readComfyFileCheck(checkKey, sha256)?.state;
      return full ? read !== 'withheld' : read === 'clear' && need.clean;
    });
  });
}

/** Does an answer on record keep what was made from this in, though the file is gone? */
function waitsForReview(key: string, contents: Contents): boolean {
  return contents.size > 0
    ? [...contents].some(contentWaitsForPerson)
    : gateAnswersOnFile(key).some(answer => bareAnswerStands(answer) || ageUnsettled(answer));
}

/**
 * Does this content wait by an answer on record: not clearly adult, or bare skin where the files on
 * record with it are asked about that? For what has the content and names no file any more: of a
 * scene that may show nudity, it doesn't wait for bare skin. Or by one on another version of it.
 */
const contentWaitsByAnswer = (sha256: string): boolean =>
  contentNotClearlyAdult(sha256) ||
  (gateAnswersOnContent(sha256).some(bareAnswerStands) && contentFullCheck(sha256).bare) ||
  waitsByAnotherVersion(sha256);
const contentNotClearlyAdult = (sha256: string): boolean =>
  gateAnswersOnContent(sha256).some(
    answer => bareAnswerStands(answer) && answer.why === NOT_ORDINARY_WHY
  );

/**
 * What was packed or sent already, by its content: an answer on record about it, then the held lists
 * (the account's own and the shared one, `index`, then the install's others). May throw.
 */
export function packedContentLeaving(
  owner: string,
  sha256: string,
  index: AdultHeldIndex
): LeavingVerdict {
  if (refusedContents().has(sha256)) return 'adult';
  const own = heldVerdict(index, { sha256 });
  const other = adultHeldContentElsewhere(owner)?.(sha256);
  if (own === 'adult' || other === 'withheld') return 'adult';
  const waits = own === 'waiting' || other || unsettledContents().has(sha256);
  // (Looked up in what is known of all: a ZIP asks about thousands.)
  // Nobody seen in it is in no such list for the content itself.
  const answered =
    (waitingContents().has(sha256) && contentWaitsByAnswer(sha256)) ||
    waitsUnderAnotherName(sha256);
  return waits || answered ? 'waiting' : 'go';
}

/** Did the server's own check pass this file then, or this content under any name? */
function passedOnRecord(key: string, contents: Contents, need: { full: boolean; skin: boolean }) {
  if (contents.size === 0) {
    const answers = gateAnswersOnFile(key);
    const asks = { full: need.full, bare: need.skin };
    return answers.length > 0 && answers.every(answer => stillAnswered(answer, asks));
  }
  return [...contents].some(
    sha256 =>
      gatePassed(key, sha256, need) ||
      gateAnswersOnContent(sha256).some(answer =>
        stillAnswered(answer, { full: need.full, bare: need.skin })
      )
  );
}

/**
 * The app's own kept originals of a file that is gone, asked about in its place: those with the
 * content the link knows, if it does. The strictest; null: there is none.
 */
function keptInstead(key: string, contents: Contents, asked: Asked): LeavingVerdict | null {
  let verdict: LeavingVerdict | null = null;
  for (const { owner, id } of galleryRowsListing(key)) {
    const copy = keptEntryRefs(owner || null, id).copies.get(key);
    if (!copy) continue;
    const where = { userId: owner || null, entryId: id, index: copy.index };
    const file = readGalleryOriginalFile(where);
    if (!file || (contents.size > 0 && !contents.has(sha256Hex(file.buffer)))) continue;
    const state = keptFileCheckState({
      ...{ owner, entryId: id, index: copy.index, source: copy.source },
      ...{ engineId: null, link: false },
      ...(asked.knownOnly ? { knownOnly: true } : {}),
    });
    const said = state === 'withheld' ? 'adult' : state === 'clear' ? 'go' : 'waiting';
    verdict = stricter<LeavingVerdict>(verdict ?? 'go', said);
  }
  return verdict;
}

/**
 * A source that is gone: its link and the answers on record decide, then the app's own copy of it,
 * and whether what is left needs the full check.
 */
function goneSource(keys: readonly string[], contents: Contents, asked: Asked): SourceAnswer {
  let answer: SourceAnswer = said('unknown');
  for (const key of keys) {
    if (!key.startsWith('f:')) continue;
    if (contents.size === 0 && refusedFile(key)) return said('adult');
    if (waitsForReview(key, contents)) {
      answer = stricterMadeFrom<SourceVerdict>(answer, said('waiting'));
      continue;
    }
    const need = stillNeedOf(key);
    if (need.clean || passedOnRecord(key, contents, need)) continue;
    const kept = keptInstead(key, contents, asked);
    if (kept) {
      answer = stricterMadeFrom<SourceVerdict>(answer, said(kept));
      continue;
    }
    answer = { ...answer, full: true, bare: answer.bare || need.skin };
  }
  return answer;
}

/** goesByItsRow, for an address. */
function wentByItsRow(url: string): boolean {
  if (engineOfViewPath(new URL(url, 'http://castcut.local').pathname)) return false;
  const file = comfyRefFromViewUrl(url);
  return file !== null && goesByItsRow(file, comfyFileOwners(file));
}

type AddressAsked = {
  /** What its link says it held. */
  contents?: Contents;
  /** Given the hash of what was read. */
  sees?: (sha256: string) => void;
};

async function askAddress(
  url: string,
  asked: Asked,
  how: AddressAsked = {}
): Promise<SourceAnswer> {
  // (Asked from within a film with this file, that film isn't asked about again: not kept.)
  const within = filmsAt(url, asked).some(film => asked.path.includes(film.id));
  const id = how.sees || within ? '' : [url, ...(how.contents ?? [])].join(' ');
  const known = asked.answers.get(id);
  if (known) return known;
  const answer = await askAddressNow(url, asked, how);
  if (id) asked.answers.set(id, answer);
  return answer;
}

async function askAddressNow(
  url: string,
  asked: Asked,
  { contents = NOT_KNOWN, sees }: AddressAsked
): Promise<SourceAnswer> {
  const { owner, index } = asked;
  const kept = keptMediaOf(url);
  if (kept?.identity) {
    // Replaced or removed since: it says nothing about what was made from the one before.
    if (!(await identityLockIs(owner, contents))) return contentAlone(contents);
    return said(identityLockLeaving(owner, index) ?? 'unknown');
  }
  if (kept) {
    const verdict = await sourceLeaving(kept.entryId, asked);
    // The entry is gone: an answer that waits for a person still says, as for a file that is gone.
    const waits = verdict === 'unknown' && [...contents].some(contentWaitsForPerson);
    return said(waits ? 'waiting' : verdict);
  }
  let made = stricterMadeFrom(
    await toolSourceLeaving(url, asked),
    await filmsAtLeaving(url, asked)
  );
  if (!sees && !made.full && !mayBeUntracedAddress(url)) return made;
  const options = { ...(sees ? { sees } : {}) };
  let read = await readToLeave(
    url,
    { userId: owner || null, reader: comfyReaderForOwner(owner) },
    { ...options, madeFrom: made }
  );
  let anothers = false;
  if (read.why === 'another') {
    // It is there, and another account's: read by the server itself, which starts its check.
    anothers = true;
    made = stricterMadeFrom(made, await anothersSources(url, asked));
    const reader = comfyReaderForOwner(COMFY_OWNER_ADMIN);
    read = await readToLeave(url, { userId: null, reader }, { ...options, madeFrom: made });
  }
  const above: SourceAnswer = { ...made, full: false, bare: false };
  // Nothing of it to compare: the row the server confirmed then says enough of what isn't sent.
  if (!sees && read.verdict === 'unread' && !anothers && wentByItsRow(url)) return made;
  let answer: SourceAnswer;
  if (read.verdict !== 'unread') {
    answer = stricterMadeFrom(above, said<SourceVerdict>(read.verdict));
  } else if (read.why === 'gone') {
    const keys = adultRefKeys({ url });
    // What it needed because of its own sources is needed by what is left of it.
    answer = stricterMadeFrom<SourceVerdict>(made, goneSource(keys, contents, asked));
  } else if (
    contents.size === 0 &&
    sourceKeys(url).some(each => refusedFile(each.key, each.checkKey))
  ) {
    answer = said('adult');
  } else if (passedThen(url, contents)) {
    answer = above;
  } else {
    // It couldn't be reached, or not yet told whose it is: never judged, so it waits.
    answer = stricterMadeFrom(above, said<SourceVerdict>('waiting', read.why !== 'another'));
  }
  // Another account's is said to wait, whatever it waits for.
  return anothers && answer.verdict === 'adult' ? { ...answer, verdict: 'waiting' } : answer;
}

/** What another account's file was made from, by that account's links, and what any list holds of it. */
async function anothersSources(url: string, asked: Asked): Promise<MadeFromAnswer> {
  let answer: MadeFromAnswer = said('go');
  if (adultHeldElsewhere(asked.owner)({ url })) answer = said('waiting');
  const owners = new Set(
    sourceKeys(url).flatMap(({ key }) => comfyFileOwnersByKey(key).map(row => scopeOf(row.owner)))
  );
  for (const owner of owners) {
    if (owner === asked.owner || owner === COMFY_OWNER_ADMIN) continue;
    const index = adultHeldIndexFor(owner || null);
    const theirs = { ...asked, owner, index, judged: new Map(), answers: new Map() };
    answer = stricterMadeFrom(answer, await toolSourceLeaving(url, theirs));
    answer = stricterMadeFrom(answer, await filmsAtLeaving(url, theirs));
  }
  return answer;
}

/** The films that have what is at this address as their own file. */
const filmsAt = (url: string, asked: Asked) =>
  sourceKeys(url).flatMap(({ key }) => adultFilmsOfFile(asked.owner, key));

/**
 * May what is in the film at this address go? Several films can share a name: those whose kept
 * original is the very file (`sha256`: what it holds, when that was read). None is, or that can't be
 * told: all of them. A film alone with its name counts whatever the file holds.
 */
async function filmsAtLeaving(url: string, asked: Asked, sha256?: string): Promise<MadeFromAnswer> {
  const films = filmsAt(url, asked).filter(film => !asked.path.includes(film.id));
  if (films.length === 0) return said('go');
  let its = films;
  if (films.length > 1) {
    let content = sha256;
    if (!content) {
      const who = { userId: asked.owner || null, reader: comfyReaderForOwner(asked.owner) };
      const sees = (read: string) => {
        content = read;
      };
      await readToLeave(url, who, { sees, madeFrom: said('go') });
    }
    const same = films.filter(({ owner, id }) => {
      const kept = readGalleryOriginalFile({ userId: owner || null, entryId: id });
      return kept !== null && sha256Hex(kept.buffer) === content;
    });
    if (same.length > 0) its = same;
  }
  let verdict: LeavingVerdict = 'go';
  for (const { owner, id } of its) {
    const row = readGalleryEntryForCheck(owner, id);
    if (row === 'unreadable') return said('adult');
    const own =
      owner === asked.owner ? asked : { ...asked, owner, judged: new Map(), answers: new Map() };
    verdict = stricter(verdict, await filmPartsLeaving(id, row, own));
  }
  return said(verdict);
}

/** filmsAtLeaving for a ComfyUI file read to be sent, by what it holds. Throws as madeFromLeaving. */
export async function filmsOfFileLeaving(
  owner: string | null,
  file: FileRef,
  sha256: string,
  comfyUrl: string
): Promise<LeavingVerdict> {
  const url = viewAddress(null, file);
  if (sourceKeys(url).every(({ key }) => adultFilmsOfFile(owner, key).length === 0)) return 'go';
  const asked = askFor(owner, adultHeldIndexFor(owner), comfyUrl);
  const { verdict } = await filmsAtLeaving(url, asked, sha256);
  if (asked.failures.length > 0) throw asked.failures[0];
  return verdict;
}

/**
 * May what is in a film go: the shots its row names (`rowToo`), whatever the row looks like, and what
 * only the server's own links say is in it? A part that is gone with nothing on record says nothing.
 * A film with neither a row nor a link isn't known as one: its own frames are checked, no more.
 */
async function filmPartsLeaving(
  entryId: string,
  row: ComfyGalleryEntry | null,
  from: Asked,
  rowToo = true
): Promise<LeavingVerdict> {
  const asked = { ...from, path: [...from.path, entryId] };
  let verdict: LeavingVerdict = 'go';
  const add = (each: SourceVerdict) => {
    if (each !== 'unknown') verdict = stricter(verdict, each);
  };
  const shots = rowToo ? ((row?.cutRecipe?.shots ?? []) as readonly AdultShotLike[]) : [];
  for (const shot of shots) add(await shotLeaving(shot, asked));
  for (const link of adultFilmLinkedParts(asked.owner, entryId, row)) {
    // Found through a row of the account the link is of.
    const theirs =
      link.owner === asked.owner
        ? asked
        : { ...asked, owner: link.owner, judged: new Map(), answers: new Map() };
    const goes = new Set<string>();
    for (const id of link.entries) {
      const each = await sourceLeaving(id, theirs);
      if (each === 'go') goes.add(id);
      add(each);
    }
    for (const { key, address } of link.files) {
      const name = address && comfyRefFromViewUrl(address)?.filename;
      // (No sound: the picture check says nothing of one.)
      if (name && !pictureCheckApplies(name, null)) continue;
      const answer =
        address && !asked.knownOnly
          ? await askAddress(address, theirs)
          : goneSource([key], NOT_KNOWN, theirs);
      // Out of reach: waited for only when its entry doesn't tell.
      const told = () => galleryRowsListing(key).some(each => goes.has(each.id));
      if (answer.unread && told()) continue;
      if (answer.unread) asked.notes.sourceUnread = true;
      add(answer.verdict);
    }
  }
  const said = verdict as LeavingVerdict;
  if (said === 'waiting' && !asked.notes.sourceUnread) asked.notes.sourceWaits = true;
  return said;
}

/**
 * A tool's own file follows what the tool made it from through its link (the held list). Every
 * source its links name is asked about here as well, as deep as it goes.
 */
async function toolSourceLeaving(url: string, asked: Asked): Promise<MadeFromAnswer> {
  let answer: MadeFromAnswer = said('go');
  const name = adultRefKeys({ url }).find(key => key.startsWith('f:')) ?? url;
  // A loop: each was asked about once, and the links say the rest.
  if (asked.path.includes(name)) return answer;
  const links = adultFileSources(asked.owner, url);
  if (links.length === 0) return answer;
  if (asked.path.length > MAX_DEPTH) return said('waiting');
  const add = (each: SourceAnswer) => {
    // Gone: its link says whether it is held.
    const verdict = each.verdict === 'unknown' ? 'go' : each.verdict;
    answer = stricterMadeFrom<LeavingVerdict>(answer, { ...each, verdict });
  };
  for (const link of links) {
    // An answer on record about what it was made from.
    const refused = link.hashes.size > 0 ? refusedContents() : null;
    if (refused && [...link.hashes].some(hash => refused.has(hash))) return said('adult');
    if ([...link.hashes].some(hash => unsettledContents().has(hash) || contentWaitsByAnswer(hash)))
      add(said('waiting'));
    const next = { ...asked, path: [...asked.path, name] };
    for (const address of link.addresses) {
      add(await askAddress(address, next, { contents: link.hashes }));
    }
    // Found through a row of the account the link is of.
    const theirs =
      link.owner === asked.owner
        ? next
        : { ...next, owner: link.owner, judged: new Map(), answers: new Map() };
    for (const entryId of link.entries) add(await askEntry(entryId, link.hashes, theirs));
    for (const { key, address } of link.files) {
      add(
        address ? await askFound(address, link.hashes, next) : goneSource([key], link.hashes, next)
      );
    }
  }
  if (answer.verdict === 'waiting') {
    asked.notes[answer.unread ? 'sourceUnread' : 'sourceWaits'] = true;
  }
  return answer;
}

/**
 * A source found through the Gallery row that lists its file now, judged by what the link says it
 * was made from.
 */
async function askFound(address: string, contents: Contents, asked: Asked): Promise<SourceAnswer> {
  let content = '';
  const sees = (sha256: string) => {
    content = sha256;
  };
  const answer = await askAddress(address, asked, { contents, sees });
  // (Out of reach, and passed then: about what the link says it held.)
  if (answer.verdict !== 'go' || contents.size === 0 || !content) return answer;
  return contents.has(content)
    ? answer
    : goneSource(adultRefKeys({ url: address }), contents, asked);
}

/** askFound, for a source its link names by its entry. */
async function askEntry(entryId: string, contents: Contents, asked: Asked): Promise<SourceAnswer> {
  const notes: Asked['notes'] = {};
  const verdict = await sourceLeaving(entryId, { ...asked, notes });
  const unread = Boolean(notes.sourceUnread);
  if (verdict === 'adult' || (verdict === 'waiting' && contents.size === 0)) {
    return said(verdict, unread && verdict === 'waiting');
  }
  const { refs, files } = keptEntryRefs(asked.owner, entryId);
  if (verdict === 'waiting') {
    // Out of reach, and the picture it was made from passed then: that counts.
    const passed = refs.some(({ url }) => url && passedThen(url, contents));
    return unread && passed ? said('go') : said('waiting', unread);
  }
  if (verdict === 'go') {
    if (contents.size === 0) return said('go');
    if (files.some(([, content]) => contents.has(content() ?? ''))) return said('go');
    for (const { url } of refs) {
      if (!url) continue;
      const found = await askFound(url, contents, asked);
      if (found.verdict !== 'unknown') return found;
    }
  }
  return goneSource(refs.flatMap(adultRefKeys), contents, asked);
}

/**
 * May this ComfyUI file go, by everything its link says it was made from? 'go' also when it has no
 * link. Its own hold and its own check are the caller's (file-read-server.ts). Throws when the
 * links or the held list can't be read.
 */
export async function madeFromLeaving(
  owner: string | null,
  file: FileRef,
  comfyUrl: string
): Promise<MadeFromAnswer> {
  const url = viewAddress(null, file);
  if (adultFileSources(owner, url).length === 0) return said('go');
  const asked = askFor(owner, adultHeldIndexFor(owner), comfyUrl);
  const answer = await toolSourceLeaving(url, asked);
  if (asked.failures.length > 0) throw asked.failures[0];
  return answer;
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

/**
 * May what an entry was made from, or what is in a film, go by its own links, asked about now? For an
 * entry with no Gallery row any more. A source that is gone with nothing on record says nothing.
 * Throws when the links or an answer can't be read.
 */
export async function entrySourcesLeaving(
  owner: string | null,
  entryId: string,
  index: AdultHeldIndex,
  comfyUrl: string
): Promise<LeavingVerdict> {
  const asked = askFor(owner, index, comfyUrl, [entryId]);
  let verdict: LeavingVerdict = 'go';
  for (const source of adultEntryLinks(owner, entryId).madeFrom ?? []) {
    const each = source.a
      ? await addressLeaving(source.a, asked)
      : await sourceLeaving(source.e ?? '', asked);
    if (each !== 'unknown') verdict = stricter(verdict, each);
  }
  verdict = stricter(verdict, await filmPartsLeaving(entryId, null, asked));
  if (asked.failures.length > 0) throw asked.failures[0];
  return verdict;
}

/** May a shot of a film go: its entry, its clip and what is over it? */
async function shotLeaving(shot: AdultShotLike, asked: Asked): Promise<SourceVerdict> {
  let verdict: SourceVerdict = 'go';
  for (const ref of adultShotRefs(shot)) verdict = stricter(verdict, heldVerdict(asked.index, ref));
  const entryId = shot.entryId?.trim();
  const url = shot.url?.trim();
  const entry = entryId ? await sourceLeaving(entryId, asked) : 'unknown';
  const clip = url ? await askAddress(url, asked) : said<SourceVerdict>('unknown');
  // Out of reach: waited for only when its entry doesn't tell.
  const unread = clip.unread && entry === 'go';
  if (clip.unread && !unread) asked.notes.sourceUnread = true;
  const own = [entry, unread ? 'unknown' : clip.verdict] as const;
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
      const answer = source.a
        ? await askAddress(source.a, asked)
        : said(await sourceLeaving(source.e ?? '', asked));
      const each = answer.verdict;
      // Out of reach, but told from when this was saved: its link says whether it is held.
      if (each === 'unknown' || (answer.unread && source.ok)) {
        if (source.a && !source.ok) untold = true;
        continue;
      }
      if (answer.unread) asked.notes.sourceUnread = true;
      else if (each === 'waiting') asked.notes.sourceWaits = true;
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
  /** Only the full check lets it go: what it, or its file, was made from needs that. */
  full?: { bare: boolean };
  /** Only what is known of it: no check is started. */
  knownOnly?: boolean;
  /** Its small copy, though it has an original. */
  small?: boolean;
  /** It has new content: what it is saved as counts only when its bytes are that. */
  byContent?: boolean;
}): { state: ReturnType<typeof untracedFileState>; file: FileRef; sha256: string } | undefined {
  const { entryId, index, source, engineId } = input;
  const owner = scopeOf(input.owner);
  const where = { userId: owner || null, entryId, index };
  const original = input.small ? null : readGalleryOriginalFile(where);
  const kept = original ?? readGalleryThumbFile(where);
  if (!kept) return undefined;
  // A small copy beside its original: a frame of it, when that is a clip.
  const ofClip = input.small === true && isOfClip(where);
  const unknownType = kept.contentType === 'application/octet-stream';
  const extension = /\.[a-z0-9]{1,8}$/i.exec(original?.filename ?? '')?.[0] ?? '';
  const checked =
    original && source
      ? source
      : keptFileRef(owner, entryId, index, original ? (original.filename ?? '') : null);
  const sha256 = sha256Hex(kept.buffer);
  const linked = input.withoutRow ? linkedSourceOf(owner, entryId, checked, sha256) : null;
  if (input.link !== false && !input.knownOnly && !linked?.fileKey) {
    recordAdultKeptCopy(owner, entryId, { file: checked, sha256 });
  }
  // Saved as something the picture check doesn't read (sound, a mesh), but a picture or a clip by its
  // bytes. With no row to say what it is: read as a picture unless it is known as one of those.
  const byBytes = /^(?:image|video)\//i.test(kept.contentType)
    ? null
    : (pictureTypeOf(kept.buffer) ??
      ((input.withoutRow || input.byContent) && !soundOrMesh(kept.buffer) ? 'image/png' : null));
  const state = untracedFileState({
    // Under its own name's key, and read as what it is.
    file: byBytes ? { ...checked, filename: `original-${index}` } : checked,
    ...(byBytes ? { fileKey: adultFileKey(checked) ?? undefined } : {}),
    sha256,
    // Nothing says what kind of file it is: read as a picture, which lets nothing by unread.
    contentType:
      byBytes ?? (!unknownType ? kept.contentType : source || extension ? null : 'image/png'),
    bytes: kept.buffer,
    keptBy: owner,
    ...(checked === source ? {} : { copyOf: `e:${entryId}` }),
    load: async () => {
      const again = original ? readGalleryOriginalFile(where) : readGalleryThumbFile(where);
      if (!again) throw new Error('the file is gone');
      return again.buffer;
    },
    ...(original && source && engineId ? { engine: engineId } : {}),
    ...(ofClip ? { ofClip: true } : {}),
    ...(input.requeue ? { requeue: true } : {}),
    ...(input.knownOnly ? { knownOnly: true } : {}),
    // A copy of a job's output the app queued: it waits for the server's own check, said as that.
    ...(original && source && sourceTraced(source, engineId, sha256) ? { traced: true } : {}),
    ...(linked ?? {}),
    ...(input.full ? { needsGate: true, ...(input.full.bare ? { bare: true } : {}) } : {}),
  });
  return { state, file: checked, sha256 };
}

// Looked for in the bytes themselves: a long film is larger than a string may be.
const holds = (bytes: Buffer, ...any: string[]): boolean =>
  any.some(each => bytes.includes(each, 0, 'latin1'));
/** Does an MP4 or MOV hold a track of this kind ("vide", "soun")? */
function holdsTrack(bytes: Buffer, kind: string): boolean {
  for (let at = bytes.indexOf('hdlr'); at >= 0; at = bytes.indexOf('hdlr', at + 4)) {
    if (bytes.toString('latin1', at + 12, at + 16) === kind) return true;
  }
  return false;
}
/** Is its list of tracks compressed ("cmov" in "moov"), so that it can't be read here? */
function hidesTracks(bytes: Buffer): boolean {
  for (let at = bytes.indexOf('moov'); at >= 0; at = bytes.indexOf('moov', at + 4)) {
    if (bytes.toString('latin1', at + 8, at + 12) === 'cmov') return true;
  }
  return false;
}
const EBML = '\x1a\x45\xdf\xa3';
/** A Matroska video track: its codec's name, or its track type. */
const WEBM_VIDEO = [
  ...['VP', 'AV1', 'MPEG', 'MJPEG', 'THEORA', 'UNCOMPRESSED', 'QUICKTIME', 'MS', 'REAL'],
  ...['PRORES', 'FFV1'],
].map(codec => `V_${codec}`);
const WEBM_SOUND = ['OPUS', 'VORBIS', 'AAC', 'MPEG', 'PCM', 'FLAC'].map(codec => `A_${codec}`);

/** What a picture or a clip is, by the file's own bytes; null: not one of those known. */
function pictureTypeOf(bytes: Buffer): string | null {
  const head = bytes.toString('latin1', 0, 12);
  if (/^(?:\x89PNG|\xff\xd8\xff|GIF8|BM)/.test(head)) return 'image/png';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/png';
  if (head.startsWith('RIFF') && head.endsWith('AVI ')) return 'video/x-msvideo';
  // MP4 and MOV, and WebM and Matroska, hold sound alone too: a video track makes them a clip,
  // whatever the file starts with.
  if (holdsTrack(bytes, 'vide') || hidesTracks(bytes)) return 'video/mp4';
  // (The track type is three bytes, which a song's own data can hold: looked for in the header.)
  if (
    holds(bytes, EBML) &&
    (holds(bytes, ...WEBM_VIDEO) || holds(bytes.subarray(0, 65_536), '\x83\x81\x01'))
  )
    return 'video/webm';
  // Classic and big TIFF, either byte order.
  if (/^(?:II[*+]\0|MM\0[*+])/.test(head)) return 'image/tiff';
  const text = bytes.toString('utf8', 0, 65_536);
  return /^\ufeff?\s*</.test(text) && /<(?:\w+:)?svg[\s>]/i.test(text) ? 'image/svg+xml' : null;
}

const isClipBytes = (bytes: Buffer) => pictureTypeOf(bytes)?.startsWith('video/') === true;

/** Is this file's original a clip, by its bytes? */
const isOfClip = (where: Parameters<typeof readGalleryOriginalFile>[0]): boolean => {
  const original = readGalleryOriginalFile(where);
  return original !== null && isClipBytes(original.buffer);
};

/** Sound, a mesh or plain words by the file's own bytes: nothing the picture check could read. */
function soundOrMesh(bytes: Buffer): boolean {
  const start = bytes.subarray(0, 4096);
  const head = start.toString('latin1');
  if (
    /^(?:ID3|\xff[\xe2-\xff]|\xff[\xf0\xf1\xf8\xf9]|fLaC|RIFF[^]{4}WAVE|glTF|ply\r?\n)/.test(head)
  )
    return true;
  if (head.startsWith('OggS')) return !/theora|fishead|OVP80|BBCD/.test(head);
  if (head.slice(4, 8) === 'ftyp') return holdsTrack(bytes, 'soun');
  if (head.startsWith(EBML)) return holds(bytes, ...WEBM_SOUND);
  // A binary STL: a header, a count, and 50 bytes for each triangle.
  if (start.length >= 84 && bytes.length === 84 + start.readUInt32LE(80) * 50) return true;
  // Words (an OBJ, a text STL, a glTF): no control characters, valid text, and no markup.
  if (bytes.length === 0 || /[\x00-\x08\x0e-\x1f\x7f]|^\s*</.test(head)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(start, { stream: true });
    return true;
  } catch {
    return false;
  }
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
  const needs = keys.map(key => stillNeedOf(key));
  const gate = {
    ...(needs.some(need => need.full) ? { needsGate: true } : {}),
    ...(needs.some(need => need.skin) ? { bare: true } : {}),
  };
  const rank = { clear: 0, pending: 1, withheld: 2 };
  let found: { fileKey: string; engine?: string; rank: number } | null = null;
  for (const fileKey of sources.includes(`h:${sha256}`) ? keys : []) {
    for (const engine of [undefined, ...OWNED_ENGINE_IDS]) {
      const check = readStoredFileCheck(untracedCheckKey(fileKey, engine), sha256);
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
function sourceTraced(source: FileRef, engineId: string | null, sha256: string): boolean {
  try {
    const file = {
      filename: source.filename,
      subfolder: source.subfolder ?? '',
      type: source.type || 'output',
    };
    return engineId
      ? !engineFileUntraced(engineId as OwnedEngineId, file)
      : queuedOutputNeedsLeaveCheck(file, comfyFileOwners(file), sha256);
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
export async function keptCopyLeaving(input: KeptCopyAsked): Promise<LeavingVerdict> {
  const verdict = await keptCopyVerdict(input);
  return verdict === 'not checked' || verdict === 'too large' ? 'adult' : verdict;
}

type KeptNotes = {
  sourceUnread?: boolean;
  sourceWaits?: boolean;
  /** One of its files is larger than the app can read (over 2 GB): no check of it can run. */
  tooLarge?: boolean;
  /** Its file, its row or a list couldn't be read or written: 'adult' says only that. */
  failed?: boolean;
};
const noteFailure = (error: unknown, notes?: KeptNotes): void => {
  if (!notes) return;
  if ((error as NodeJS.ErrnoException | null)?.code === 'ERR_FS_FILE_TOO_LARGE')
    notes.tooLarge = true;
  else notes.failed = true;
};

type KeptCopyAsked = {
  owner: string | null;
  entryId: string;
  index: AdultHeldIndex;
  comfyUrl: string;
  /** The entry as the page sent it, for one the server has no row of. */
  sent?: KeptSource & { promptId?: string };
  /** Told here: it waits because what it was made from couldn't be read just now. */
  notes?: KeptNotes;
  /** An entry with no row that nothing uses (media-cleanup-server.ts): no check is started for it. */
  unused?: boolean;
};

/** keptCopyLeaving, saying apart what stays only because it couldn't be told. */
export async function keptCopyVerdict(
  input: KeptCopyAsked
): Promise<LeavingVerdict | 'not checked' | 'too large'> {
  const { index, notes = {} } = input;
  // What another list holds of it, when the index was asked that (withEveryListOfKept).
  try {
    const { refs } = keptEntryRefs(input.owner, input.entryId);
    if (refs.some(ref => heldElsewhere(index, ref) === 'held')) return 'adult';
    if (refs.some(ref => heldElsewhere(index, ref))) {
      const held = refs.some(ref => index.held(ref) && !onlyNotChecked(index, ref));
      return held || keptContentLeaving(scopeOf(input.owner), input.entryId, index) === 'adult'
        ? 'adult'
        : 'not checked';
    }
  } catch (error) {
    noteFailure(error, notes);
    console.error('[file-owner] a kept copy could not be checked before it left:', error);
    return 'adult';
  }
  const verdict = await entryLeaving(
    input.entryId,
    {
      ...askFor(input.owner, input.index, input.comfyUrl),
      notes,
      ...(input.unused ? { knownOnly: true } : {}),
    },
    input.sent
  );
  // Only a source's picture can be 'unknown'.
  if (verdict === 'unknown') return 'waiting';
  const said =
    verdict === 'go'
      ? keptContentLeaving(scopeOf(input.owner), input.entryId, input.index, undefined, notes)
      : verdict;
  return said === 'adult' && notes.tooLarge ? 'too large' : said;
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
export function keptContentLeaving(
  owner: string,
  entryId: string,
  index: AdultHeldIndex,
  waitingAt?: Set<number>,
  notes?: KeptNotes
): LeavingVerdict {
  try {
    const elsewhere = adultHeldContentElsewhere(owner);
    const refused = refusedContents();
    const unsettled = unsettledContents();
    if (!elsewhere && !index.hashes && refused.size + unsettled.size === 0) return 'go';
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
        if (own === 'waiting' || other || (sha256 && unsettled.has(sha256))) {
          verdict = 'waiting';
          waitingAt?.add(at);
        }
      }
    }
    return verdict;
  } catch (error) {
    noteFailure(error, notes);
    console.error('[file-owner] a kept copy could not be checked before it left:', error);
    return 'adult';
  }
}

/** The check of an entry's small copy, by itself (keptFileCheck). */
const smallCopyState = (
  owner: string,
  entryId: string,
  index: number,
  { full, bare }: { full: boolean; bare: boolean },
  knownOnly = false
) =>
  keptFileCheckState({
    ...{ owner, entryId, index, source: null, engineId: null, link: false, small: true, knownOnly },
    ...(full ? { full: { bare } } : {}),
  });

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
  // What the entry was made from counts for its copies too.
  const need = keptCopyFullCheck(entryId);
  /** By index: what a kept file with new content needs (kept-file-need-server.ts). */
  const renewed = new Map<number, { full: boolean; bare: boolean }>();
  const read = new Set<number>();
  const check = (
    index: number,
    source: FileRef | null,
    engineId: string | null,
    link = true,
    asks?: { bare: boolean }
  ): boolean => {
    if (source === null && checked.has(index)) return true;
    if (source === null) checked.add(index);
    const own = renewed.get(index);
    const full =
      asks || need.full || own?.full
        ? { bare: asks?.bare === true || need.bare || own?.bare === true }
        : undefined;
    const byContent = own !== undefined;
    const state = keptFileCheckState({
      ...{ owner, entryId, index, source, engineId, link, full, byContent },
    });
    if (state === undefined) return false;
    read.add(index);
    tell(index, state);
    return true;
  };
  const tell = (index: number, state: ReturnType<typeof keptFileCheckState>): void => {
    if (state === 'withheld') verdict = 'adult';
    else if (state === 'pending' || state === 'unheld') {
      verdict = stricter(verdict, 'waiting');
      if (!isSource) asked.waitingAt?.add(index);
    }
  };
  try {
    const row = readGalleryEntryForCheck(owner, entryId);
    if (row === 'unreadable') return 'adult';
    const files = row
      ? keptGalleryFileIndexes({ userId: owner || null, entryId })
      : { originals: [], thumbs: [] };
    const originals = new Set(files.originals);
    for (const index of new Set([...files.originals, ...files.thumbs])) {
      const part = originals.has(index) ? 'original' : 'small';
      const own = needOfContent(owner, entryId, index, part);
      if (own) renewed.set(index, own);
    }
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
    // What is in a film, whatever its row looks like or whether it has one (own-saves.ts knows only
    // the row the app itself saves: its shots are asked about above). With no copy of it here, its
    // file in ComfyUI is asked about so where that is read.
    if (!row || isSource || files.originals.length + files.thumbs.length > 0) {
      const shotsAsked = madeOf === 'shots' && links !== null && !links.kept;
      verdict = stricter(verdict, await filmPartsLeaving(entryId, row, asked, !shotsAsked));
      if (verdict === 'adult') return 'adult';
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
    if (row && madeOf && need.full) {
      // (Not linked to the file checked, as above.)
      for (const index of new Set([...files.originals, ...files.thumbs])) {
        check(index, null, null, false);
      }
    }
    // A still a tool made: asked about itself too, not only what it was made from.
    if (row && madeOf === 'source' && own) {
      for (const index of new Set([...files.originals, ...files.thumbs])) {
        const where = { userId: owner || null, entryId, index };
        const kept = readGalleryOriginalFile(where) ?? readGalleryThumbFile(where);
        // (Told by its bytes: only a still.)
        const clip = !kept || isClipBytes(kept.buffer) || soundOrMesh(kept.buffer);
        if (!clip) check(index, null, null, false);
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
      // The copy is of this file: what that was made from is asked about, as for the file itself.
      const made = await toolSourceLeaving(address, { ...asked, path: [...asked.path, entryId] });
      if (made.verdict === 'adult') return 'adult';
      if (made.verdict === 'waiting') {
        verdict = stricter(verdict, 'waiting');
        if (!isSource) asked.waitingAt?.add(index);
      }
      const full = made.full ? { bare: made.bare } : undefined;
      if (!full && !need.full && !renewed.has(index)) {
        if (!(await untracedSource(owner, engineId, file, comfyUrl))) continue;
        if (!engineId && keptAsConfirmed(owner, entryId, index, file)) continue;
      }
      if (check(index, file, engineId, true, full) || !isSource) continue;
      const within = { ...asked, path: [...asked.path, entryId] };
      verdict = stricter(verdict, await addressLeaving(address, within));
    }
    if (row) {
      for (const index of new Set([...files.originals, ...files.thumbs])) {
        if (!row.images?.[index]?.filename?.trim()) check(index, null, null);
      }
      // One with new content, and nothing above had checked.
      for (const index of renewed.keys()) if (!read.has(index)) check(index, null, null, false);
      // A small copy that did, beside its original: nothing else reads it.
      for (const index of files.thumbs) {
        const own = originals.has(index)
          ? needOfContent(owner, entryId, index, 'small', () =>
              isOfClip({ userId: owner || null, entryId, index })
            )
          : null;
        if (own) tell(index, smallCopyState(owner, entryId, index, own));
      }
    } else {
      // No row says what it is (a plate kept from pixels, a Story still, what a deleted take left):
      // every kept file gets the check it needs then (kept-file-need-server.ts) — never let go
      // unread. One saved with what it was made from (madeFromUrl) follows that picture's hold too
      // (heldVerdict above): the page's word can only add a hold, never stand in for the check.
      // What the page sends about it (`sent`) changes neither.
      const kept = keptGalleryFileIndexes({ userId: owner || null, entryId });
      const indexes = new Set([...kept.originals, ...kept.thumbs]);
      // Nothing of it is here: as a source, nothing can be told from it.
      if (indexes.size === 0 && isSource && verdict === 'go') return 'unknown';
      for (const index of indexes) {
        const need = needWithoutRow(owner, entryId, index);
        const state = keptFileCheckState({
          owner,
          entryId,
          index,
          source: null,
          engineId: null,
          withoutRow: true,
          ...(need.full ? { full: { bare: need.bare } } : {}),
          ...(asked.knownOnly ? { knownOnly: true } : {}),
        });
        if (state === 'withheld') verdict = 'adult';
        // Undefined: gone since it was listed.
        else if (state === 'pending' || state === 'unheld' || state === undefined) {
          verdict = stricter(verdict, 'waiting');
        }
        // A small copy with new content, beside its original: nothing else reads it.
        const own =
          kept.originals.includes(index) && kept.thumbs.includes(index)
            ? needOfContent(owner, entryId, index, 'small', () =>
                isOfClip({ userId: owner || null, entryId, index })
              )
            : null;
        if (own) {
          const asks = { full: need.full, bare: need.bare || own.bare };
          tell(index, smallCopyState(owner, entryId, index, asks, asked.knownOnly));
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
          if (each === 'waiting') asked.notes.sourceWaits = true;
        }
      }
    }
  } catch (error) {
    // Its row, its link or its hold can't be read or written: it doesn't go.
    asked.failures.push(error);
    noteFailure(error, asked.notes);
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

/** Why the identity lock stays: its hold or its own check, or what is known of its content. */
type IdentityLockAnswer = {
  verdict: LeavingVerdict;
  why?: 'held' | 'content' | 'not clearly adult';
};

/**
 * May the identity lock go, and if not, why? It is an exact copy: one linked to what it was saved
 * from goes only if its content could go by itself. Null: there is none. `knownOnly`: a check of a
 * linked one isn't started.
 */
function identityLockAnswer(
  ownerId: string | null | undefined,
  index: AdultHeldIndex,
  { knownOnly = false } = {}
): IdentityLockAnswer | null {
  const owner = scopeOf(ownerId);
  try {
    const lock = readIdentityFile({ userId: owner || null });
    if (!lock) return null;
    if (index.unreadable) return { verdict: 'adult', why: 'held' };
    const file = identityLockRef(owner);
    const sha256 = sha256Hex(lock.buffer);
    const ref = { ...identityLockAddress(owner), sha256 };
    const held = index.held(ref);
    if (held && !heldForPictureCheckOnly(index, ref)) return { verdict: 'adult', why: 'held' };
    const linked = adultFileLinkedFor(owner, file, sha256);
    const byContent = linked && !held;
    if (refusedContents().has(sha256)) return { verdict: 'adult', why: 'content' };
    if (contentNotClearlyAdult(sha256)) return { verdict: 'waiting', why: 'not clearly adult' };
    if (unsettledContents().has(sha256) || contentWaitsByAnswer(sha256) || nobodySeenIn(sha256))
      return { verdict: 'waiting', why: byContent ? 'content' : 'held' };
    const asks = linked ? contentFullCheck(sha256) : null;
    if (asks && byContent) {
      const key = adultFileKey(file)!;
      const { clean } = stillNeedOf(key, { now: sha256 });
      if ((asks.asks ? asks.passed : clean) && !staysWithOrdinary(asks.asks, [sha256], key))
        return { verdict: 'go' };
    }
    // Not asked yet, or what it was saved from waits or was never recorded: these bytes' own check.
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
      ...(asks?.full ? { needsGate: true } : {}),
      ...(asks?.asks && asks.bare ? { bare: true } : {}),
      ...(byContent && knownOnly ? { knownOnly: true } : {}),
    });
    if (state === 'withheld') return { verdict: 'adult', why: 'content' };
    if (state === 'clear') return { verdict: 'go' };
    return { verdict: 'waiting', why: byContent ? 'content' : 'held' };
  } catch (error) {
    console.error('[file-owner] the identity lock could not be checked before it left:', error);
    return { verdict: 'adult', why: 'held' };
  }
}

/** May the identity lock go? Null: there is none. */
export const identityLockLeaving = (
  owner: string | null | undefined,
  index: AdultHeldIndex
): LeavingVerdict | null => identityLockAnswer(owner, index)?.verdict ?? null;

/**
 * May a shot be made from the identity lock here, and if not, why? One that only waits by what is
 * known of its content may: the shot waits with it. Not one that isn't clearly adult.
 */
export function identityLockForShot(
  owner: string | null | undefined,
  index: AdultHeldIndex
): LeavingVerdict {
  const { verdict, why } = identityLockAnswer(owner, index, { knownOnly: true }) ?? {
    verdict: 'go' as const,
  };
  if (why === 'not clearly adult') return 'adult';
  return verdict === 'waiting' && why === 'content' ? 'go' : verdict;
}

/**
 * The addresses the identity lock was saved from: they are recorded with what is made from it.
 * Throws when its link can't be read.
 */
export function identityLockSavedFrom(ownerId: string | null | undefined): string[] {
  const owner = scopeOf(ownerId);
  const lock = readIdentityFile({ userId: owner || null });
  if (!lock) return [];
  const linked = adultFileLinkedFor(owner, identityLockRef(owner), sha256Hex(lock.buffer));
  return linked ? adultFileMadeFrom(owner, identityLockAddress(owner).url!) : [];
}

/**
 * Is the identity lock still the picture a link says it held? As stored, or turned
 * upright. Not known: yes, so it is asked about.
 */
async function identityLockIs(ownerId: string | null, contents: Contents): Promise<boolean> {
  if (contents.size === 0) return true;
  const lock = readIdentityFile({ userId: scopeOf(ownerId) || null });
  if (!lock) return false;
  if (contents.has(sha256Hex(lock.buffer))) return true;
  try {
    const { uprightStill } = await import('../media/arrival-server');
    return contents.has(sha256Hex(await uprightStill(lock.buffer)));
  } catch {
    return true;
  }
}

/** A source known by its content only: what that needs and has no pass for, its copies need. */
function contentAlone(contents: Contents): SourceAnswer {
  const open = [...contents].map(contentFullCheck).filter(need => need.asks && !need.passed);
  const bare = open.some(need => need.bare);
  return { ...said<SourceVerdict>('unknown'), full: open.length > 0, bare };
}

/** identityLockLeaving, saying apart what stays only because it couldn't be told. */
export function identityLockVerdict(
  owner: string | null | undefined,
  index: AdultHeldIndex
): LeavingVerdict | 'not checked' | null {
  const verdict = identityLockLeaving(owner, index);
  return verdict === 'adult' && onlyNotChecked(index, identityLockAddress(owner))
    ? 'not checked'
    : verdict;
}
