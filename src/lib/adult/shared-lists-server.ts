import 'server-only';
import { givingWay } from '../server/give-way';

/**
 * The held list for media about to leave the app: this account's own and the shared one, with what
 * the install's other lists hold of the same files. A record that names only a file is settled by
 * that file's bytes, since ComfyUI gives a name out again.
 */

import {
  adultHeldElsewhere,
  askHeldRecordRelease,
  askUnconfirmedRelease,
  ADULT_UNCONFIRMED_RECORD,
  reportAdultRegisterUnreadable,
} from '@/lib/sqlite/adult-held';
import { comfyReaderForOwner } from '@/lib/comfyui/file-access-server';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  adultHoldAllIndex,
  adultRefKeys,
  type AdultHeldIndex,
  type AdultHeldMark,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { comfyFileContentsSeen } from '@/lib/sqlite/comfy-file-owners';
import { keptMediaOf } from './kept-media-address';
import { untracedAddressLeaving } from './untraced-egress-server';

const nameOf = (ref: AdultMediaRef) => adultRefKeys(ref).join(' ');

/** Where each file these name can be read, by its key. */
function addressBook(refs: readonly AdultMediaRef[]): Map<string, string> {
  const book = new Map<string, string>();
  for (const ref of refs) {
    // A ZIP keeps its files by ComfyUI's own path (archivePictureUrls).
    const url = ref.url?.trim().replace(/^\/view\?/, '/api/comfyui/view?');
    if (!url) continue;
    for (const key of adultRefKeys({ url })) {
      if (key.startsWith('f:') && !book.has(key)) book.set(key, url);
    }
  }
  return book;
}

/** The full check of the app's own copy of this file, where the ref names the entry it is kept for. */
async function keptCheckOf(
  userId: string | null | undefined,
  ref: AdultMediaRef,
  fileKey: string
): Promise<'go' | 'waiting' | 'adult' | null> {
  const media = keptMediaOf(ref.url ?? undefined);
  const entryId = media && !media.identity ? media.entryId : ref.entryId?.trim();
  if (!entryId) return null;
  // At run time only: it asks these lists itself.
  const { keptCopyOwnCheck } = await import('./kept-copy-server');
  return keptCopyOwnCheck(userId ?? null, entryId, fileKey);
}

const same = (a: readonly string[], b: readonly string[]) => a.some(each => b.includes(each));

/** What a record on another list says here: that it is held, never whose it is or why. */
const HELD: AdultHeldMark = { id: 'held', state: 'withheld' };

/** The same of what couldn't be told: it stays, and isn't said to be withheld. */
const NOT_CHECKED: AdultHeldMark = { id: 'not-checked', state: 'withheld' };

/**
 * What another list says of this, in an index withEveryList was asked about it for: held, or not
 * to be told. Null: nothing.
 */
export function heldElsewhere(
  index: AdultHeldIndex,
  ref: AdultMediaRef
): 'held' | 'not checked' | null {
  const ids = (index.marks?.(ref) ?? []).map(mark => mark.id);
  return ids.includes(HELD.id) ? 'held' : ids.includes(NOT_CHECKED.id) ? 'not checked' : null;
}

/** Held for nothing but that it couldn't be told. */
export const onlyNotChecked = (index: AdultHeldIndex, ref: AdultMediaRef): boolean =>
  index.heldBy(ref)?.id === NOT_CHECKED.id;

/** What leaves when it isn't the files the refs name, but the app's own copies (or their rows). */
export type KeptAsked = {
  /** The content of the app's own copy of a file, by the file's key; null: only a small copy. */
  contents: ReadonlyMap<string, () => string | null>;
  /** The refs whose file itself is sent as well. */
  sent?: readonly AdultMediaRef[];
  /**
   * The full check of the app's own copy of a file (by its key), on the copy's own bytes, started if
   * it hasn't run; null: no kept original.
   */
  check?: (fileKey: string) => 'go' | 'waiting' | 'adult' | null;
};

/**
 * `index` (this account's own) with what the other lists hold of `refs`. A list that can't be read
 * holds everything (`unreadable`); a file that can't be read just now is held (`unread`). `kept`:
 * given, what leaves is the app's own copy of these files, or was made from them: a record is
 * settled by the content the copy (or the link to a source) is known to have.
 */
export async function withEveryList(
  index: AdultHeldIndex,
  userId: string | null | undefined,
  refs: readonly AdultMediaRef[],
  kept?: KeptAsked
): Promise<AdultHeldIndex> {
  if (index.unreadable) return index;
  const held = new Map<string, AdultHeldMark>();
  let unread = false;
  let unreadFile = false;
  try {
    const elsewhere = adultHeldElsewhere(userId);
    const asked = new Set<string>();
    const reads = new Map<string, Awaited<ReturnType<typeof untracedAddressLeaving>>>();
    const contents = new Map<string, string>();
    const sent = new Set(kept?.sent?.map(nameOf));
    const reader = isAuthEnabled() ? comfyReaderForOwner(userId) : undefined;
    let everyAddress: Map<string, string> | undefined;
    const giveWay = givingWay();
    const readOnce = async (url: string) => {
      const known = reads.get(url);
      if (known) return known;
      const read = await untracedAddressLeaving(
        url,
        { userId: userId ?? null, ...(reader !== undefined ? { reader } : {}) },
        kept && (sha256 => contents.set(url, sha256))
      );
      reads.set(url, read);
      return read;
    };
    for (const ref of refs) {
      const name = nameOf(ref);
      if (!name || asked.has(name) || index.held(ref)) continue;
      asked.add(name);
      // Thousands of rows, and most need no read: the server's other requests get their turn.
      await giveWay();
      const found = elsewhere(ref);
      if (!found) continue;
      // Its own check is asked for, as for a record of this account's.
      for (const record of found.records) {
        if (record.id.startsWith(ADULT_UNCONFIRMED_RECORD)) askUnconfirmedRelease(record.id);
        else if (record.state !== 'withheld') askHeldRecordRelease(record.owner, record.id);
      }
      // A reader's own waiting picture is served to them, so a read can't settle their record.
      const readers =
        reader?.kind === 'user' && found.records.some(record => record.owner === reader.id);
      if ((!found.entry || (kept && found.byName)) && !readers) {
        const its = addressBook([ref]);
        const all = (everyAddress ??= addressBook(refs));
        const passed = addressBook(found.addresses.map(url => ({ url })));
        const own = new Set(!kept || sent.has(name) ? adultRefKeys(ref) : []);
        let stays: AdultHeldMark | null = null;
        for (const file of found.files) {
          const copy = kept?.contents.get(file);
          const made = found.madeFrom.get(file);
          // What the file held is known to have been, when what leaves isn't the file itself.
          const copied = copy?.();
          const known = copied ? [copied] : copy || own.has(file) ? [] : [...(made ?? [])];
          const hashes = found.hashes.get(file) ?? [];
          // What leaves isn't the file itself, but a copy of it or made from it.
          const byContent = Boolean(kept && (copy || !own.has(file)));
          if (byContent && hashes.every(each => each.length > 0)) {
            // What was read under the name earlier.
            if (
              same(hashes.flat(), known) ||
              (!copy && known.length === 0 && same(hashes.flat(), comfyFileContentsSeen(file)))
            ) {
              stays = HELD;
              break;
            }
            if (known.length > 0) continue;
          }
          // Their own file, and the app's copy of it is what leaves: by the copy's own full check.
          const checked =
            copied && found.ownFiles.has(file) && !same(hashes.flat(), known)
              ? kept?.check?.(file)
              : null;
          if (checked === 'go') continue;
          if (checked) {
            stays = checked === 'adult' ? HELD : NOT_CHECKED;
            if (stays === HELD) break;
            continue;
          }
          const url = its.get(file) ?? all.get(file) ?? passed.get(file);
          // Known by its key only: nothing to read, so it can't be told apart. But their own file,
          // reached from the kept copy of it, goes by the copy's own full check.
          const read = url
            ? await readOnce(url)
            : (found.ownFiles.has(file) && (await keptCheckOf(userId, ref, file))) || 'adult';
          const nameOnly = byContent && (copy || hashes.some(each => each.length === 0));
          if (read === 'go' && (!nameOnly || known.includes(contents.get(url!) ?? ''))) continue;
          if (read === 'unread' || nameOnly) {
            stays = NOT_CHECKED;
            // One known by name only may stay so.
            if (!nameOnly) unreadFile = true;
            continue;
          }
          stays = HELD;
          break;
        }
        if (!stays) continue;
        if (stays === NOT_CHECKED) unread = true;
        held.set(name, stays);
        continue;
      }
      held.set(name, HELD);
    }
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a route sending media out');
    return adultHoldAllIndex();
  }
  if (held.size === 0) return index;
  const here = (ref: AdultMediaRef) => held.get(nameOf(ref));
  return {
    ...index,
    size: index.size + held.size,
    held: ref => Boolean(here(ref)) || index.held(ref),
    heldBy: ref => index.heldBy(ref) ?? here(ref) ?? null,
    state: ref => index.state(ref) ?? here(ref)?.state ?? null,
    marks: ref => {
      const elsewhere = here(ref);
      return [...(index.marks?.(ref) ?? []), ...(elsewhere ? [elsewhere] : [])];
    },
    ...(unread ? { unread: true as const } : {}),
    ...(unreadFile ? { unreadFile: true as const } : {}),
  };
}
