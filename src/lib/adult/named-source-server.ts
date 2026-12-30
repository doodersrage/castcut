/**
 * The picture a page-made upload names as its source (a Day crop or plate, a Cast plate's copy:
 * page-made-names.ts), judged before the upload is written to ComfyUI and linked after it.
 * - withheld, or its record can't be read: the upload is refused, nothing is written;
 * - waiting for its check: uploaded and linked, so the copy waits with it;
 * - this user's file whose bytes can't be read: linked by its address, and the copy gets the full
 *   check itself;
 * - another of the app's own addresses, with no picture to be had from it: no link, and the copy
 *   gets the full check itself;
 * - not this user's, or not to be had from outside the app: no link and no word about it. The copy
 *   gets its own picture check, as every upload does (tool-output-check.ts).
 */

import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { apiError } from '@/lib/api/response';
import { isComfyFileRefused } from '@/lib/comfyui/file-read-server';
import { ownPathUrl } from '@/lib/server/own-origin';
import { fetchFilmShotBytes, isAppMediaViewAddress } from '@/lib/video/shot-fetch';
import {
  adultHeldIndexForUser,
  assertAdultRecordReadable,
  markAdultFileFullCheck,
  recordAdultHeldDerived,
} from '@/lib/sqlite/adult-held';
import { readGalleryEntryForCheck } from '@/lib/sqlite/gallery';
import { keptMediaOf } from './kept-media-address';
import type { ReadFrom } from './read-from-server';
import { hashedSource, sourceRefs, type ToolOutputSource } from './tool-output-server';

export type NamedSource =
  | { kind: 'none' }
  | { kind: 'refused'; why: 'held' | 'unchecked' }
  /** The app's own address, but no picture could be had from it. */
  | { kind: 'unknown' }
  | {
      kind: 'link';
      url: string;
      owner: string | null;
      bytes: Uint8Array | null;
      readFrom: ReadFrom | null;
    };

type UploadedFile = { filename?: string; subfolder?: string; type?: string };

export async function namedSourceOf(
  request: Request,
  sourceUrl: string | undefined
): Promise<NamedSource> {
  const url = sourceUrl?.trim();
  if (!url || /^(?:blob|data):/i.test(url)) return { kind: 'none' };
  const owner = isAuthEnabled() ? (resolveRequestUser(request)?.id ?? null) : null;
  const requestOrigin = new URL(request.url).origin;
  const kept = keptMediaOf(url);
  const appMedia = kept !== null || isAppMediaViewAddress(url, requestOrigin);
  if (appMedia) {
    // Asked before anything is read, whoever's file it is: the answer says nothing about it.
    try {
      assertAdultRecordReadable(owner);
    } catch {
      return { kind: 'refused', why: 'unchecked' };
    }
  }
  try {
    const read = await fetchFilmShotBytes({ url, userId: owner, requestOrigin });
    const { buffer, readFrom } = read;
    return { kind: 'link', url, owner, bytes: new Uint8Array(buffer), readFrom };
  } catch (error) {
    if (isComfyFileRefused(error)) {
      return error.reason === 'owner' ? { kind: 'none' } : { kind: 'refused', why: 'held' };
    }
    if (!appMedia) return { kind: ownPathUrl(url, requestOrigin) ? 'unknown' : 'none' };
  }
  try {
    const hold = adultHeldIndexForUser(owner).heldBy({ url });
    if (hold && hold.state !== 'pending') return { kind: 'refused', why: 'held' };
    // A view address is read only after the owner rule let it through. A kept picture's isn't: it
    // is this user's when a hold or a Gallery entry of theirs names it.
    const mine =
      hold !== null ||
      kept === null ||
      kept.identity ||
      readGalleryEntryForCheck(owner ?? '', kept.entryId) !== null;
    return mine ? { kind: 'link', url, owner, bytes: null, readFrom: null } : { kind: 'none' };
  } catch {
    return { kind: 'refused', why: 'unchecked' };
  }
}

/**
 * Tie the file about to be uploaded to its sources (one, or each picture it was drawn from: held
 * while any one is). False: that could not be written, and the caller doesn't send it (a file that
 * has the name already then gets the full check).
 */
export function linkNamedSources(
  sources: readonly Exclude<NamedSource, { kind: 'refused' }>[],
  uploaded: UploadedFile
): boolean {
  const links = sources.filter(source => source.kind === 'link');
  const unread =
    sources.some(source => source.kind === 'unknown') || links.some(link => !link.bytes);
  try {
    if (unread) markAdultFileFullCheck(uploaded);
    if (links.length > 0) {
      const from = links.flatMap(({ url, bytes, readFrom }) =>
        bytes ? sourceRefs([hashedSource({ url, bytes, readFrom })]) : [{ url }]
      );
      recordAdultHeldDerived(
        links[0]!.owner,
        from,
        [uploaded],
        from.flatMap(each => (each.url ? [each.url] : []))
      );
    }
    return true;
  } catch (error) {
    console.error('[upload] a copy could not be tied to its source:', error);
    try {
      markAdultFileFullCheck(uploaded);
    } catch {
      // Nothing can be written now: an upload still gets its own picture check before it leaves.
    }
    return false;
  }
}

/**
 * What a picture the page sends for a look at it (cut out, its face found) is made from: its own
 * content, and the pictures it names as an upload does (`sourceUrl` fields). Those can only add a
 * wait to its copy in ComfyUI: a withheld one doesn't refuse the look, it holds the copy. Another
 * site's address is not asked for anything: its picture is the one that was sent.
 */
export async function postedPictureFrom(
  request: Request,
  form: FormData,
  bytes: Uint8Array
): Promise<{ sources: ToolOutputSource; link: (file: UploadedFile) => void }> {
  const origin = new URL(request.url).origin;
  const named: Exclude<NamedSource, { kind: 'refused' }>[] = [];
  for (const url of new Set(form.getAll('sourceUrl').map(each => String(each).trim()))) {
    if (!isAppMediaViewAddress(url, origin) && !ownPathUrl(url, origin)) continue;
    const source = await namedSourceOf(request, url);
    if (source.kind !== 'refused') named.push(source);
    else {
      const owner = isAuthEnabled() ? (resolveRequestUser(request)?.id ?? null) : null;
      named.push({ kind: 'link', url, owner, bytes: null, readFrom: null });
    }
  }
  return {
    sources: { bytes, readFrom: null },
    link: file => {
      if (!linkNamedSources(named, file)) {
        throw new Error('What the picture was made from could not be recorded.');
      }
    },
  };
}

/** The page's answer; `sourceRefused` tells it from an ordinary failure (ComfyUI is off). */
export function namedSourceRefusal(why: 'held' | 'unchecked'): Response {
  return why === 'held'
    ? apiError(
        "This picture can't be used: the adult check hasn't passed the picture it is made from.",
        409,
        { sourceRefused: 'held' }
      )
    : apiError("Couldn't check the picture this is made from. Try again.", 503, {
        sourceRefused: 'unchecked',
      });
}
