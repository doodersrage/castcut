/**
 * The picture check in the page (nudity-classifier.ts): a take held only while its picture is
 * read (`adultCheck.classify` — every take with no other reason for the adult check is added
 * that way, adult-check.ts pictureCheckHold) is sent to /api/adult-classify once it has landed.
 * A clean read takes the hold off; a flag, or a read that couldn't run, turns it into a pending
 * `sweep` mark, and the Gallery's re-check (adult-recheck.ts) runs the full gate — a clip on its
 * highest-scoring frames. A take that failed, or has nothing to look at (sound, a mesh), is let
 * go unread.
 *
 * Pure over injected steps; GalleryAdultRecheck (the component) runs it in the page.
 */

import {
  adultCheckAfterPictureRead,
  adultCheckForNewEntry,
  adultParentLookup,
  adultSourceEntryForUrl,
  effectiveAdultCheck,
  strictestAdultCheck,
  type AdultMarked,
  importedEntryAdultCheck,
  isGalleryEntryAwaitingPictureCheck,
  pictureCheckHold,
  type GalleryAdultCheck,
} from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { resolveComfyOutputMediaKind } from '../comfyui/outputs';
import type { NudityRead } from '../adult/nudity-classifier';

/** When the picture check came in (2026-12-07): takes made before it are not read again. */
export const PICTURE_CHECK_SINCE = Date.UTC(2026, 11, 7);

/**
 * The server said the check is switched off (CASTCUT_NUDITY_CLASSIFIER=off): new takes are then
 * added without the hold, and holds added before the page knew come off (runPictureCheckOnce).
 * Unknown until the page asks (held meanwhile). A Playwright build starts off: it never mounts
 * the reader (GalleryAdultRecheck — DeferredShellClient), so a hold there would never come off;
 * its test server runs with the classifier off too (playwright.config.ts).
 */
let pictureCheckOff = process.env.NEXT_PUBLIC_PLAYWRIGHT === '1';

export function setPictureCheckOff(off: boolean): void {
  pictureCheckOff = off;
}

export function isPictureCheckOff(): boolean {
  return pictureCheckOff;
}

/**
 * A take whose file couldn't be read this many times (ComfyUI down, the route not answering) is
 * not held for another try: it goes to the adult check as an unknown read — never stuck held.
 */
export const PICTURE_CHECK_MAX_RETRIES = 6;

/** Should a take with no other mark be held for the picture check when it is added? */
export function pictureCheckHoldWanted(input: {
  status?: string;
  cutRecipe?: { shots?: readonly unknown[] } | null;
}): boolean {
  if (pictureCheckOff) return false;
  if (input.status === 'error') return false;
  // A film or master cut takes the strictest mark of its shots (adultCheckForCompilation): each
  // shot is read on its own.
  if (input.cutRecipe?.shots?.length) return false;
  return true;
}

/**
 * The mark a picture brought in from outside starts with (a ComfyUI history import or claim, an
 * upload, a Gallery import, a Cast transfer): importedEntryAdultCheck's — adult words, no words, a
 * carried mark — or, when none of those holds it, the picture-check hold. Either way it is marked
 * `imported` (shown to its owner as Checking…, its checks wait while a run renders) and its
 * picture is read: for one held for the full check anyway the read only orders the queue —
 * flagged first, then unknown, then clean, highest score first (2026-12-07, the user).
 */
export function importedEntryAdultMark(
  input: Parameters<typeof importedEntryAdultCheck>[0],
  now = Date.now()
): GalleryAdultCheck | undefined {
  const check = importedEntryAdultCheck(input, now);
  const read = pictureCheckHoldWanted({});
  if (check) {
    if (check.state !== 'pending') return check;
    return { ...check, imported: true, ...(read ? { classify: true } : {}) };
  }
  return read ? { ...pictureCheckHold(now), imported: true } : undefined;
}

/**
 * The mark a new Gallery entry is stored with (addComfyGalleryEntry): its own (a page gate's
 * pending, a fix that passed) or the strictest it inherits from what it was made from — a clip of
 * an adult still takes the still's mark and is not read — or, with neither, the picture-check
 * hold: it is read before it shows.
 */
export function newEntryAdultMark(
  input: Parameters<typeof adultCheckForNewEntry>[0] & {
    status?: string;
  } & AdultReferenceInput,
  existing: readonly AdultMarked[],
  now = Date.now()
): GalleryAdultCheck | undefined {
  // A held reference's mark first: on a tie it stays (the take follows its reference).
  return strictestAdultCheck(
    referenceAdultCheck(input, existing, now),
    adultCheckForNewEntry(input, existing, now) ??
      (pictureCheckHoldWanted(input) ? pictureCheckHold(now) : undefined)
  );
}

/** The pictures a take was made from besides its parent: a plate, a reference, an outfit or room. */
export type AdultReferenceInput = {
  sourceImageUrl?: string;
  controlImageUrls?: readonly string[];
  referenceImageUrls?: readonly string[];
};

/**
 * A picture still being checked can be used in the app straight away — as a plate, a reference,
 * an outfit or room photo, rendered from (2026-12-08, the owner) — and what is made from it waits
 * with it: pending, inherited, until the reference clears (the server links the two —
 * sqlite/adult-held.ts recordAdultHeldSources — and lifts the take's hold when the reference's
 * comes off and its own picture check has passed). A withheld reference can't be read at all.
 * Undefined when no reference is held.
 */
export function referenceAdultCheck(
  input: AdultReferenceInput,
  existing: readonly AdultMarked[],
  now = Date.now()
): GalleryAdultCheck | undefined {
  const urls = [
    input.sourceImageUrl,
    ...(input.controlImageUrls ?? []),
    ...(input.referenceImageUrls ?? []),
  ].filter((url): url is string => typeof url === 'string' && url.trim().length > 0);
  if (urls.length === 0) return undefined;
  const entries = existing as ReadonlyArray<
    AdultMarked & { images?: readonly { filename?: string; subfolder?: string; type?: string }[] }
  >;
  const parentOf = adultParentLookup(entries);
  let mark: GalleryAdultCheck | undefined;
  for (const url of urls) {
    const source = adultSourceEntryForUrl(entries, url);
    const held = source ? effectiveAdultCheck(source, parentOf) : undefined;
    if (!held || held.state === 'passed') continue;
    const inherited: GalleryAdultCheck =
      held.state === 'withheld'
        ? { state: 'withheld', reason: 'made from a withheld picture', inherited: true, at: now }
        : {
            state: 'pending',
            reason: 'made from a picture still being checked',
            inherited: true,
            at: now,
          };
    mark = strictestAdultCheck(mark, inherited);
  }
  return mark;
}

/**
 * The mark an entry is added with (addComfyGalleryEntry): a new take's (newEntryAdultMark), or —
 * `restored`, an entry that was in the Gallery before (Restore from Recently deleted, an undo) —
 * the mark it had, or the stricter one it inherits; never a fresh picture-check hold.
 */
export function addedEntryAdultMark(
  input: Parameters<typeof newEntryAdultMark>[0],
  existing: readonly AdultMarked[],
  options: { restored?: boolean } = {},
  now = Date.now()
): GalleryAdultCheck | undefined {
  return options.restored
    ? adultCheckForNewEntry(input, existing, now)
    : newEntryAdultMark(input, existing, now);
}

/** What /api/adult-classify answered. */
export type PictureCheckAnswer =
  | (Pick<NudityRead, 'flag' | 'score' | 'top' | 'why' | 'sha256'> & { off?: boolean })
  /** The file couldn't be read now (ComfyUI down): held, tried again later. */
  | { retry: true };

/** Let go without a read: it failed, or has no picture (sound, a 3D mesh, nothing at all). */
export function pictureCheckNeedsNoRead(entry: ComfyGalleryEntry): boolean {
  if (entry.status === 'error') return true;
  if (entry.status !== 'completed') return false;
  const images = entry.images ?? [];
  if (images.length === 0) return true;
  return images.every(image => {
    const kind = resolveComfyOutputMediaKind(image);
    return kind === 'audio' || kind === 'mesh';
  });
}

/**
 * The next held take to read (landed, or failed), skipping those tried this round. New takes
 * first (a page may be waiting for them); imports after them, and none while `importsPaused`
 * (a run renders).
 */
export function nextPictureCheckEntry(
  entries: readonly ComfyGalleryEntry[],
  tried: ReadonlySet<string>,
  options: { importsPaused?: boolean } = {}
): ComfyGalleryEntry | null {
  let firstImport: ComfyGalleryEntry | null = null;
  for (const entry of entries) {
    if (
      !isGalleryEntryAwaitingPictureCheck(entry) ||
      // Switched off: every hold comes off, rendering or not (nothing will read it).
      (!pictureCheckOff && entry.status !== 'completed' && entry.status !== 'error') ||
      tried.has(entry.id)
    ) {
      continue;
    }
    if (!entry.adultCheck?.imported) return entry;
    if (!options.importsPaused || pictureCheckOff) firstImport ??= entry;
  }
  return firstImport;
}

export type PictureCheckSteps = {
  entries: () => readonly ComfyGalleryEntry[];
  /** The take's files as the app names them (ComfyUI view paths, kept copies). */
  refs: (entry: ComfyGalleryEntry) => string[];
  classify: (refs: string[]) => Promise<PictureCheckAnswer>;
  /**
   * A take with no file the server can read by reference (a cloud engine's output): the page
   * fetches the picture and sends its bytes. Missing or null: 'unknown' (the gate).
   */
  classifyFetched?: (entry: ComfyGalleryEntry) => Promise<PictureCheckAnswer | null>;
  /** Take the hold off (a clean read, or nothing to read). */
  release: (entry: ComfyGalleryEntry) => void;
  /** Hold it for the full gate. */
  mark: (entry: ComfyGalleryEntry, check: Omit<GalleryAdultCheck, 'at'>) => void;
  /** A run renders now (this page's, or one the server holds a lease for): imports wait. */
  importsPaused?: () => boolean | Promise<boolean>;
  /** How many times this take's file could not be read before (PICTURE_CHECK_MAX_RETRIES). */
  retries?: (entry: ComfyGalleryEntry) => number;
};

export type PictureCheckResult =
  | { status: 'none' }
  | { status: 'clean' | 'released' | 'retry'; id: string }
  | { status: 'adult' | 'unknown'; id: string };

/** Read one held take. `tried` collects what was looked at this round. */
export async function runPictureCheckOnce(
  steps: PictureCheckSteps,
  tried: Set<string>
): Promise<PictureCheckResult> {
  const importsPaused = Boolean(await steps.importsPaused?.());
  const entry = nextPictureCheckEntry(steps.entries(), tried, { importsPaused });
  if (!entry) return { status: 'none' };
  tried.add(entry.id);
  if (pictureCheckOff) {
    // Added before the page knew the check is off (CASTCUT_NUDITY_CLASSIFIER=off): nothing will
    // read it, so the hold comes off — and only the hold (an import held for the full check
    // keeps that).
    letGoUnread(steps, entry);
    return { status: 'released', id: entry.id };
  }
  if (pictureCheckNeedsNoRead(entry)) {
    steps.release(entry);
    return { status: 'released', id: entry.id };
  }
  const refs = steps.refs(entry).filter(Boolean);
  let answer: PictureCheckAnswer;
  try {
    answer =
      refs.length > 0
        ? await steps.classify(refs)
        : ((await steps.classifyFetched?.(entry).catch(() => null)) ?? {
            flag: 'unknown',
            why: 'no file the app can read',
          });
  } catch {
    // The route didn't answer (the server restarting): another look later.
    answer = { retry: true };
  }
  if ('retry' in answer) {
    if ((steps.retries?.(entry) ?? 0) < PICTURE_CHECK_MAX_RETRIES) {
      return { status: 'retry', id: entry.id };
    }
    // Tried long enough: it goes to the adult check, never held for good.
    answer = { flag: 'unknown', why: 'its file could not be read' };
  }
  if (answer.off) {
    setPictureCheckOff(true);
    letGoUnread(steps, entry);
    return { status: 'released', id: entry.id };
  }
  const previous = entry.adultCheck;
  if (previous?.sweep) {
    // Held for the full check anyway (an import with no words, adult words, a carried mark): the
    // read never lets it go — it only says where it waits in the re-check's queue.
    const { at: _was, classify: _read, ...kept } = previous;
    steps.mark(entry, { ...kept, picture: orderingRead(answer) });
    return { status: answer.flag, id: entry.id };
  }
  const check = adultCheckAfterPictureRead(answer);
  if (!check) {
    steps.release(entry);
    return { status: 'clean', id: entry.id };
  }
  const { at: _at, ...mark } = check;
  steps.mark(entry, { ...mark, ...(previous?.imported ? { imported: true } : {}) });
  return { status: answer.flag === 'adult' ? 'adult' : 'unknown', id: entry.id };
}

/** The picture-check hold off, unread: released, or (held for the full check) just unmarked. */
function letGoUnread(steps: PictureCheckSteps, entry: ComfyGalleryEntry): void {
  const previous = entry.adultCheck;
  if (previous?.sweep) {
    const { at: _was, classify: _read, ...kept } = previous;
    steps.mark(entry, kept);
    return;
  }
  steps.release(entry);
}

/** The read kept on a held import's mark: its flag, score and (a clip) top frames. */
function orderingRead(
  answer: Pick<NudityRead, 'flag' | 'score' | 'top'>
): NonNullable<GalleryAdultCheck['picture']> {
  return {
    flag: answer.flag,
    ...(typeof answer.score === 'number' ? { score: answer.score } : {}),
    ...(answer.top?.length ? { frames: answer.top.slice(0, 4) } : {}),
  };
}

/** The take's files for /api/adult-classify: only app paths (a cloud engine's URL is not read). */
export function pictureCheckRefs(urls: readonly (string | null | undefined)[]): string[] {
  const refs: string[] = [];
  for (const raw of urls) {
    const url = raw?.trim() ?? '';
    let path = url;
    if (/^https?:\/\//i.test(url)) {
      try {
        const parsed = new URL(url);
        path = `${parsed.pathname}${parsed.search}`;
      } catch {
        continue;
      }
    }
    if (path.startsWith('/api/comfyui/view?') || /^\/api\/gallery\/media\/[^/?#]+/.test(path)) {
      if (!refs.includes(path)) refs.push(path);
    }
    if (refs.length >= 8) break;
  }
  return refs;
}
