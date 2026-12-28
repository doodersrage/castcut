import 'server-only';

/**
 * Media no one could be traced to (a ComfyUI file, or another engine's output with no owner
 * record) on its way out of the app — a film or Cut render, an editor package, an editor project.
 * The 2026-12-08 rule treats it as an unknown source: held for its picture check
 * (untraced-file-check-server.ts) and only sent out once that check let it go. The read that
 * sends it out refuses it too (fetchFilmShotBytes `leaving`); this asks first, for the whole
 * list, so the refusal says how many shots wait and why instead of naming none.
 *
 * Each shot here that might be untraced is read once through the same check (which starts its
 * check if it hasn't run): nothing is sent anywhere. One of the app's own kept copies is judged as
 * a ZIP judges it (kept-copy-server.ts), whether it is named by its entry or its address.
 */

import { apiError } from '@/lib/api/response';
import {
  adultFileKey,
  adultHeldBlockedMessage,
  adultMediaKeys,
  adultRefKeys,
  adultUnreadShotMessage,
  type AdultMediaRef,
  type AdultShotLike,
} from '@/lib/gallery/adult-check';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import { comfyFileCheckCleared, comfyFileOwners } from '@/lib/sqlite/comfy-file-owners';
import {
  adultEntryLinks,
  adultFileLinkedInAny,
  adultKeptCopySources,
} from '@/lib/sqlite/adult-held';
import {
  isOwnUploadAddress,
  ownedFileNeedsPictureCheck,
  goesByItsRow,
  queuedOutputNeedsLeaveCheck,
} from './tool-output-check';
import {
  galleryEntryIsAnothers,
  readGalleryEntryById,
  readGalleryEntryForCheck,
} from '@/lib/sqlite/gallery';
import { keptGalleryFileIndexes } from '@/lib/gallery/media-store';
import {
  holdPictureCheckedEntry,
  reapplyPictureCheckIntents,
  recordPictureCheckIntent,
} from '@/lib/sqlite/picture-check-intents';
import { engineFileUntraced, isOwnedEngineId } from '@/lib/engine/engine-file-owner-server';
import { isComfyFileRefused, type ComfyReader } from '@/lib/comfyui/file-read-server';
import { SourceMayGo } from '@/lib/comfyui/source-reads-server';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { adultHeldFilmRefusal, adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import { adultFileChecksActive } from '@/lib/gallery/adult-seal-server';
import { fetchFilmShotBytes, fetchShotBytesAsStored, ShotGone } from '@/lib/video/shot-fetch';
import { keptMediaOf } from './kept-media-address';
import {
  pictureCheckNotReady,
  refreshPictureCheckReady,
  withPictureCheckState,
} from './picture-check-ready-server';
import {
  SOURCE_WAITS_NOTE,
  TAKE_WAITS_TOGETHER_NOTE,
  UNTRACED_RETRY_AFTER_MS,
  untracedWaitingMessage,
  waitsForServerCheck,
} from './untraced-waiting';
import { contentsThatStay } from './server-verdict-server';
import { ADULT_NO_MODEL_PICTURE, adultModelMissing } from './adult-check-model-server';
import {
  storedFilePassStands,
  untracedCheckKey,
  withoutQuickRetry,
} from './untraced-file-check-server';
import { isAuthEnabled } from '../auth/store';
import { keptContentStamp } from './kept-file-content-server';
import { engineFileType, engineOfViewPath } from '../engine/engine-view-type';

/**
 * Might this address name a file no one could be traced to? (An engine view with no owner
 * record; a ComfyUI view whose file has none, or only the untraced one.) Cheap: the owner tables
 * only. An address that can't be read is not a file of either kind (false). Never throws.
 */
export function mayBeUntracedAddress(
  raw: string | null | undefined,
  /** The content it has, where it was read already (queuedOutputNeedsLeaveCheck). */
  sha256?: string
): boolean {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.startsWith('data:')) return false;
  let url: URL;
  try {
    url = new URL(trimmed, 'http://castcut.local');
  } catch {
    return false;
  }
  const filename = url.searchParams.get('filename')?.trim();
  if (!filename) return false;
  const engine = engineOfViewPath(url.pathname);
  const file = {
    filename,
    subfolder: url.searchParams.get('subfolder') ?? '',
    type: engineFileType(engine, url.searchParams.get('type')?.trim() || 'output'),
  };
  try {
    if (engine) return isOwnedEngineId(engine) && engineFileUntraced(engine, file);
    if (/\/view\/?$/.test(url.pathname)) {
      const rows = comfyFileOwners(file);
      if (rows.length === 0 || rows.every(row => row.origin === 'untraced')) return true;
      // An own upload, a tool's result with no link to its source, or a Phantom shot
      // (tool-output-check.ts); an app-queued job's output, or one from saved data that no Gallery
      // row names, until its check let it go (P3).
      return (
        ownedFileNeedsPictureCheck(file, rows) || queuedOutputNeedsLeaveCheck(file, rows, sha256)
      );
    }
  } catch {
    // The owner tables can't be read: read it (below), where the check fails closed.
    return true;
  }
  return false;
}

/** Another engine's file while anything is held: only its content tells whether it is a copy. */
function isMarkableEngineAddress(raw: string): boolean {
  try {
    const url = new URL(raw, 'http://castcut.local');
    return isOwnedEngineId(engineOfViewPath(url.pathname)) && adultFileChecksActive();
  } catch {
    return false;
  }
}

/** A ComfyUI file while any picture was stopped by a stored answer: only its content tells whether it is that one. */
function mayBeRefusedContent(raw: string): boolean {
  try {
    const url = new URL(raw, 'http://castcut.local');
    if (engineOfViewPath(url.pathname) || !/\/view\/?$/.test(url.pathname)) return false;
    return Boolean(url.searchParams.get('filename')?.trim()) && contentsThatStay().size > 0;
  } catch {
    // Not known here: the read decides.
    return true;
  }
}

/** A ComfyUI file a link says was made from something: that is asked about as it is read. */
function isMadeFromSomething(raw: string): boolean {
  try {
    const url = new URL(raw, 'http://castcut.local');
    if (engineOfViewPath(url.pathname) || !/\/view\/?$/.test(url.pathname)) return false;
    const file = comfyRefFromViewUrl(raw);
    if (!file) return false;
    return adultFileLinkedInAny(
      comfyFileOwners(file).map(row => row.owner),
      file
    );
  } catch {
    // Not known here: the read decides.
    return true;
  }
}

/** Is this address read before it leaves, its name on no list saying enough? */
export function isReadBeforeLeaving(url: string): boolean {
  return (
    mayBeUntracedAddress(url) ||
    isMarkableEngineAddress(url) ||
    mayBeRefusedContent(url) ||
    isMadeFromSomething(url)
  );
}

/** A picture sent inside the request itself: a framed still, a text card, a logo. */
const isInline = (url: string) => /^data:/i.test(url);

export { isOwnUploadAddress } from './tool-output-check';
export { untracedWaitingMessage } from './untraced-waiting';

type Asker = { userId?: string | null; reader?: ComfyReader; requestOrigin?: string };

/**
 * A picture that waits as one of a take: does it wait only because another picture of that take
 * does? Told for a kept copy's own address, and for a shot whose entry lists the file at `url`.
 * For what a refusal says; never throws (can't tell: no).
 */
export async function waitsOnAnotherOfItsTake(
  { url, entryId }: { url?: string | null; entryId?: string | null },
  userId: string | null
): Promise<boolean> {
  try {
    const kept = keptMediaOf(url);
    const id = kept && !kept.identity ? kept.entryId : entryId?.trim();
    if (!id || kept?.identity || !url) return false;
    let picture: number;
    if (kept) {
      picture = Number(new URL(url, 'http://castcut.local').searchParams.get('index') ?? 0);
    } else {
      const file = comfyRefFromViewUrl(url);
      const key = file ? adultFileKey(file) : null;
      const images = readGalleryEntryById(scopeOfUser(userId), id)?.images ?? [];
      picture = key
        ? images.findIndex(
            image => adultFileKey({ ...image, type: image.type?.trim() || 'output' }) === key
          )
        : -1;
    }
    if (!Number.isInteger(picture) || picture < 0) return false;
    const { keptTakeWaitsOnAnother } = await import('./kept-copy-server');
    return await keptTakeWaitsOnAnother({
      owner: userId,
      entryId: id,
      picture,
      index: adultHeldIndexFor(userId),
      comfyUrl: getComfyUiBaseUrl(),
    });
  } catch {
    return false;
  }
}

/**
 * A picture held for the check: is another one's check waited for as well, that of something it was
 * made from? For what an answer says; never throws (can't tell: no).
 */
export function waitsWithItsSource(url: string, userId: string | null): boolean {
  try {
    const own = new Set(adultRefKeys({ url }));
    const kept = keptMediaOf(url);
    if (kept && !kept.identity) {
      const row = readGalleryEntryById(scopeOfUser(userId), kept.entryId);
      if (row?.cutRecipe?.shots?.length || adultEntryLinks(userId, kept.entryId).film) return false;
      // The files it is a copy of.
      for (const key of row ? adultMediaKeys(row) : []) own.add(key);
      for (const key of adultKeptCopySources(userId, kept.entryId)) own.add(key);
    }
    return (adultHeldIndexFor(userId).marks?.({ url }) ?? []).some(({ id, state }) => {
      const key = /^untraced:(?:[^:]+:)?(f:[0-9a-f]{16})$/.exec(id)?.[1];
      return state === 'pending' && key !== undefined && !own.has(key);
    });
  } catch {
    return false;
  }
}

/** A refusal's words, with why a picture that is ready itself waits when one does. */
export const withTakeNote = (message: string, another: boolean): string =>
  another ? `${message} ${TAKE_WAITS_TOGETHER_NOTE}` : message;

/** A kept copy's verdict: an entry's, or the identity lock's (null). None of it here: it may go. */
async function keptVerdict(
  entryId: string | null,
  userId: string | null,
  notes?: LeavingNotes
): Promise<'go' | 'waiting' | 'adult'> {
  const { identityLockLeaving, keptCopyLeaving } = await import('./kept-copy-server');
  const index = adultHeldIndexFor(userId);
  if (!entryId) return identityLockLeaving(userId, index) ?? 'go';
  return keptCopyLeaving({
    owner: userId,
    entryId,
    index,
    comfyUrl: getComfyUiBaseUrl(),
    ...(notes ? { notes } : {}),
  });
}

/**
 * Whose the kept picture at this address is: this account's (a row, or a copy), another's, or
 * no one's (a row that is only in the page yet). Null: not such an address.
 */
export function keptPictureAt(
  url: string,
  userId: string | null | undefined
): 'here' | 'another account' | 'nowhere' | null {
  const media = keptMediaOf(url);
  if (!media) return null;
  if (media.identity) return 'here';
  const { entryId } = media;
  if (readGalleryEntryForCheck(scopeOfUser(userId), entryId)) return 'here';
  const kept = keptGalleryFileIndexes({ userId, entryId });
  if (kept.originals.length + kept.thumbs.length > 0) return 'here';
  return galleryEntryIsAnothers(scopeOfUser(userId), entryId) ? 'another account' : 'nowhere';
}

/**
 * May this address leave, read as the route will read it (its entry's kept copy first)?
 */
async function leavingVerdict(
  url: string,
  entryId: string,
  who: Asker,
  /**
   * The page asks (/api/adult-check/held): the page fetches it afterwards through the view route,
   * which serves a picture still waiting for its check to its owner, so a read that fails here
   * ('unread': gone, unreachable, someone else's) or is refused is never "go".
   */
  pageAsk = false,
  notes?: LeavingNotes
): Promise<'go' | 'waiting' | 'adult' | 'unread'> {
  const kept = keptMediaOf(url);
  // Another account's: said as any other file it can't have, whoever holds it.
  if (pageAsk && keptPictureAt(url, who.userId) === 'another account') return 'unread';
  const entries = new Set<string | null>();
  if (entryId) entries.add(entryId);
  if (kept) entries.add(kept.identity ? null : kept.entryId);
  let verdict: 'go' | 'waiting' | 'adult' = 'go';
  for (const entry of entries) {
    const next = await keptVerdict(entry, who.userId ?? null, notes);
    if (next === 'adult') return 'adult';
    if (next === 'waiting') verdict = 'waiting';
  }
  if (isInline(url)) return inlineLeaving(url, who);
  if (!isReadBeforeLeaving(url)) return verdict;
  const { verdict: read, why, sourceWaits } = await readToLeave(url, who);
  if (sourceWaits && notes) notes.sourceWaits = true;
  // Read all the same, so that the file's own check starts in this try too.
  if (verdict !== 'go') return read === 'adult' ? 'adult' : verdict;
  if (why === 'source' && notes) notes.sourceUnread = true;
  if (read === 'unread' && why !== 'gone' && notes) notes.away = true;
  // Not to be had (someone else's, gone, unreachable): the route's own read answers it. Withheld
  // is said here: one told only by its content is on no list by its name.
  return read === 'unread' && !pageAsk ? 'go' : read;
}

const keepsOriginal = (entryId: string, who: Asker): boolean =>
  Boolean(entryId) &&
  keptGalleryFileIndexes({ userId: who.userId ?? null, entryId }).originals.length > 0;

/**
 * Must this file have its own check before it leaves, and can't it be read for it? (Its entry has
 * no kept original to go in its place.) `made`: the film with it is made already, so no read of the
 * route answers for a file on no record, or on another account's: both count, and alike; and one
 * that can't be read counts as checked by the server's own pass under its name
 * (storedFilePassStands). Never throws (no: the route's own read then answers it; `made`: yes).
 */
async function cannotBeChecked(
  url: string,
  entryId: string,
  who: Asker,
  made: boolean
): Promise<boolean> {
  try {
    const file = comfyRefFromViewUrl(url);
    const key = file && adultFileKey(file);
    if (!file || !key) return false;
    const userId = who.userId ?? null;
    const kept = () => keepsOriginal(entryId, who);
    const known = comfyFileOwners(file);
    const theirs = known.some(({ owner }) => !owner || owner === scopeOfUser(userId));
    // (An untraced row is no record of whose it is.)
    const another = !theirs && known.some(({ origin }) => origin !== 'untraced');
    if (made && another && isAuthEnabled()) {
      // Another account's: what was stored about it is never told.
      return !kept() && (await untracedAddressLeaving(url, who)) === 'unread';
    }
    if (kept() || (made ? storedFilePassStands(key) : comfyFileCheckCleared(key))) return false;
    // Someone else's: said as any other file they can't have.
    if (!made && !theirs) return false;
    // (With an owner row, or the untraced one: the app's own rule for what is read first.)
    if (!mayBeUntracedAddress(url)) return false;
    // (Nothing of it to compare: a row the server confirmed says enough of one that isn't sent.)
    return (await untracedAddressLeaving(url, who)) === 'unread' && !goesByItsRow(file, known);
  } catch (error) {
    console.error('[file-owner] a shot could not be asked about:', error);
    return made;
  }
}

/** An inline picture: no address names it, so its bytes are checked themselves, as an upload's are. */
async function inlineLeaving(
  url: string,
  who: Asker
): Promise<'go' | 'waiting' | 'adult' | 'unread'> {
  let read: Awaited<ReturnType<typeof fetchFilmShotBytes>>;
  try {
    read = await fetchFilmShotBytes({ url });
  } catch {
    return 'unread';
  }
  const { cloudUploadBytesLeaving } = await import('./cloud-upload-check-server');
  const mime = read.contentType;
  return cloudUploadBytesLeaving({
    userId: who.userId ?? (who.reader?.kind === 'user' ? who.reader.id : null),
    bytes: read.buffer,
    ...(mime && /^(?:image|video)\//i.test(mime) ? { mime } : {}),
  });
}

/**
 * One of those addresses read to leave, so its check starts if it hasn't run: may it go? 'unread':
 * it can't be had (gone, unreachable, someone else's).
 */
export async function untracedAddressLeaving(
  url: string,
  who: Asker,
  /** Given the content's hash, when it may go. */
  sees?: (sha256: string) => void
): Promise<'go' | 'waiting' | 'adult' | 'unread'> {
  return (await readToLeave(url, who, sees ? { sees } : {})).verdict;
}

/** What is said with a refusal, filled in while asking. */
type LeavingNotes = {
  /** One waits because what it was made from couldn't be read just now. */
  sourceUnread?: boolean;
  /** What one that waits was made from waits for its check as well. */
  sourceWaits?: boolean;
  /** It couldn't be read, and isn't known to be gone. */
  away?: boolean;
};

/** Said when a file waits because what it was made from is out of reach. */
export const SOURCE_UNREAD_NOTE =
  'What one was made from couldn’t be read just now, so it couldn’t be checked: try again when ComfyUI can be reached.';
export const withSourceNote = (
  message: string,
  unread: boolean | undefined,
  waits?: boolean
): string =>
  [message, unread ? SOURCE_UNREAD_NOTE : '', waits ? SOURCE_WAITS_NOTE : '']
    .filter(Boolean)
    .join(' ');

/**
 * untracedAddressLeaving, with why where it matters: of 'unread', 'gone' (whoever keeps it doesn't
 * have it) or 'another' (another account's); of 'waiting', 'source' (what it was made from couldn't
 * be read).
 */
export async function readToLeave(
  url: string,
  who: Asker,
  {
    sees,
    madeFrom,
  }: {
    sees?: (sha256: string) => void;
    /** What it was made from was asked about already (fetchShotBytesAsStored). */
    madeFrom?: { full: boolean; bare: boolean };
  } = {}
): Promise<{
  verdict: 'go' | 'waiting' | 'adult' | 'unread';
  why?: 'gone' | 'another' | 'source';
  /** What it was made from waits for its check too. */
  sourceWaits?: true;
}> {
  try {
    const { buffer } = await fetchShotBytesAsStored({
      url,
      ...(who.userId !== undefined ? { userId: who.userId } : {}),
      ...(who.reader !== undefined ? { reader: who.reader } : {}),
      ...(who.requestOrigin ? { requestOrigin: who.requestOrigin } : {}),
      leaving: true,
      ...(madeFrom ? { madeFrom } : {}),
    });
    sees?.(sha256Hex(buffer));
    return { verdict: 'go' };
  } catch (error) {
    if (error instanceof SourceMayGo) {
      sees?.(error.sha256);
      return { verdict: 'go' };
    }
    if (isComfyFileRefused(error)) {
      if (error.reason === 'owner') return { verdict: 'unread', why: 'another' };
      return {
        verdict: error.reason,
        ...(error.sourceUnread ? { why: 'source' } : {}),
        ...(error.sourceWaits ? { sourceWaits: true } : {}),
      };
    }
    return { verdict: 'unread', ...(error instanceof ShotGone ? { why: 'gone' } : {}) };
  }
}

/**
 * Of these shots (and extra media): how many wait for the picture check before they may leave, and
 * which kept copies may not go though the held list doesn't name them (one that can't be read, or
 * whose hold can't be written). Read as `reader` / `userId` would read them for the route (the
 * owner rule first: a shot the reader can't have is the route's own refusal, not counted here).
 */
async function judgeShots(
  refs: readonly (AdultShotLike | AdultMediaRef)[],
  who: Asker,
  /** Count the shots that can't be read for the check they need (`made`: cannotBeChecked). */
  countUnread: boolean | 'made' | 'packed' = false
): Promise<{
  waiting: number;
  uploaded: number;
  imported: number;
  server: number;
  inline: number;
  /** One of them waits only because another picture of its take does. */
  another: boolean;
  /** One waits because what it was made from couldn't be read just now. */
  sourceUnread: boolean;
  sourceWaits: boolean;
  /** Of those that wait: the list withholds them, whatever their own check says. */
  withheld: number;
  /** They need a check of their own, and their file can't be read for it. */
  unread: number;
  /** One of those is laid over a shot or the film. */
  unreadOver: boolean;
  stays: string[];
}> {
  const asked = new Map<
    string,
    { url: string; entryId: string; title: string; own?: boolean; over?: boolean }
  >();
  for (const ref of refs) {
    const shot = ref as AdultShotLike;
    const own = shot.url?.trim() ?? '';
    const entry = shot.entryId?.trim() ?? '';
    for (const [url, entryId] of [
      // Its own bytes apart from what the page says they were cut from: both are asked about.
      [own, isInline(own) ? '' : entry],
      ...(isInline(own) ? [[shot.cutFrom?.trim() ?? '', entry] as const] : []),
      [shot.pipUrl?.trim() ?? '', ''],
    ] as const) {
      if (url || entryId) {
        const key = `${entryId}\u0000${url}`;
        // Its own file, not one laid over it: a film is made without that when it is gone.
        const isOwn = url === own || asked.get(key)?.own;
        const isOver = url === shot.pipUrl?.trim() || asked.get(key)?.over;
        asked.set(key, {
          url,
          entryId,
          title: shot.title ?? '',
          ...(isOwn ? { own: true } : {}),
          ...(isOver ? { over: true } : {}),
        });
      }
    }
  }
  const found = {
    waiting: 0,
    uploaded: 0,
    imported: 0,
    server: 0,
    inline: 0,
    another: false,
    sourceUnread: false,
    sourceWaits: false,
    withheld: 0,
    unread: 0,
    unreadOver: false,
    stays: [] as string[],
  };
  const { isGalleryImportEntry } = await import('./kept-copy-server');
  for (const { url, entryId, title, own, over } of asked.values()) {
    const notes: LeavingNotes = {};
    const verdict = await leavingVerdict(url, entryId, who, false, notes);
    found.sourceUnread ||= notes.sourceUnread === true;
    found.sourceWaits ||= notes.sourceWaits === true;
    if (verdict === 'waiting') {
      found.waiting += 1;
      if (withheldByList(url, entryId, who)) found.withheld += 1;
      found.another ||= await waitsOnAnotherOfItsTake({ url, entryId }, who.userId ?? null);
      if (isInline(url)) found.inline += 1;
      else if (!entryId && isOwnUploadAddress(url)) found.uploaded += 1;
      else if (entryId && isGalleryImportEntry(who.userId ?? null, entryId)) found.imported += 1;
      else if (waitsForServerCheckNow(url, entryId, who)) found.server += 1;
    }
    if (
      countUnread &&
      own &&
      verdict === 'go' &&
      ((countUnread === 'packed' && notes.away && !keepsOriginal(entryId, who)) ||
        (await cannotBeChecked(url, entryId, who, countUnread !== true)))
    ) {
      found.unread += 1;
      found.unreadOver ||= over === true;
    }
    if (verdict !== 'adult') continue;
    const held = adultHeldIndexFor(who.userId ?? null).held({ url, entryId });
    // One the list holds is refused by the route's own ask, which names the shot and why.
    if (!held) found.stays.push(title);
  }
  return found;
}

/** Does this asker's list withhold it, not only hold it until a check? Never throws (no). */
function withheldByList(url: string, entryId: string, who: Asker): boolean {
  try {
    const ref = { ...(url ? { url } : {}), ...(entryId ? { entryId } : {}) };
    const marks = adultHeldIndexFor(who.userId ?? null).marks?.(ref) ?? [];
    return marks.some(mark => mark.state === 'withheld');
  } catch {
    return false;
  }
}

/**
 * A shot that waits as a job's output, an old page pass or a kept copy of a take — the server's own
 * picture check, said as that — not as a file the app couldn't trace. Never throws (no).
 */
function waitsForServerCheckNow(url: string, entryId: string, who: Asker): boolean {
  try {
    const index = adultHeldIndexFor(who.userId ?? null);
    const refs = [...(url ? [{ url }] : []), ...(entryId ? [{ entryId }] : [])];
    const holding = refs.filter(ref => index.held(ref));
    return holding.length > 0 && holding.every(ref => waitsForServerCheck(index, ref));
  } catch {
    return false;
  }
}

/** How many of these shots (and extra media) wait for the picture check before they may leave. */
export async function countUntracedWaiting(
  refs: readonly (AdultShotLike | AdultMediaRef)[],
  who: Asker
): Promise<number> {
  return (await judgeShots(refs, who)).waiting;
}

/**
 * What a film that is made already is asked about by: what was laid over its shots and over the
 * film is in it, so each counts as a shot does.
 */
export function filmMadeRefs(
  shots: readonly AdultShotLike[],
  logo?: string | null
): (AdultShotLike | AdultMediaRef)[] {
  const over = [...shots.map(shot => shot.pipUrl), logo].filter(Boolean);
  return [...shots, ...over.map(url => ({ url, pipUrl: url }))];
}

/**
 * A 409 when any of these shots waits for the picture check (with how many and why), or is a kept
 * copy that may not go; with `everyShot`, a 503 when a shot can't be read for the check it needs
 * (how many is said in each of them); null when none is. `what`: "film", "editor package", "editor project".
 */
export async function refuseUntracedWaitingShots(
  refs: readonly (AdultShotLike | AdultMediaRef)[],
  who: Asker,
  what = 'film',
  {
    forOwner = false,
    everyShot = false,
  }: {
    /** The one asking is `who.userId`: told when the only reason is where a shot's voice came from. */
    forOwner?: boolean;
    /**
     * Each shot counts: it can't be made with one gone (not an editor package). 'made': the film is
     * made already, with each of them in it (filmMadeRefs). 'packed': the same of an editor package,
     * and one that can't be reached counts though it passed before.
     */
    everyShot?: boolean | 'made' | 'packed';
  } = {}
): Promise<Response | null> {
  const found = await judgeShots(refs, who, everyShot);
  const { waiting, uploaded, imported, server, inline, another, sourceUnread, stays } = found;
  const { sourceWaits } = found;
  const { unread, unreadOver } = found;
  const cannot =
    unread > 0 ? adultUnreadShotMessage(what, unreadOver ? 'file' : 'shot', unread) : '';
  if (waiting > 0) {
    if (forOwner && stays.length === 0) {
      const { voiceWaitingMessage } = await import('@/lib/gallery/adult-held-server');
      const byVoice = await voiceWaitingMessage(
        who.userId,
        refs as readonly AdultShotLike[],
        waiting,
        what
      );
      if (byVoice) {
        return apiError(byVoice + (cannot && ` ${cannot}`), 409, { untracedWaiting: waiting });
      }
    }
    if (found.withheld === waiting && !cannot) {
      // None of them can go once checked: said as the list says it. (Refused either way.)
      const { refuseAdultHeldShots } = await import('@/lib/gallery/adult-held-server');
      const index = adultHeldIndexFor(who.userId ?? null);
      const shots = refs as readonly AdultShotLike[];
      const said = refuseAdultHeldShots(index, shots, what, [], undefined, who.userId, forOwner);
      if (said) return said;
    }
    await refreshPictureCheckReady();
    return apiError(
      withPictureCheckState(
        withSourceNote(
          withTakeNote(
            untracedWaitingMessage(waiting, what, 'shot', uploaded, imported, server, inline),
            another
          ),
          sourceUnread,
          sourceWaits
        )
      ) + (cannot && ` ${cannot}`),
      409,
      {
        untracedWaiting: waiting,
        ...(uploaded > 0 ? { uploadedWaiting: uploaded } : {}),
        ...(imported > 0 ? { importedWaiting: imported } : {}),
      }
    );
  }
  if (stays.length > 0) {
    return apiError(adultHeldBlockedMessage(stays, what) + (cannot && ` ${cannot}`), 409);
  }
  return cannot ? apiError(cannot, 503) : null;
}

/**
 * A kept film (a Gallery entry) about to be shared (a review link): refused while a shot in the
 * cut it keeps waits for its picture check (as adult-held-server.ts adultHeldFilmRefusal refuses a
 * held one). Null when it may go.
 */
export async function untracedFilmShareRefusal(
  userId: string | null | undefined,
  entryId: string,
  what = 'review link',
  /** Tests: the Gallery read. */
  readEntry: typeof readGalleryEntryById = readGalleryEntryById,
  forOwner = false
): Promise<Response | null> {
  let logo = '';
  let shots: readonly AdultShotLike[] = [];
  let renewed = false;
  try {
    const owner = userId?.trim() && userId !== '_global' ? userId.trim() : '';
    const film = readEntry(owner, entryId) ?? (owner ? readEntry('', entryId) : null);
    shots = film?.cutRecipe?.shots ?? [];
    logo = film?.cutRecipe?.logo?.url?.trim() ?? '';
    renewed = keptFilesStamp(owner, entryId) !== '';
  } catch (error) {
    // The film can't be read: what it holds can't be told, so it isn't shared (fail closed).
    console.error('[file-owner] a film to share could not be read:', error);
    return apiError(
      `This ${what} can't be made right now: the film could not be read. Try again later; the server log says why.`,
      503
    );
  }
  // What goes is the film's own kept copy: judged by its shots, or by itself when it has none.
  if (shots.length === 0) shots = [{ entryId }];
  // One with new content: its shots don't say what it is.
  else if (renewed) shots = [...shots, { entryId }];
  return refuseUntracedWaitingShots(filmMadeRefs(shots, logo), { userId: userId ?? null }, what, {
    forOwner,
    everyShot: 'made',
  });
}

/** keptContentStamp, under this account or no one's. */
function keptFilesStamp(owner: string, entryId: string): string {
  return [...new Set([owner, ''])].map(each => keptContentStamp(each, entryId)).join('');
}

/** How long a review link's answer is kept (its film's shots are read to give it). */
export const REVIEW_SHARE_ANSWER_MS = 60_000;
/** What an open review link says once its film, or a shot of it, is withheld. */
export const REVIEW_WITHHELD_MESSAGE = 'This film is withheld and can no longer be shared.';
const reviewAnswers = new Map<string, { at: number; refused: Response | null }>();

/**
 * untracedFilmShareRefusal for a public review link: the answer kept for a minute per film, so a
 * player's many requests (each range of the video) don't read every such shot again each time.
 * 409: a shot waits for its check. 410: one is withheld. 503: the film couldn't be read.
 */
export async function untracedReviewRefusal(
  ownerId: string | null | undefined,
  entryId: string,
  now = Date.now()
): Promise<Response | null> {
  let stamp = '';
  try {
    stamp = keptFilesStamp(scopeOfUser(ownerId), entryId);
  } catch {
    // Asked anew, which says that the film can't be read.
    stamp = `${now}`;
  }
  const key = `${ownerId ?? ''}\u0000${entryId}\u0000${stamp}`;
  const known = reviewAnswers.get(key);
  if (known && now - known.at < REVIEW_SHARE_ANSWER_MS) return known.refused?.clone() ?? null;
  let refused = await withoutQuickRetry(() => untracedFilmShareRefusal(ownerId, entryId));
  if (refused?.status === 409) {
    const said = (await refused.clone().json()) as { untracedWaiting?: number };
    if (!said.untracedWaiting) refused = apiError(REVIEW_WITHHELD_MESSAGE, 410);
  }
  // A shot of it can't be read, and one is held: said as withheld, which trying again won't change.
  if (refused?.status === 503) {
    const held = await adultHeldFilmRefusal(ownerId, entryId, 'review link');
    if (held?.status === 409) return apiError(REVIEW_WITHHELD_MESSAGE, 410);
  }
  // A film that couldn't be read is asked about again next time (not kept).
  if (refused?.status !== 503) {
    if (reviewAnswers.size > 500) reviewAnswers.clear();
    reviewAnswers.set(key, { at: now, refused: refused?.clone() ?? null });
  }
  return refused;
}

/** Tests: forget the kept review answers. */
export function resetUntracedReviewAnswersForTests(): void {
  reviewAnswers.clear();
}

/**
 * Of these addresses, the ones waiting for their picture check, and the kept copies that may not
 * go (/api/adult-check/held: a page building a file in the browser asks before it packs anything).
 */
export async function untracedWaitingAddresses(
  urls: readonly string[],
  who: { userId?: string | null },
  /** Given the addresses that wait with what they were made from. */
  withSource?: Set<string>
): Promise<Map<string, 'waiting' | 'adult' | 'unread'>> {
  const staying = new Map<string, 'waiting' | 'adult' | 'unread'>();
  for (const url of urls) {
    // Could not be read now: stays too (the page would fetch it unchecked).
    const notes: LeavingNotes = {};
    const verdict = await leavingVerdict(url, '', who, true, notes);
    if (verdict !== 'go') staying.set(url, notes.sourceUnread ? 'unread' : verdict);
    if (verdict === 'waiting' && notes.sourceWaits) withSource?.add(url);
  }
  return staying;
}

/** What is said of one picture waiting for its picture check (no file names). */
export const PICTURE_WAITING_MESSAGE =
  'This picture is waiting for the picture check. Try again in a few minutes.';

/** When to ask again while a picture waits, in seconds: longer when the check can't run yet. */
const PICTURE_WAITING_RETRY_SEC = 180;

/**
 * One kept Gallery picture about to leave on its own (an MCP client's ask): may it go?
 * - Its entry's kept copies are asked about as a ZIP asks (kept-copy-server.ts keptCopyLeaving).
 * - One with no adult check state, its own or inherited (`unmarked`: saved before the check), that
 *   may go by that, is put to its picture check as well, checked as itself, the way a ZIP checks a
 *   kept copy whose source is untraced. The first ask starts that check; it waits ('waiting') until the check lets
 *   it go, and stays ('adult') when the check withholds it or its hold can't be written.
 * The held list can't be read, or the picture can't be had: 'adult'. Never throws.
 */
export async function keptPictureLeaving(input: {
  userId: string | null;
  entryId: string;
  /** Which of its pictures (0: the first). */
  index?: number;
  unmarked: boolean;
  /** Tests: the ComfyUI address the kept copies' sources are read from. */
  comfyUrl?: string;
}): Promise<'go' | 'waiting' | 'adult'> {
  try {
    const { keptCopyLeaving, keptFileCheck, withEveryListOfKept } =
      await import('./kept-copy-server');
    // Pictures asked for before whose answer has come since (or a restart cut short): held now.
    await resumePictureCheckIntents(false);
    // Every account's list, since what it was made from can be on another's.
    const index = await withEveryListOfKept(adultHeldIndexFor(input.userId), input.userId, {
      entryIds: [input.entryId],
    });
    if (index.unreadable) return 'adult';
    const selfCheck = {
      owner: input.userId,
      entryId: input.entryId,
      index: input.index ?? 0,
      source: null,
      engineId: null,
      link: false,
    };
    // Started with the kept copy's own checks (an app-queued job's output has one too since P3),
    // so a picture waits for them together, once.
    if (input.unmarked) keptFileCheck(selfCheck);
    const verdict = await keptCopyLeaving({
      owner: input.userId,
      entryId: input.entryId,
      index,
      comfyUrl: input.comfyUrl ?? getComfyUiBaseUrl(),
    });
    if (verdict === 'adult' || !input.unmarked) return verdict;
    // Not linked to the entry (recordAdultKeptCopy): while it waits, or once it passes, an ask
    // from outside changes nothing in how a ZIP, a backup or the Gallery judge it.
    const checked = keptFileCheck(selfCheck);
    const state = checked?.state;
    if (state === 'clear' || (!checked && verdict === 'waiting')) return verdict;
    if (state === 'pending' && checked) {
      // Kept in the server's store: its answer, whenever it comes (after a restart too, asked
      // again or not), holds the entry if it is withheld. Not kept: the picture isn't sent.
      recordPictureCheckIntent({
        owner: scopeOfUser(input.userId),
        entryId: input.entryId,
        index: input.index ?? 0,
        checkKey: untracedCheckKey(adultFileKey(checked.file) ?? ''),
        sha256: checked.sha256,
        file: checked.file,
      });
      return 'waiting';
    }
    // Withheld: the entry is held as one the Gallery's check withheld — the ZIP, the backup,
    // films, review links, exports and what was made from it refuse it too. A hold that can't be
    // written throws: the picture stays refused here, and is held again on the next ask.
    if (state === 'withheld' && checked) {
      holdPictureCheckedEntry(input.userId, input.entryId, checked);
    }
    return 'adult';
  } catch (error) {
    console.error('[file-owner] a kept picture could not be checked before it left:', error);
    return 'adult';
  }
}

const scopeOfUser = (userId: string | null | undefined): string =>
  userId?.trim() && userId !== '_global' ? userId.trim() : '';

/**
 * The pictures MCP clients asked for whose check had no answer (picture-check-intents.ts): those
 * answered since are settled (withheld: their entry held), and the rest started again — at
 * start-up even if one started lately (`requeue`: a restart cut it short). Never throws.
 */
export async function resumePictureCheckIntents(requeue: boolean): Promise<void> {
  try {
    const { keptFileCheck } = await import('./kept-copy-server');
    reapplyPictureCheckIntents(
      intent =>
        keptFileCheck({
          owner: intent.owner || null,
          entryId: intent.entryId,
          index: intent.index,
          source: null,
          engineId: null,
          link: false,
          requeue,
        }) !== undefined
    );
  } catch (error) {
    console.error('[file-owner] picture check intents could not be resumed:', error);
  }
}

/**
 * What a route answers while a picture waits for its picture check: the words (with why nothing
 * is checked when the check can't run) and when to ask again. `kept`: the kept picture asked for.
 */
export async function pictureWaitingAnswer(kept?: {
  userId: string | null;
  entryId: string;
  index: number;
}): Promise<{ message: string; retryAfterSec: number }> {
  const another =
    !!kept &&
    (await waitsOnAnotherOfItsTake(
      { url: `/api/gallery/media/${encodeURIComponent(kept.entryId)}?index=${kept.index}` },
      kept.userId
    ));
  await refreshPictureCheckReady();
  return {
    message:
      !pictureCheckNotReady() && adultModelMissing()
        ? withTakeNote(ADULT_NO_MODEL_PICTURE, another)
        : withPictureCheckState(withTakeNote(PICTURE_WAITING_MESSAGE, another)),
    retryAfterSec: pictureCheckNotReady()
      ? Math.round(UNTRACED_RETRY_AFTER_MS / 1000)
      : PICTURE_WAITING_RETRY_SEC,
  };
}
