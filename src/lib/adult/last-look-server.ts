import 'server-only';

/**
 * The look at what is on record just before something is sent. What is in it is asked about in turn,
 * each file read, so an answer about the first can come while the last is read. No file is read here
 * and nothing waits: all of it is of one moment.
 */

import { apiError } from '@/lib/api/response';
import {
  adultFileKey,
  adultRegisterUnreadableMessage,
  type AdultHeldIndex,
  type AdultMediaRef,
} from '@/lib/gallery/adult-check';
import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import { adultHeldElsewhere, reportAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import { comfyFileCheckOpen } from '@/lib/sqlite/comfy-file-owners';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import {
  contentsThatStay,
  gateAnswersOnFile,
  refusedFile,
  waitingContents,
} from './server-verdict-server';

/**
 * What the held lists, every account's, say of these: a text to compare with a later one's. May
 * throw.
 */
export function heldOnRecord(
  owner: string | null,
  index: AdultHeldIndex
): (refs: readonly AdultMediaRef[]) => (string | null)[] {
  const elsewhere = adultHeldElsewhere(owner);
  return refs =>
    refs.flatMap(ref => [
      index.held(ref) ? index.state(ref) : '',
      ...(elsewhere(ref)?.records ?? []).map(({ owner: of, id, state }) => `${of} ${id} ${state}`),
    ]);
}

/** A file whose content isn't known: any answer under its name counts. May throw. */
export function answerUnderName(url: string): 'adult' | 'waiting' | null {
  const file = comfyRefFromViewUrl(url);
  const key = file && adultFileKey(file);
  if (!key) return null;
  if (refusedFile(key)) return 'adult';
  const waits = gateAnswersOnFile(key).some(each => each.state === 'pending');
  return waits || comfyFileCheckOpen(key) ? 'waiting' : null;
}

/** How often it is all asked about again because something came meanwhile. */
const ASKS = 3;

/**
 * `ask`, the question whether something with these in it may be sent (null: it may), put again when
 * anything about them came on record since it was put. What a shot holds isn't known here, so any new
 * refusal or wait counts, whichever picture it is about. After the last of these looks nothing waits:
 * send it at once.
 */
export async function askedToTheLast(
  owner: string | null | undefined,
  refs: readonly AdultMediaRef[],
  /** "film", "editor package", "editor project". */
  what: string,
  ask: () => Promise<Response | null>
): Promise<Response | null> {
  const userId = owner?.trim() && owner !== '_global' ? owner.trim() : null;
  const look = () => {
    const index = adultHeldIndexFor(userId);
    if (index.unreadable) return null;
    try {
      const named = refs.map(({ url }) => (url ? answerUnderName(url) : null));
      return {
        said: JSON.stringify([heldOnRecord(userId, index)(refs), named]),
        contents: [contentsThatStay(), waitingContents()] as const,
      };
    } catch (error) {
      reportAdultRegisterUnreadable(error, `the last look at a ${what}`);
      return null;
    }
  };
  for (let round = 1; round <= ASKS; round += 1) {
    const before = look();
    const refused = await ask();
    if (refused) return refused;
    const now = look();
    if (!before || !now) {
      return apiError(adultRegisterUnreadableMessage(what), 503, { adultRegisterUnreadable: true });
    }
    const isNew = now.contents.some((contents, at) => {
      const known = before.contents[at]!;
      return contents !== known && [...contents].some(sha256 => !known.has(sha256));
    });
    if (now.said === before.said && !isNew) return null;
  }
  return apiError(
    `This ${what} can't leave the app just now: new answers of the adult check came while it was asked about. Try again in a minute.`,
    503
  );
}
