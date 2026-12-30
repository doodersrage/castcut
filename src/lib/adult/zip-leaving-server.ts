import 'server-only';

/**
 * A take in a Gallery ZIP, asked about in full as the ZIP is made and each time it is downloaded:
 * its entry, and each picture packed, as each would be asked about if it left now. A ZIP is made
 * already, so a picture that is gone since goes by the answers on record about it (as in a finished
 * film), and what was packed is known by its content where the ZIP's job says so.
 */

import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { comfySilent } from '@/lib/comfyui/source-reads-server';
import { engineOfViewPath } from '@/lib/engine/engine-view-type';
import { isOwnedEngineId } from '@/lib/engine/engine-file-owner-server';
import { adultFileKey, type AdultHeldIndex, type AdultMediaRef } from '@/lib/gallery/adult-check';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { keptGalleryFileIndexes, readGalleryOriginalFile } from '@/lib/gallery/media-store';
import { readGalleryEntryForCheck } from '@/lib/sqlite/gallery';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import {
  entrySourcesLeaving,
  keptContentLeaving,
  keptCopyLeaving,
  madeFromLeaving,
  packedContentLeaving,
} from './kept-copy-server';
import { answerUnderName, heldOnRecord } from './last-look-server';
import { refusedContents } from './server-verdict-server';
import { isReadBeforeLeaving, readToLeave } from './untraced-egress-server';
import { contentFullCheck, storedFilePassStands } from './untraced-file-check-server';

/** A picture in a ZIP, as the server packed it. */
export type PackedPicture = {
  /** Where it is read from, by the app's own address. */
  url: string;
  /** Its content. */
  sha256: string;
  /** Packed from the app's own copy: which of its entry's. */
  kept?: number;
};
export type ZipTake = {
  entryId: string;
  promptId?: string;
  /** Every picture it listed when the ZIP was started. */
  urls: string[];
  /** Those in the ZIP. Missing: made by an earlier version. */
  packed?: PackedPicture[];
  /** What the Gallery called it then, for a message once its row is gone. */
  title?: string;
};
/**
 * 'gone': whoever keeps it doesn't have it, and no pass is on record. 'away': can't be reached now.
 * 'unread': the app's own copy, or what is on record about it, can't be read now.
 */
export type ZipTakeAnswer = 'go' | 'waiting' | 'adult' | 'gone' | 'away' | 'unread';

const ORDER: ZipTakeAnswer[] = ['go', 'away', 'unread', 'gone', 'waiting', 'adult'];
const stricter = (a: ZipTakeAnswer, b: ZipTakeAnswer) =>
  ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a;

const scopeOf = (owner: string | null | undefined): string =>
  owner?.trim() && owner !== '_global' ? owner.trim() : '';

/** Has the server a row of this take? Not known: no. */
export function zipTakeIsThere(owner: string | null | undefined, entryId: string): boolean {
  const row = readGalleryEntryForCheck(scopeOf(owner), entryId);
  return row !== null && row !== 'unreadable';
}

/** Did the server's own check pass this picture, under its name or another with that content? */
function passedOnRecord(url: string, entryId: string, sha256?: string): boolean {
  const file = comfyRefFromViewUrl(url);
  const own = file && adultFileKey(file);
  const at = { of: entryId, ...(file ? { name: file.filename } : {}) };
  if (own && storedFilePassStands(own, undefined, sha256, at)) return true;
  if (!sha256) return false;
  const { files } = contentFullCheck(sha256);
  return files.some(key => storedFilePassStands(key, undefined, sha256, { of: entryId }));
}

/**
 * May this take, in a ZIP, leave now? With no Gallery row (it was removed since), a kept copy would
 * wait only for want of one: it goes by the answers on record too. Never throws: what can't be read
 * is 'unread', which stays too.
 */
export async function zipTakeLeaving(
  owner: string | null | undefined,
  take: ZipTake,
  index: AdultHeldIndex
): Promise<ZipTakeAnswer> {
  try {
    const userId = scopeOf(owner) || null;
    const { entryId } = take;
    const comfyUrl = getComfyUiBaseUrl();
    const row = readGalleryEntryForCheck(scopeOf(owner), entryId);
    const engine = row && row !== 'unreadable' ? (row.engineId?.trim() ?? '') : '';
    const pictures: Picture[] =
      take.packed ??
      // By every address it listed; which engine's, by its row.
      take.urls.map(url => ({
        url: url.replace(/^\/view\?/, `/api/${isOwnedEngineId(engine) ? engine : 'comfyui'}/view?`),
      }));
    const asked = { userId, entryId, comfyUrl };

    // (Its answers are read first: asked without a row, a kept copy's check starts over.)
    const told = row === null && (await allByRecord(pictures, asked));
    const notes: { failed?: boolean } = {};
    let answer: ZipTakeAnswer = told
      ? keptContentLeaving(scopeOf(owner), entryId, index, undefined, notes)
      : await keptCopyLeaving({ owner: userId, entryId, index, comfyUrl, notes });
    if (answer === 'adult' && notes.failed) answer = 'unread';
    if (row === null)
      answer = stricter(answer, await entrySourcesLeaving(userId, entryId, index, comfyUrl));
    const at = { userId, entryId };
    const hasCopies = keptGalleryFileIndexes(at).originals.length > 0;
    for (const picture of pictures) {
      const { url, sha256, kept } = picture;
      if (sha256) answer = stricter(answer, packedContentLeaving(scopeOf(owner), sha256, index));
      if (answer === 'adult') return answer;
      if (kept !== undefined) {
        // Still the app's own copy: asked about with its entry, above.
        const copy = readGalleryOriginalFile({ ...at, index: kept });
        if (copy && sha256Hex(copy.buffer) === sha256) continue;
      }
      if (!isReadBeforeLeaving(url)) continue;
      answer = stricter(answer, await pictureLeaving(picture, asked, !sha256 && hasCopies));
    }
    return answer;
  } catch (error) {
    console.error('[file-owner] a take in a ZIP could not be asked about:', error);
    return 'unread';
  }
}

/**
 * What is on record about each of these takes, by the held lists (`refs`, on every account's) and the
 * stored answers: a text to compare with a later one's. No file is read and nothing waits, so all of
 * it is of one moment. May throw.
 */
export function zipTakesOnRecord(
  owner: string | null | undefined,
  takes: readonly { take: ZipTake; refs: readonly AdultMediaRef[] }[],
  index: AdultHeldIndex
): string[] {
  const scope = scopeOf(owner);
  const heldOf = heldOnRecord(scope || null, index);
  return takes.map(({ take, refs }) => {
    const answers = take.packed
      ? take.packed.map(({ sha256 }) => packedContentLeaving(scope, sha256, index))
      : take.urls.map(answerUnderName);
    return JSON.stringify([heldOf(refs), answers]);
  });
}

/**
 * Is one of this take's pictures refused, and another one not? Then the take stays because its
 * pictures leave together. By the stored answers, on what was packed; else on the app's copies, or
 * under the names of its files. Can't be told: no.
 */
export function staysWithAnother(owner: string | null | undefined, take: ZipTake): boolean {
  try {
    const refused = refusedContents();
    const at = { userId: scopeOf(owner) || null, entryId: take.entryId };
    const kept = () =>
      keptGalleryFileIndexes(at).originals.map(index => {
        const copy = readGalleryOriginalFile({ ...at, index });
        return copy !== null && refused.has(sha256Hex(copy.buffer));
      });
    if (take.packed) {
      const packed = take.packed.map(({ sha256 }) => refused.has(sha256));
      return packed.includes(false) && (packed.includes(true) || kept().includes(true));
    }
    const copies = kept();
    const pictures =
      copies.length > 0 && copies.length >= take.urls.length
        ? copies
        : take.urls.map(url => answerUnderName(url) === 'adult');
    return pictures.includes(true) && pictures.includes(false);
  } catch {
    return false;
  }
}

type Picture = Pick<PackedPicture, 'url'> & Partial<PackedPicture>;
type Asked = { userId: string | null; entryId: string; comfyUrl: string };

/** Do the answers on record let every one of these go? */
async function allByRecord(pictures: readonly Picture[], asked: Asked): Promise<boolean> {
  for (const picture of pictures) if ((await byRecord(picture, asked)) !== 'go') return false;
  return pictures.length > 0;
}

async function pictureLeaving(
  picture: Picture,
  asked: Asked,
  /** The app has copies of its entry's pictures, which were asked about. */
  hasCopies: boolean
): Promise<ZipTakeAnswer> {
  const { url, sha256 } = picture;
  const { pathname, searchParams } = new URL(url, 'http://castcut.local');
  // It didn't answer for others: not waited for again.
  if (!engineOfViewPath(pathname) && comfySilent(searchParams.get('comfyUrl') ?? asked.comfyUrl))
    return hasCopies ? 'go' : 'away';
  let seen = '';
  const sees = (content: string) => {
    seen = content;
  };
  const { verdict, why } = await readToLeave(url, { userId: asked.userId }, { sees });
  if (verdict === 'waiting' || verdict === 'adult') return verdict;
  // Another picture has its name now: what was packed is gone.
  const replaced = verdict === 'go' && sha256 !== undefined && seen !== sha256;
  if ((verdict === 'go' && !replaced) || hasCopies) return 'go';
  return replaced || why === 'gone' ? byRecord(picture, asked) : 'away';
}

/**
 * A picture packed before, by the answers on record alone: its own, and about what it was made from.
 * 'gone': no pass that is strong enough is there.
 */
async function byRecord({ url, sha256 }: Picture, asked: Asked): Promise<ZipTakeAnswer> {
  const file = comfyRefFromViewUrl(url);
  if (file && !engineOfViewPath(new URL(url, 'http://castcut.local').pathname)) {
    const made = await madeFromLeaving(asked.userId, file, asked.comfyUrl);
    if (made.verdict !== 'go') return made.verdict;
  }
  if (passedOnRecord(url, asked.entryId, sha256)) return 'go';
  return (sha256 ? null : answerUnderName(url)) ?? 'gone';
}
