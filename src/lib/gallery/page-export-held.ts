/**
 * Files built in the page (a Gallery ZIP, a Story bundle or download, a LoRA dataset) ask the
 * server before they pack a picture or clip, as the server's own ZIP and backup do: the server's
 * held list and its picture check (/api/adult-check/held) answer for each address the page is
 * about to fetch. What it holds is left out, and the file says how many and why, in the words a
 * server ZIP uses. One that waits for its picture check is left out too: asking starts the check,
 * and it can go once it passes. An address the server couldn't know (made in the page, from
 * outside the app) can't be cleared, so it is left out as well. No answer: nothing is built (fail
 * closed). Client only: no server imports.
 */
import {
  ADULT_HELD_ASK_MAX,
  adultComputedHoldNote,
  adultHeldLeftOutMessage,
  adultRefKeys,
  adultRegisterUnreadableMessage,
} from './adult-check';
import {
  PICTURE_CHECK_NOT_READY_NOTE,
  SOURCE_WAITS_NOTE,
  TAKE_WAITS_TOGETHER_NOTE,
  NOT_CHECKED_WHY,
  UNTRACED_UNREAD_WHY,
  SERVER_CHECK_WAITING_WHY,
  UNTRACED_WAITING_WHY,
  unaskableLeftOutMessage,
  notCheckedLeftOutMessage,
  unreadLeftOutMessage,
  untracedLeftOutMessage,
} from '../adult/untraced-waiting';

/** The server's answer: each held address with its reason (none: withheld or not passed). */
export type ServerHeldAnswer = {
  held: ReadonlyMap<string, string | undefined>;
  /** One waits, and the check can't run here yet. */
  checkNotReady: boolean;
  /** One waits only because another picture of its take does. */
  takeWaits?: boolean;
  /** One waits, and what it was made from does too. */
  sourceWaits?: boolean;
};

/** Can the server tell anything about this address (an engine file or one of the app's copies)? */
export function heldAskable(url: string | null | undefined): boolean {
  const trimmed = url?.trim() ?? '';
  if (!trimmed || /^(data|blob):/i.test(trimmed)) return false;
  return adultRefKeys({ url: trimmed }).length > 0;
}

/**
 * One of the files the app ships (public/: /samples/…, /wardrobe-thumbs/…), on this page's own
 * address and outside /api/ and /_next/. Nothing anyone made: the server's held list can't name it
 * and its picture check never reads it, so every server route lets it go; the page does too.
 */
export function appShippedFile(url: string | null | undefined): boolean {
  const trimmed = url?.trim() ?? '';
  if (!trimmed || trimmed.startsWith('//')) return false;
  let path: string;
  if (trimmed.startsWith('/')) {
    path = trimmed;
  } else {
    if (typeof window === 'undefined' || !window.location?.origin) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== window.location.origin) return false;
      path = parsed.pathname;
    } catch {
      return false;
    }
  }
  const pathname = path.split(/[?#]/)[0] ?? '';
  if (/^\/(api|_next)(\/|$)/i.test(pathname) || /\.\.|%2e|\\/i.test(pathname)) return false;
  return /\.[a-z0-9]{2,5}$/i.test(pathname);
}

/**
 * Ask the server about these addresses, in batches it takes whole. Any batch it refuses or doesn't
 * answer throws, with the words the server ZIP uses when its list can't be read: nothing is built.
 */
export async function askServerHeld(
  urls: readonly string[],
  options: { fetcher?: typeof fetch; what?: string } = {}
): Promise<ServerHeldAnswer> {
  const fetcher = options.fetcher ?? fetch;
  const asked = [...new Set(urls.map(url => url.trim()).filter(heldAskable))];
  const held = new Map<string, string | undefined>();
  let checkNotReady = false;
  let takeWaits = false;
  let sourceWaits = false;
  for (let start = 0; start < asked.length; start += ADULT_HELD_ASK_MAX) {
    const batch = asked.slice(start, start + ADULT_HELD_ASK_MAX);
    let body: {
      held?: unknown;
      pictureCheckNotReady?: unknown;
      takeWaitsTogether?: unknown;
      sourceWaits?: unknown;
    };
    try {
      const response = await fetcher('/api/adult-check/held', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: batch }),
      });
      if (!response.ok) throw new Error(String(response.status));
      body = (await response.json()) as typeof body;
      if (!Array.isArray(body.held)) throw new Error('no answer');
    } catch {
      throw new Error(adultRegisterUnreadableMessage(options.what ?? 'ZIP'));
    }
    for (const item of body.held as Array<{ url?: unknown; why?: unknown }>) {
      if (typeof item?.url !== 'string') continue;
      held.set(item.url, typeof item.why === 'string' && item.why ? item.why : undefined);
    }
    if (body.pictureCheckNotReady === true) checkNotReady = true;
    if (body.takeWaitsTogether === true) takeWaits = true;
    if (body.sourceWaits === true) sourceWaits = true;
  }
  return {
    held,
    checkNotReady,
    ...(takeWaits ? { takeWaits } : {}),
    ...(sourceWaits ? { sourceWaits } : {}),
  };
}

/**
 * Why one item stays out: 'withheld', 'waiting' (a file the app couldn't trace, waiting for its
 * picture check), 'waiting-server' (a job's output or an old page pass waiting once for the
 * server's own picture check), 'unaskable', or a reason the server works out.
 */
export type HeldReason = string;

/** Either kind of waiting for a picture check (said apart, left out the same way). */
export function isWaitingReason(reason: HeldReason | null | undefined): boolean {
  return reason === 'waiting' || reason === 'waiting-server';
}

/**
 * Of the addresses one item (a take, a still, a clip) would be packed from: why it stays out, or
 * null when it may go. Any withheld one outweighs a worked-out reason, which outweighs one that
 * can't be asked about, which outweighs one only waiting for its check.
 */
export function heldReasonOf(
  answer: ServerHeldAnswer,
  urls: readonly (string | null | undefined)[],
  options: {
    /**
     * Asked about for their marks only: the picture is fetched from the app's kept copy (asked
     * too), not from here. One the server couldn't read just now doesn't hold it, as the server's
     * ZIP packs a kept copy without reading its engine file (archive-job.ts).
     */
    marksOnly?: readonly string[];
  } = {}
): HeldReason | null {
  const marksOnly = new Set((options.marksOnly ?? []).map(url => url.trim()));
  let reason: HeldReason | null = null;
  const rank = (why: HeldReason | null) =>
    why === null
      ? 0
      : why === 'waiting-server'
        ? 1
        : why === 'waiting'
          ? 1.2
          : why === 'unread'
            ? 1.5
            : why === 'not-checked'
              ? 1.7
              : why === 'unaskable'
                ? 2
                : why === 'withheld'
                  ? 4
                  : 3;
  for (const raw of urls) {
    const url = raw?.trim() ?? '';
    if (!url) continue;
    let why: HeldReason | null;
    if (!heldAskable(url)) why = appShippedFile(url) ? null : 'unaskable';
    else if (!answer.held.has(url)) why = null;
    else {
      const said = answer.held.get(url);
      // Couldn't be read just now: left out (never clear), said apart.
      why = !said
        ? 'withheld'
        : said === UNTRACED_WAITING_WHY
          ? 'waiting'
          : said === SERVER_CHECK_WAITING_WHY
            ? 'waiting-server'
            : said === NOT_CHECKED_WHY
              ? 'not-checked'
              : said === UNTRACED_UNREAD_WHY
                ? marksOnly.has(url)
                  ? null
                  : 'unread'
                : said;
    }
    if (rank(why) > rank(reason)) reason = why;
  }
  return reason;
}

/** The items a file left out, by reason, and what it says of them. */
export class LeftOutTally {
  private withheld = 0;
  private waiting = 0;
  private serverWaiting = 0;
  private unaskable = 0;
  private unread = 0;
  private notChecked = 0;
  private readonly computed = new Map<string, number>();
  private checkNotReady = false;
  private takeWaits = false;
  private sourceWaits = false;

  add(reason: HeldReason, count = 1): void {
    if (count <= 0) return;
    if (reason === 'withheld') this.withheld += count;
    else if (reason === 'waiting') this.waiting += count;
    else if (reason === 'waiting-server') this.serverWaiting += count;
    else if (reason === 'unaskable') this.unaskable += count;
    else if (reason === 'unread') this.unread += count;
    else if (reason === 'not-checked') this.notChecked += count;
    else this.computed.set(reason, (this.computed.get(reason) ?? 0) + count);
  }

  /** The server said the check can't run here yet (said after what waits). */
  noteAnswer(answer: ServerHeldAnswer): void {
    if (answer.checkNotReady) this.checkNotReady = true;
    if (answer.takeWaits) this.takeWaits = true;
    if (answer.sourceWaits) this.sourceWaits = true;
  }

  get count(): number {
    let total =
      this.withheld +
      this.waiting +
      this.serverWaiting +
      this.unaskable +
      this.unread +
      this.notChecked;
    for (const count of this.computed.values()) total += count;
    return total;
  }

  get waitingCount(): number {
    return this.waiting + this.serverWaiting;
  }

  /**
   * What the file says, as the server ZIP says it ('' for nothing left out): withheld ones (the
   * worked-out reasons among them, said apart), ones no one can clear, then ones still waiting.
   * `noun`: a withheld one ("picture"); `waitingNoun`: a waiting one ("take" in a ZIP).
   */
  message(nouns: { noun?: string; waitingNoun?: string } = {}): string {
    let computed = 0;
    for (const count of this.computed.values()) computed += count;
    const held = this.withheld + computed;
    const waiting = untracedLeftOutMessage(
      this.waiting + this.serverWaiting,
      nouns.waitingNoun ?? 'item',
      0,
      0,
      this.serverWaiting
    );
    return [
      held > 0 ? adultHeldLeftOutMessage(held, nouns.noun ?? 'picture') : '',
      adultComputedHoldNote(this.computed),
      unaskableLeftOutMessage(this.unaskable, nouns.waitingNoun ?? 'item'),
      unreadLeftOutMessage(this.unread, nouns.waitingNoun ?? 'item'),
      notCheckedLeftOutMessage(this.notChecked, nouns.waitingNoun ?? 'item'),
      waiting,
      waiting && this.takeWaits ? TAKE_WAITS_TOGETHER_NOTE : '',
      waiting && this.sourceWaits ? SOURCE_WAITS_NOTE : '',
      waiting && this.checkNotReady ? PICTURE_CHECK_NOT_READY_NOTE : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
}

/**
 * One picture, clip or film about to be saved from the page (a single download, a poster, a frame,
 * a film recorded in the page): refused, with the count and the reason, when this page's Gallery
 * holds any of `urls` (`pageHeld`) or the server does. `urls`: every address it is made from.
 * `noun`: what is said to be left out ("picture", "shot"). Fail closed: no answer refuses.
 */
export async function refuseHeldPageSave(
  urls: readonly (string | null | undefined)[],
  options: {
    fetcher?: typeof fetch;
    what?: string;
    noun?: string;
    /** This page's marks (default: the stored Gallery's held list). */
    pageHeld?: (url: string) => boolean;
  } = {}
): Promise<void> {
  const asked = urls.map(url => url?.trim() ?? '').filter(Boolean);
  if (asked.length === 0) return;
  const tally = new LeftOutTally();
  const pageHeld = options.pageHeld ?? (await pageGalleryHolds());
  if (asked.some(url => pageHeld(url))) {
    tally.add('withheld');
  } else {
    const answer = await askServerHeld(asked, {
      ...(options.fetcher ? { fetcher: options.fetcher } : {}),
      what: options.what ?? 'download',
    });
    tally.noteAnswer(answer);
    const reason = heldReasonOf(answer, asked);
    if (reason) tally.add(reason);
  }
  if (tally.count > 0) {
    const noun = options.noun ?? 'picture';
    throw new Error(tally.message({ noun, waitingNoun: noun }));
  }
}

/** This page's Gallery as the held list, by address (none to be had: holds nothing here). */
async function pageGalleryHolds(): Promise<(url: string) => boolean> {
  const [{ loadComfyGallery }, { adultHeldIndexFromEntries }] = await Promise.all([
    import('./comfyui-gallery'),
    import('./adult-check'),
  ]);
  let entries: ReturnType<typeof loadComfyGallery> = [];
  try {
    entries = loadComfyGallery();
  } catch {
    // No Gallery store here: the server's answer still decides.
  }
  const index = adultHeldIndexFromEntries(entries);
  return url => index.held({ url });
}

/**
 * What a page says while the server is asked about many pictures: an ask that reads untraced
 * ComfyUI files one by one can take seconds (about 10 s for 500 at 20 ms a read), and a page
 * that says nothing looks frozen.
 */
export function checkingPicturesLabel(count: number): string {
  return `Checking ${count} picture${count === 1 ? '' : 's'}…`;
}
