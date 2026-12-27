/**
 * What the app says of media waiting for its picture check (the app couldn't tell where it came from:
 * untraced-file-check-server.ts), and of the outputs of jobs the app queued and old page passes
 * that wait once for the server's own picture check (P3): those are said as that, never as "the
 * app couldn't tell where it came from". Words only: no server imports, no file names.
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
 * The held record's reason (`r`) on an output of a job the app queued, waiting once for the server's
 * own picture check before it first leaves (untraced-file-check-server.ts, P3 ruling 5).
 */
export const SERVER_CHECK_HOLD_WHY = 'waiting for the server’s picture check';

/** Why /api/adult-check/held names an address that waits for the server's own picture check. */
export const SERVER_CHECK_WAITING_WHY = 'waiting for the server’s picture check';

/** "2 pictures are waiting for the server's picture check" (a job's output, an old page pass). */
export function serverCheckWaitingPhrase(count: number): string {
  return `${count} ${count === 1 ? 'picture is' : 'pictures are'} waiting for the server’s picture check`;
}

/**
 * Is this held only while it waits once for the server's own picture check — an output of a job
 * the app queued, or an old page pass the server hasn't confirmed — and not as a file the app
 * couldn't trace? (heldForPictureCheckOnly holds for both.)
 */
export function waitsForServerCheck(index: AdultHeldIndex, ref: AdultMediaRef): boolean {
  if (index.unreadable) return false;
  const marks = index.marks?.(ref) ?? [];
  return (
    marks.length > 0 &&
    marks.every(
      mark =>
        mark.state === 'pending' &&
        (mark.id.startsWith('unconfirmed:') ||
          (mark.id.startsWith('untraced:') && mark.why === SERVER_CHECK_HOLD_WHY))
    )
  );
}

/**
 * Why /api/adult-check/held names an address the server couldn't read just now (gone, unreachable,
 * busy): the page leaves it out — never clear, since its own fetch would skip the check.
 */
export const UNTRACED_UNREAD_WHY = 'could not be checked just now';

/**
 * Why it names one whose picture may be held, which couldn't be told: it stays out however the page
 * would get it.
 */
export const NOT_CHECKED_WHY = 'could not be checked';

/** What a file was made without because of that, said ('' for none). */
export function notCheckedLeftOutMessage(count: number, noun = 'item'): string {
  if (count <= 0) return '';
  return `${count} ${noun}${count === 1 ? '' : 's'} left out — ${count === 1 ? 'it' : 'they'} could not be checked.`;
}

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

/** Said after what waits when a picture asked for waits only because of another of its take. */
export const TAKE_WAITS_TOGETHER_NOTE =
  'Another picture of the same take is waiting for the check: the app’s copies of a take leave together.';

/** Said after what waits when what one was made from waits for the full check itself. */
export const SOURCE_WAITS_NOTE =
  'What one was made from is waiting for the adult check: it can go once both have passed.';

/** "2 framed stills, text cards or logos are waiting…" (sent with the film's own request). */
function inlineWaitingPhrase(count: number): string {
  return count === 1
    ? '1 framed still, text card or logo is waiting for the picture check'
    : `${count} framed stills, text cards or logos are waiting for the picture check`;
}

/** "2 uploaded pictures are waiting for the picture check" (an own upload: tool-output-check.ts). */
export function uploadedWaitingPhrase(count: number): string {
  return ownWaitingPhrase(count, 'uploaded');
}

/** "2 uploaded pictures are …" / "1 imported picture is …" (a Gallery import: own-saves.ts). */
function ownWaitingPhrase(count: number, kind: 'uploaded' | 'imported'): string {
  return `${count} ${kind} ${count === 1 ? 'picture is' : 'pictures are'} waiting for the picture check`;
}

/** The account's own pictures among those waiting, each kind said apart; '' for none. */
function ownWaitingPhrases(uploaded: number, imported: number): string {
  return [
    uploaded > 0 ? ownWaitingPhrase(uploaded, 'uploaded') : '',
    imported > 0 ? ownWaitingPhrase(imported, 'imported') : '',
  ]
    .filter(Boolean)
    .join(', and ');
}

/**
 * "3 shots are waiting for the picture check…" (the refusal's text; neutral, no file names).
 * `uploaded` / `imported`: how many of them are the account's own uploads or Gallery imports,
 * each said apart with their own reason.
 */
export function untracedWaitingMessage(
  count: number,
  what = 'film',
  noun = 'shot',
  uploaded = 0,
  imported = 0,
  /** How many wait for the server's own picture check (waitsForServerCheck), said as that. */
  server = 0,
  /** How many were sent with the request itself: a framed still, a text card, a logo. */
  inline = 0
): string {
  const ups = Math.max(0, Math.min(uploaded, count));
  const imps = Math.max(0, Math.min(imported, count - ups));
  const srv = Math.max(0, Math.min(server, count - ups - imps));
  const own = Math.max(0, Math.min(inline, count - ups - imps - srv));
  if (ups + imps + srv + own > 0) {
    const rest = count - ups - imps - srv - own;
    const many = count > 1;
    const said = [
      rest > 0
        ? `${rest} ${rest === 1 ? `${noun} is` : `${noun}s are`} waiting for the picture check ` +
          `(the app couldn’t tell where ${rest === 1 ? 'it' : 'they'} came from)`
        : '',
      srv > 0 ? serverCheckWaitingPhrase(srv) : '',
      own > 0 ? inlineWaitingPhrase(own) : '',
      ownWaitingPhrases(ups, imps),
    ]
      .filter(Boolean)
      .join(', and ');
    return (
      `This ${what} can't leave the app yet: ${said}. ` +
      `${many ? 'They can leave once they pass' : 'It can leave once it passes'}. The check runs in the background${srv > 0 ? ': trying again shortly may work' : ''}; if it couldn’t run, it is tried again when the picture is used after ${retryMinutes()} minutes. Heal & ready counts what is waiting.`
    );
  }
  const one = count === 1;
  return (
    `This ${what} can't leave the app yet: ${count} ${one ? `${noun} is` : `${noun}s are`} ` +
    `waiting for the picture check (the app couldn’t tell where ${one ? 'it' : 'they'} came from). ` +
    `${one ? 'It can leave once it passes' : 'They can leave once they pass'}. The check runs in the background; if it couldn’t run, it is tried again when the ${noun} is used after ${retryMinutes()} minutes. Heal & ready counts what is waiting.`
  );
}

/**
 * What a ZIP (a "take") or a backup (an "item") says of what it left out for the same reason; ''
 * for none. `uploaded` / `imported`: the account's own uploads and Gallery imports, said apart.
 */
export function untracedLeftOutMessage(
  count: number,
  noun = 'item',
  uploaded = 0,
  imported = 0,
  /** How many wait for the server's own picture check (waitsForServerCheck), said as that. */
  server = 0
): string {
  if (count <= 0) return '';
  const srv = Math.max(0, Math.min(server, count - Math.max(0, uploaded) - Math.max(0, imported)));
  if (srv > 0) {
    const rest = untracedLeftOutMessage(count - srv, noun, uploaded, imported);
    const one = srv === 1;
    const said =
      `${serverCheckWaitingPhrase(srv)}, so ${one ? 'it was' : 'they were'} left out. ` +
      `${one ? 'It can go once it passes' : 'They can go once they pass'}: try again later.`;
    return rest ? `${rest} ${said}` : said;
  }
  const ups = Math.max(0, Math.min(uploaded, count));
  const imps = Math.max(0, Math.min(imported, count - ups));
  if (ups + imps > 0) {
    const rest = untracedLeftOutMessage(count - ups - imps, noun);
    const said = [
      [ups, 'uploaded'],
      [imps, 'imported'],
    ]
      .filter(([n]) => (n as number) > 0)
      .map(([n, kind]) => {
        const one = n === 1;
        return (
          `${n} ${kind} ${one ? 'picture' : 'pictures'} left out — waiting for the picture check. ` +
          `${one ? 'It can go once it passes' : 'They can go once they pass'}: try again later. ` +
          `If the check couldn’t run, it is tried again after ${retryMinutes()} minutes.`
        );
      })
      .join(' ');
    return rest ? `${rest} ${said}` : said;
  }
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
    marks.every(
      mark =>
        mark.state === 'pending' &&
        // An untraced file's hold, or an old page pass the server hasn't confirmed yet (P3).
        (mark.id.startsWith('untraced:') || mark.id.startsWith('unconfirmed:'))
    )
  );
}
