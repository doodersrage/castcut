import 'server-only';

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

/** What a record on another list says here: that it is held, never whose it is or why. */
const HELD: AdultHeldMark = { id: 'held', state: 'withheld' };

/**
 * `index` (this account's own) with what the other lists hold of `refs`. A list that can't be read
 * holds everything (`unreadable`); a file that can't be read just now is held (`unread`).
 */
export async function withEveryList(
  index: AdultHeldIndex,
  userId: string | null | undefined,
  refs: readonly AdultMediaRef[]
): Promise<AdultHeldIndex> {
  if (index.unreadable) return index;
  const held = new Set<string>();
  let unread = false;
  try {
    const elsewhere = adultHeldElsewhere(userId);
    const asked = new Set<string>();
    const reads = new Map<string, Awaited<ReturnType<typeof untracedAddressLeaving>>>();
    const reader = isAuthEnabled() ? comfyReaderForOwner(userId) : undefined;
    const readOnce = async (url: string) => {
      const known = reads.get(url);
      if (known) return known;
      const read = await untracedAddressLeaving(url, {
        userId: userId ?? null,
        ...(reader !== undefined ? { reader } : {}),
      });
      reads.set(url, read);
      return read;
    };
    for (const ref of refs) {
      const name = nameOf(ref);
      if (!name || asked.has(name) || index.held(ref)) continue;
      asked.add(name);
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
      if (!found.entry && !readers) {
        const book = addressBook([ref, ...refs, ...found.addresses.map(url => ({ url }))]);
        let goes = true;
        for (const file of found.files) {
          const url = book.get(file);
          // Known by its key only: nothing to read, so it can't be told apart.
          const read = url ? await readOnce(url) : 'adult';
          if (read === 'go') continue;
          if (read === 'unread') unread = true;
          goes = false;
          break;
        }
        if (goes) continue;
      }
      held.add(name);
    }
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a route sending media out');
    return adultHoldAllIndex();
  }
  if (held.size === 0) return index;
  const here = (ref: AdultMediaRef) => held.has(nameOf(ref));
  return {
    ...index,
    size: index.size + held.size,
    held: ref => here(ref) || index.held(ref),
    heldBy: ref => index.heldBy(ref) ?? (here(ref) ? { id: HELD.id, state: HELD.state } : null),
    state: ref => index.state(ref) ?? (here(ref) ? HELD.state : null),
    marks: ref => [...(index.marks?.(ref) ?? []), ...(here(ref) ? [HELD] : [])],
    ...(unread ? { unread: true as const } : {}),
  };
}
