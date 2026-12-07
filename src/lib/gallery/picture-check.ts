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
 * The server said the check is switched off (CASTCUT_NUDITY_CLASSIFIER=off — the e2e harness):
 * new takes are then added without the hold. Unknown until the page asks (held meanwhile).
 */
let pictureCheckOff = false;

export function setPictureCheckOff(off: boolean): void {
  pictureCheckOff = off;
}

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
 * upload, a Cast transfer): importedEntryAdultCheck's — adult words, no words, a carried mark —
 * or, when none of those holds it, the picture-check hold: its picture is read either way.
 */
export function importedEntryAdultMark(
  input: Parameters<typeof importedEntryAdultCheck>[0],
  now = Date.now()
): GalleryAdultCheck | undefined {
  return (
    importedEntryAdultCheck(input, now) ??
    (pictureCheckHoldWanted({}) ? pictureCheckHold(now) : undefined)
  );
}

/**
 * The mark a new Gallery entry is stored with (addComfyGalleryEntry): its own (a page gate's
 * pending, a fix that passed) or the strictest it inherits from what it was made from — a clip of
 * an adult still takes the still's mark and is not read — or, with neither, the picture-check
 * hold: it is read before it shows.
 */
export function newEntryAdultMark(
  input: Parameters<typeof adultCheckForNewEntry>[0] & { status?: string },
  existing: readonly AdultMarked[],
  now = Date.now()
): GalleryAdultCheck | undefined {
  return (
    adultCheckForNewEntry(input, existing, now) ??
    (pictureCheckHoldWanted(input) ? pictureCheckHold(now) : undefined)
  );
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

/** The next held take to read (landed, or failed), skipping those tried this round. */
export function nextPictureCheckEntry(
  entries: readonly ComfyGalleryEntry[],
  tried: ReadonlySet<string>
): ComfyGalleryEntry | null {
  return (
    entries.find(
      entry =>
        isGalleryEntryAwaitingPictureCheck(entry) &&
        (entry.status === 'completed' || entry.status === 'error') &&
        !tried.has(entry.id)
    ) ?? null
  );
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
  const entry = nextPictureCheckEntry(steps.entries(), tried);
  if (!entry) return { status: 'none' };
  tried.add(entry.id);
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
    return { status: 'retry', id: entry.id };
  }
  if ('retry' in answer) return { status: 'retry', id: entry.id };
  if (answer.off) setPictureCheckOff(true);
  const check = adultCheckAfterPictureRead(answer);
  if (!check) {
    steps.release(entry);
    return { status: 'clean', id: entry.id };
  }
  const { at: _at, ...mark } = check;
  steps.mark(entry, mark);
  return { status: answer.flag === 'adult' ? 'adult' : 'unknown', id: entry.id };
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
