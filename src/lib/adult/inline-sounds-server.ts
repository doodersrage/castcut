/**
 * Server: a film's sounds as they are asked about, with the ones sent inline (a `data:` address
 * names no file). Their bytes, decoded as the encoder decodes them, get the test a picked file gets
 * (sound-source-server.ts recordingSources): one of the app's own sounds with a record is asked
 * about, and kept in the film's list, by that sound's own address; a clip the server knows, by its
 * content. What is encoded isn't changed.
 */

import { recordingSources } from '../audio/sound-source-server';
import { runAsComfyOwner } from '../comfyui/file-owner-server';
import type { AdultShotLike } from '../gallery/adult-check';
import { sha256Hex } from '../gallery/adult-seal-server';
import type { CutSoundOptions } from '../video/cut-sound';
import { filmSoundRefs, isInlineAddress, type FilmSoundRef } from './film-sounds';

/** A sound sent inline couldn't be told from the app's own: the film isn't made, and that is said. */
export class InlineSoundNotCheckedError extends Error {
  constructor(options?: ErrorOptions) {
    super('a sound in it could not be checked. Pick that sound again, or take it out.', options);
    this.name = 'InlineSoundNotCheckedError';
  }
}

type FilmWithSounds<T> = {
  shots: readonly T[];
  audioBedUrl?: string | null;
  sound?: CutSoundOptions | null;
};
/** For asking and for the kept list, never for the encode. `clips`: sha256 of each known clip. */
export type FilmAsAsked<T> = { shots: T[]; sounds: FilmSoundRef[]; clips: string[] };

/** Read as `userId`, the film's account. Throws InlineSoundNotCheckedError. */
export async function filmAsAsked<T extends AdultShotLike>(
  film: FilmWithSounds<T>,
  userId: string | null | undefined
): Promise<FilmAsAsked<T>> {
  const known = new Map<string, string[]>();
  const clips = new Set<string>();
  /** The addresses of the app's sounds these bytes are; none for any other sound. */
  const addressesOf = async (inline: string): Promise<string[]> => {
    const before = known.get(inline);
    if (before) return before;
    try {
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      const { buffer } = await fetchFilmShotBytes({ url: inline });
      if (buffer.byteLength === 0) throw new Error('no bytes');
      const found: string[] = [];
      const sources = await runAsComfyOwner(userId ?? '', () => recordingSources(buffer));
      for (const { url } of sources ?? []) {
        if (url) found.push(url);
        else clips.add(sha256Hex(buffer));
      }
      known.set(inline, found);
      return found;
    } catch (error) {
      throw new InlineSoundNotCheckedError({ cause: error });
    }
  };
  const shots: T[] = [];
  const sounds: FilmSoundRef[] = [];
  const add = (urls: readonly string[]) =>
    sounds.push(...urls.map(url => ({ url, sound: true as const })));
  for (const shot of film.shots) {
    if (!isInlineAddress(shot.narrationUrl)) {
      shots.push(shot);
      continue;
    }
    const [line, ...more] = await addressesOf(shot.narrationUrl);
    shots.push(line ? { ...shot, narrationUrl: line } : shot);
    add(more);
  }
  for (const ref of filmSoundRefs(film)) {
    if (isInlineAddress(ref.url)) add(await addressesOf(ref.url));
    else sounds.push(ref);
  }
  return { shots, sounds, clips: [...clips] };
}

/** What a film holds inside itself: the sha256 of each inline shot, overlay and logo, as sent. */
export async function inlinePictureContents(film: {
  shots: readonly AdultShotLike[];
  logo?: { url?: string | null } | null;
}): Promise<string[]> {
  const inside = [...film.shots.flatMap(shot => [shot.url, shot.pipUrl]), film.logo?.url].filter(
    isInlineAddress
  );
  if (inside.length === 0) return [];
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const found = new Set<string>();
  for (const url of inside) {
    try {
      found.add(sha256Hex((await fetchFilmShotBytes({ url })).buffer));
    } catch {
      // The encoder reads it the same way: one it can't read isn't in the film.
    }
  }
  return [...found];
}

/** Everything a film holds that was sent inside its request, for its list (AdultFilmRefs). */
export async function filmContents(
  film: Parameters<typeof inlinePictureContents>[0],
  asked: Pick<FilmAsAsked<unknown>, 'clips'>
): Promise<string[]> {
  return [...(await inlinePictureContents(film)), ...asked.clips];
}

/**
 * A finished film's Gallery copy, linked by content to what it held inside itself (no address names
 * it), so a hold on that content holds the copy, now or later. The link a kept copy has. Call
 * before the copy is written; throws AdultRegisterUnreadable.
 */
export async function linkFilmToContents(
  owners: readonly (string | null | undefined)[],
  entryId: string,
  contents: readonly string[]
): Promise<void> {
  if (contents.length === 0) return;
  const [{ recordAdultKeptCopy }, { cloudUploadCheckFile }] = await Promise.all([
    import('../sqlite/adult-held'),
    import('./cloud-upload-check-server'),
  ]);
  for (const owner of new Set(owners.map(each => each?.trim() ?? ''))) {
    for (const sha256 of contents) {
      recordAdultKeptCopy(owner, entryId, { file: cloudUploadCheckFile(sha256), sha256 });
    }
  }
}

/**
 * Of a film's lines and sounds: is a known clip among them held by its content, on this account's
 * list or another's, or is one of them content a stored check refused, or made from it?
 * Unreadable: yes.
 */
export async function soundContentHeld(
  userId: string | null | undefined,
  {
    shots,
    sounds,
    clips,
  }: {
    shots: readonly AdultShotLike[];
    sounds: readonly FilmSoundRef[];
    clips?: readonly string[];
  }
): Promise<boolean> {
  const { fromRefusedContent } = await import('./known-content-server');
  const refs = [...shots.map(shot => ({ url: shot.narrationUrl })), ...sounds];
  if (fromRefusedContent(refs, clips)) return true;
  if (!clips?.length) return false;
  const [{ adultHeldContentElsewhere }, { adultHeldIndexFor }] = await Promise.all([
    import('../sqlite/adult-held'),
    import('../gallery/adult-held-server'),
  ]);
  try {
    const index = adultHeldIndexFor(userId);
    const elsewhere = adultHeldContentElsewhere(userId);
    return (
      index.unreadable === true ||
      clips.some(sha256 => index.held({ sha256 }) || Boolean(elsewhere?.(sha256)))
    );
  } catch {
    return true;
  }
}

/**
 * May what a file made in the page carries inside itself (a `data:` address) leave the app? Judged
 * by its bytes: one with pictures gets the picture check a film's own
 * inline shot, overlay or logo gets, a sound the test a film's inline sound gets. 'unread': it
 * can't be read or asked about now. Never throws.
 */
export async function inlineMediaLeaving(
  address: string,
  userId: string | null
): Promise<'go' | 'waiting' | 'adult' | 'unread'> {
  try {
    const { fetchFilmShotBytes } = await import('../video/shot-fetch');
    const { buffer: bytes, contentType: mime } = await fetchFilmShotBytes({ url: address });
    if (!isInlineAddress(address) || bytes.byteLength === 0) return 'unread';
    const { hasPictureTrack } = await import('../audio/picture-track-server');
    if (await hasPictureTrack(bytes)) {
      const { cloudUploadBytesLeaving } = await import('./cloud-upload-check-server');
      const typed = mime && /^(?:image|video)\//i.test(mime) ? { mime } : {};
      return await cloudUploadBytesLeaving({ userId, bytes, ...typed });
    }
    const { refuseHeldFilmFor } = await import('../gallery/adult-held-server');
    const refused = await refuseHeldFilmFor(userId, { shots: [], audioBedUrl: address });
    return refused === null ? 'go' : refused.status === 409 ? 'adult' : 'unread';
  } catch (error) {
    console.error('[adult-check] media inside a file made in the page was not checked:', error);
    return 'unread';
  }
}
