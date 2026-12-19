/**
 * What the app says of media waiting for its picture check (the app couldn't tell where it came from:
 * untraced-file-check-server.ts). Words only: no server imports, no file names.
 */

import type { AdultHeldIndex, AdultMediaRef } from '../gallery/adult-check';

/** A read that couldn't run ('unknown': no model, offline) is tried again on an open after this. */
export const UNTRACED_RETRY_AFTER_MS = 10 * 60_000;

const retryMinutes = () => Math.round(UNTRACED_RETRY_AFTER_MS / 60_000);

/**
 * Why /api/adult-check/held names an address that waits for its picture check (a page building a
 * file tells these from the rest by it).
 */
export const UNTRACED_WAITING_WHY =
  'waiting for the picture check (the app couldn’t tell where it came from)';

/**
 * Why /api/adult-check/held names an address the server couldn't read just now (gone, unreachable,
 * busy): the page leaves it out — never clear, since its own fetch would skip the check.
 */
export const UNTRACED_UNREAD_WHY = 'could not be checked just now';

/** What a file built in the page says of what it left out for that reason; '' for none. */
export function unreadLeftOutMessage(count: number, noun = 'item'): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    `${count} ${one ? noun : `${noun}s`} left out — ` +
    (one
      ? "it couldn't be checked just now. Try again in a minute."
      : "they couldn't be checked just now. Try again in a minute.")
  );
}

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

/**
 * What a file built in the page says of what it left out because it has no address the server
 * could ask about (a picture made in the page, an address from outside the app); '' for none.
 */
export function unaskableLeftOutMessage(count: number, noun = 'item'): string {
  if (count <= 0) return '';
  const one = count === 1;
  return (
    `${count} ${one ? noun : `${noun}s`} left out — ` +
    (one
      ? "it was made in the page or comes from outside the app, so the picture check can't clear it."
      : "they were made in the page or come from outside the app, so the picture check can't clear them.")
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
