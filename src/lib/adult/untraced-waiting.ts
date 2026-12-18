/**
 * What the app says of media waiting for its picture check (the app couldn't tell where it came from:
 * untraced-file-check-server.ts). Words only: no server imports, no file names.
 */

import type { AdultHeldIndex, AdultMediaRef } from '../gallery/adult-check';

/** A read that couldn't run ('unknown': no model, offline) is tried again on an open after this. */
export const UNTRACED_RETRY_AFTER_MS = 10 * 60_000;

const retryMinutes = () => Math.round(UNTRACED_RETRY_AFTER_MS / 60_000);

/** Said after what waits when the check can't run here yet (its model's files aren't in place). */
export const PICTURE_CHECK_NOT_READY_NOTE =
  'The picture check can’t run yet: Heal & ready shows what it needs.';

/** "3 shots are waiting for the picture check…" (the refusal's text; neutral, no file names). */
export function untracedWaitingMessage(count: number, what = 'film', noun = 'shot'): string {
  const one = count === 1;
  return (
    `This ${what} can't leave the app yet: ${count} ${one ? `${noun} is` : `${noun}s are`} ` +
    `waiting for the picture check (the app couldn’t tell where ${one ? 'it' : 'they'} came from). ` +
    `${one ? 'It can leave once it passes' : 'They can leave once they pass'}. The check runs in the background; if it couldn’t run, it is tried again when the ${noun} is used after ${retryMinutes()} minutes. Heal & ready counts what is waiting.`
  );
}

/**
 * What a ZIP (a "take") or a backup (an "item") says of what it left out for the same reason; ''
 * for none.
 */
export function untracedLeftOutMessage(count: number, noun = 'item'): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    `${count} ${one ? noun : `${noun}s`} left out — still waiting for the picture check ` +
    `(the app couldn’t tell where ${one ? 'it' : 'they'} came from). ` +
    `${one ? 'It can go once it passes' : 'They can go once they pass'}: ` +
    `try again later. If the check couldn’t run, it is tried again after ${retryMinutes()} minutes.`
  );
}

/** What a restore says of them: they can only come from the install that made the backup. */
export function untracedLeftOutThenMessage(count: number): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    `${count} ${one ? 'item was' : 'items were'} left out when this backup was made, because the ` +
    `picture check hadn’t passed ${one ? 'it' : 'them'}. To include ${one ? 'it' : 'them'}, make a ` +
    'new backup on that install.'
  );
}

/** Kept pictures no Gallery entry is left of: a backup carries them, and says so; '' for none. */
export function keptWithoutEntryMessage(count: number): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    `${count} kept ${one ? 'picture has' : 'pictures have'} no Gallery entry, so the app can’t tell ` +
    `where ${one ? 'it' : 'they'} came from. ${one ? 'It is' : 'They are'} in this backup.`
  );
}

/**
 * Is this held only because it (or what it was made from) waits for that picture check — no
 * other mark on it? The hold's id is untraced-file-check-server.ts untracedHoldId's.
 */
export function heldForPictureCheckOnly(index: AdultHeldIndex, ref: AdultMediaRef): boolean {
  if (index.unreadable) return false;
  const marks = index.marks?.(ref) ?? [];
  return (
    marks.length > 0 &&
    marks.every(mark => mark.state === 'pending' && mark.id.startsWith('untraced:'))
  );
}
