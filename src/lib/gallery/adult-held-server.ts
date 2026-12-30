/**
 * The server's side of "a withheld take can't leave the app" (adult-check.ts): every route that
 * sends media out — a film or Cut render, an editor package, a review link, a ZIP, a backup, a
 * cloud engine upload — asks here first, against the list the gallery pushes keep
 * (sqlite/adult-held.ts). A film or package with such a shot is refused, naming the shots; a ZIP
 * or a backup leaves the take out and says how many.
 */

import { apiError } from '@/lib/api/response';
import {
  ADULT_UNCONFIRMED_RECORD,
  adultHeldIndexForUser,
  askHeldRecordRelease,
  askUnconfirmedRelease,
  reportAdultRegisterUnreadable,
} from '@/lib/sqlite/adult-held';
import { readGalleryEntryById } from '@/lib/sqlite/gallery';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { askFilmOwnCheck, filmMayBeChecked } from '@/lib/adult/film-own-check-server';
import { bareSkinNote, clothedSceneShowsBareSkin } from '@/lib/adult/bare-reason-server';
import { keptMediaOf } from '@/lib/adult/kept-media-address';
import type { PackedPicture, ZipTake, ZipTakeAnswer } from '@/lib/adult/zip-leaving-server';
import { galleryCardCaption } from './card-caption';
import { givingWay } from '@/lib/server/give-way';
import {
  heldForPictureCheckOnly,
  untracedWaitingMessage,
  waitsForServerCheck,
} from '@/lib/adult/untraced-waiting';
import { filmPartsOf, type FilmSoundRef } from '@/lib/adult/film-sounds';
import {
  filmAsAsked,
  InlineSoundNotCheckedError,
  soundContentHeld,
} from '@/lib/adult/inline-sounds-server';
import { voiceHeldShotsMessage, voiceHeldTakesMessage } from '@/lib/adult/voice-hold-reason';
import { voiceHoldReader } from '@/lib/adult/voice-hold-reason-server';
import { isOwnUploadAddress } from '@/lib/adult/tool-output-check';
import {
  refreshPictureCheckReady,
  withPictureCheckState,
} from '@/lib/adult/picture-check-ready-server';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultEntryMayLeave,
  adultHeldBlockedMessage,
  adultLegacyFilmCount,
  adultLegacyFilmNote,
  adultHeldShotTitles,
  adultHeldShots,
  adultShotRefs,
  type AdultShotLike,
  adultHeldUploadMessage,
  adultHoldAllIndex,
  adultParentLookup,
  adultRegisterUnreadableMessage,
  adultUnreadShotMessage,
  adultCutShortFilmMessage,
  adultSentItemUncheckedMessage,
  adultRefsCutShort,
  isAdultRefCutShort,
  type AdultFilmRefs,
  type AdultHeldIndex,
  type AdultMediaRef,
} from './adult-check';

export { adultHeldShots, adultShotHeld, type AdultShotLike } from './adult-check';

/**
 * The index for a request's user; never throws. Row missing = nothing held. A register that can't
 * be read (the query failed, the row won't decode) holds everything ('pending', `unreadable`):
 * nothing leaves, and the refusal says why; the failure is logged and noticed.
 */
export function adultHeldIndexFor(userId: string | null | undefined): AdultHeldIndex {
  try {
    return askingIndex(adultHeldIndexForUser(userId), userId);
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a route sending media out');
    return adultHoldAllIndex();
  }
}

/**
 * The index a route sending media out asks: an old page pass the server hasn't confirmed yet
 * (adult-held.ts adultUnconfirmedPassRegisterFor) is put to the server's own check the first time
 * a way out names it (P3: convert on use, adult-release-server.ts); it waits meanwhile.
 */
function askingIndex(index: AdultHeldIndex, userId?: string | null): AdultHeldIndex {
  const marks = index.marks;
  if (!marks || index.unreadable || index.size === 0) return index;
  const noted = (ref: AdultMediaRef) => {
    const found = marks(ref);
    for (const mark of found) {
      if (filmMayBeChecked(mark.why)) askFilmOwnCheck(userId, mark.id);
      else if (mark.id.startsWith(ADULT_UNCONFIRMED_RECORD)) askUnconfirmedRelease(mark.id);
      else if (mark.state !== 'withheld') askHeldRecordRelease(userId, mark.id);
    }
    return found;
  };
  return {
    ...index,
    held: ref => (noted(ref), index.held(ref)),
    heldBy: ref => (noted(ref), index.heldBy(ref)),
    state: ref => (noted(ref), index.state(ref)),
    marks: noted,
  };
}

/** The refusal while the register can't be read (503: try again; nothing was let out). */
function unreadableRefusal(what: string): Response {
  return apiError(adultRegisterUnreadableMessage(what), 503, { adultRegisterUnreadable: true });
}

/**
 * A 409 naming the shots when a film, cut, package or share holds one that may not leave; null
 * when it may go. `extra` media (a music bed, a logo) are checked too.
 */
export function refuseAdultHeldShots(
  index: AdultHeldIndex,
  shots: readonly AdultShotLike[],
  what = 'film',
  extra: readonly (AdultMediaRef | FilmSoundRef)[] = [],
  ending?: string,
  /** Whose shots they are: a shot named by its take only is found by it. */
  userId?: string | null,
  /** The one asking is that account: told when the only reason is where a shot's voice came from. */
  forOwner = false
): Response | null {
  if (index.unreadable) return unreadableRefusal(what);
  if (index.unread) return apiError(adultUnreadShotMessage(what), 503);
  const held = adultHeldShots(shots, index);
  const extraHeld = extra.filter(ref => index.size > 0 && index.held(ref)).length;
  if (held.length === 0 && extraHeld === 0) return null;
  // A clothed scene whose picture shows bare skin: said by shot, and not as one that only waits.
  const bareShots = held.filter(({ shot }) =>
    adultShotRefs(shot).some(
      ref =>
        index.held(ref) &&
        clothedSceneShowsBareSkin(ref, [userId && userId !== '_global' ? userId : '', ''])
    )
  );
  // Every one of them only waits for its picture check: said as that, not as withheld.
  const waits = (ref: AdultMediaRef) => !index.held(ref) || heldForPictureCheckOnly(index, ref);
  // A line or the film's own sound is no shot that waits: named below, not counted here.
  const bySound =
    held.some(({ shot }) => onlyLineHeld(index, shot)) ||
    extra.some(ref => 'sound' in ref && index.size > 0 && index.held(ref));
  if (
    bareShots.length === 0 &&
    !bySound &&
    extra.every(waits) &&
    held.every(({ shot }) => adultShotRefs(shot).every(waits))
  ) {
    const count = held.length + extraHeld;
    // The account's own uploads among them are said apart (tool-output-check.ts).
    const uploaded =
      held.filter(({ shot }) => adultShotRefs(shot).some(ref => isOwnUploadAddress(ref.url)))
        .length +
      extra.filter(ref => index.size > 0 && index.held(ref) && isOwnUploadAddress(ref.url)).length;
    // Job outputs and old page passes waiting once for the server's own check: said as that.
    const serverOnly = (refs: readonly AdultMediaRef[]) => {
      const holding = refs.filter(ref => index.held(ref));
      return (
        holding.length > 0 &&
        !refs.some(ref => isOwnUploadAddress(ref.url)) &&
        holding.every(ref => waitsForServerCheck(index, ref))
      );
    };
    const server =
      held.filter(({ shot }) => serverOnly(adultShotRefs(shot))).length +
      extra.filter(ref => index.size > 0 && serverOnly([ref])).length;
    return apiError(
      withPictureCheckState(untracedWaitingMessage(count, what, 'shot', uploaded, 0, server)),
      409,
      {
        untracedWaiting: count,
        adultHeld: held.map(({ position }) => position),
      }
    );
  }
  if (forOwner && extraHeld === 0 && bareShots.length === 0) {
    const byVoice = voiceHeldMessageOf(index, held, what, userId);
    if (byVoice) return apiError(byVoice, 409, { adultHeld: held.map(each => each.position) });
  }
  const titles = [
    ...adultHeldShotTitles(held).map((title, at) =>
      onlyLineHeld(index, held[at]!.shot) ? `the line of ${title}` : title
    ),
    ...Array.from({ length: extraHeld }, () => 'its sound or overlay'),
  ];
  // A shot that is a film the server can't check from its clips: why, with how many.
  const heldRefs = held.map(({ shot }) => ({ url: shot.url, entryId: shot.entryId }));
  const legacy = adultLegacyFilmCount(index, heldRefs);
  const note = [adultLegacyFilmNote(index, heldRefs), bareSkinNote(adultHeldShotTitles(bareShots))]
    .filter(Boolean)
    .join(' ');
  return apiError(
    `${adultHeldBlockedMessage(titles, what, ending)}${note ? ` ${note}` : ''}`,
    409,
    {
      adultHeld: held.map(({ position }) => position),
      ...(legacy ? { adultLegacyFilms: legacy } : {}),
    }
  );
}

/** adultHeldIndexFor with every other list's word on these shots (adult/shared-lists-server.ts). */
export async function adultHeldIndexForShots(
  userId: string | null | undefined,
  shots: readonly AdultShotLike[],
  extra: readonly AdultMediaRef[] = []
): Promise<AdultHeldIndex> {
  const { withEveryList } = await import('@/lib/adult/shared-lists-server');
  return withEveryList(adultHeldIndexFor(userId), userId, [
    ...shots.flatMap(shot => adultShotRefs(shot)),
    ...extra,
  ]);
}

/** Only the line laid over this held shot is held, not the shot. */
const onlyLineHeld = (index: AdultHeldIndex, shot: AdultShotLike): boolean =>
  Boolean(shot.narrationUrl) &&
  !adultShotRefs({ ...shot, narrationUrl: null }).some(ref => index.held(ref));

/** What to say of these held shots when each is held only through its voice clip; else null. */
function voiceHeldMessageOf(
  index: AdultHeldIndex,
  held: ReturnType<typeof adultHeldShots>,
  what: string,
  userId: string | null | undefined
): string | null {
  const holdOf = voiceHoldReader(userId, index);
  const titles = adultHeldShotTitles(held);
  const shots = held.flatMap(({ shot }, at) => {
    const hold = holdOf(adultShotRefs(shot));
    if (!hold) return [];
    return [{ title: titles[at]!, hold, ...(onlyLineHeld(index, shot) ? { line: true } : {}) }];
  });
  return held.length > 0 && shots.length === held.length
    ? voiceHeldShotsMessage(shots, what)
    : null;
}

/**
 * voiceHeldMessageOf for shots an earlier question found waiting, for their owner: null when not
 * exactly that many of them are held, each only through its voice clip.
 */
export async function voiceWaitingMessage(
  userId: string | null | undefined,
  shots: readonly AdultShotLike[],
  waiting: number,
  what: string
): Promise<string | null> {
  const index = await adultHeldIndexForShots(userId, shots);
  if (index.unreadable || index.unread) return null;
  const held = adultHeldShots(shots, index);
  return held.length === waiting ? voiceHeldMessageOf(index, held, what, userId) : null;
}

/**
 * adultHeldIndexFor with every other list's word on the addresses a cloud engine is about to be
 * sent, and on the kept copies they name.
 */
export async function adultHeldIndexForSource(
  userId: string | null | undefined,
  refs: readonly AdultMediaRef[]
): Promise<AdultHeldIndex> {
  const kept = refs.flatMap(ref => keptMediaOf(ref.url ?? undefined) ?? []);
  try {
    const { withEveryListOfKept } = await import('@/lib/adult/kept-copy-server');
    return await withEveryListOfKept(adultHeldIndexFor(userId), userId ?? null, {
      entryIds: kept.flatMap(item => (item.identity ? [] : [item.entryId])),
      lock: kept.some(item => item.identity),
      refs,
    });
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a route sending media out');
    return adultHoldAllIndex();
  }
}

/** refuseAdultHeldShots for this account's film, package or project, by every list. */
export async function refuseHeldShotsFor(
  userId: string | null | undefined,
  shots: readonly AdultShotLike[],
  what = 'film',
  extra: readonly (AdultMediaRef | FilmSoundRef)[] = [],
  ending?: string,
  forOwner = false
): Promise<Response | null> {
  const index = await adultHeldIndexForShots(userId, shots, extra);
  return refuseAdultHeldShots(index, shots, what, extra, ending, userId, forOwner);
}

/**
 * refuseHeldShotsFor for a whole film: its shots with their lines, its logo and its sounds, an
 * inline sound by its content (inline-sounds-server.ts). One that can't be checked: a 503.
 */
export async function refuseHeldFilmFor(
  userId: string | null | undefined,
  film: Parameters<typeof filmAsAsked>[0] & { logo?: { url?: string | null } | null },
  what = 'film',
  forOwner = false
): Promise<Response | null> {
  try {
    const { shots, sounds, clips } = await filmAsAsked(film, userId);
    const extra = [{ url: film.logo?.url ?? undefined }, ...sounds];
    return (
      (await refuseHeldShotsFor(userId, shots, what, extra, undefined, forOwner)) ??
      ((await soundContentHeld(userId, { shots, sounds, clips })) ? heldSoundRefusal(what) : null)
    );
  } catch (error) {
    return inlineSoundRefusal(error, what);
  }
}

const heldSoundRefusal = (what: string, ending?: string): Response =>
  apiError(adultHeldBlockedMessage(['its sound or overlay'], what, ending), 409);

/** The 503 for InlineSoundNotCheckedError; any other error is thrown on. */
function inlineSoundRefusal(error: unknown, what: string): Response {
  if (!(error instanceof InlineSoundNotCheckedError)) throw error;
  console.error('[adult-check] a sound sent inline could not be checked:', error.cause);
  return apiError(`This ${what} can't be made: ${error.message}`, 503);
}

/**
 * Is one of these sounds a kept Gallery file (a clip or music that was picked) whose content is
 * held, waits or was refused by now? By its bytes, and no check is asked for: only what is known
 * counts. One that is there and can't be read is yes.
 */
async function keptSoundHeld(
  owner: string | null | undefined,
  sounds: readonly AdultMediaRef[]
): Promise<boolean> {
  const picked = sounds.flatMap(sound => keptMediaOf(sound.url ?? '') ?? []);
  if (picked.length === 0) return false;
  const { keptContentLeaving } = await import('@/lib/adult/kept-copy-server');
  const index = adultHeldIndexFor(owner);
  const mine = owner && owner !== '_global' ? owner : '';
  return picked.some(
    kept =>
      !kept.identity &&
      [...new Set([mine, ''])].some(of => keptContentLeaving(of, kept.entryId, index) !== 'go')
  );
}

/**
 * A finished film (a film job's, a Cut render's) about to be downloaded: checked again as it
 * leaves, for its owner, whoever asks. A film kept without its shot list (made by an earlier
 * version) can't be checked, so it doesn't leave (409); an unreadable list gives 503. A film's
 * shots are asked about as when it is made: one that waits for its check keeps it (409), and so
 * does one whose file can't be read for a check it never had (503, with how many). Null when it
 * may go. A film refused only because something in it waits has the checks that are due started
 * again (waiting-check-again-server.ts); the answer doesn't wait for them. Asked last, with the
 * file to send at hand: what came on record meanwhile counts (last-look-server.ts).
 */
export async function refuseHeldFilmDownload(
  owner: string | null | undefined,
  refs: AdultFilmRefs | null | undefined,
  kind: 'film' | 'editor package' = 'film',
  /** The one downloading it is its owner (refuseAdultHeldShots). */
  forOwner = false,
  /** An editor package: the shots and the music really in it. */
  packed?: AdultFilmRefs
): Promise<Response | null> {
  const { askedToTheLast } = await import('@/lib/adult/last-look-server');
  const inIt = refs ? filmPartsOf(refs) : { shots: [], sounds: [] };
  const refused = await askedToTheLast(
    owner,
    [...inIt.shots.flatMap(adultShotRefs), { url: refs?.logo }, ...inIt.sounds],
    kind,
    () => heldFilmDownloadRefusal(owner, refs, kind, forOwner, packed)
  );
  if (refused && refs && kind === 'film') {
    const { startFilmChecksAgain } = await import('@/lib/adult/waiting-check-again-server');
    const { shots, sounds } = inIt;
    void startFilmChecksAgain(refused, owner, { shots, extra: [{ url: refs.logo }, ...sounds] });
  }
  return refused;
}

async function heldFilmDownloadRefusal(
  owner: string | null | undefined,
  refs: AdultFilmRefs | null | undefined,
  kind: 'film' | 'editor package',
  forOwner: boolean,
  packed?: AdultFilmRefs
): Promise<Response | null> {
  if (!refs || refs.shots.length === 0) {
    return apiError(
      kind === 'film'
        ? 'This film can’t be checked before it is downloaded (it was made by an earlier version). Cut it again to download it.'
        : 'This editor package can’t be checked before it is downloaded. Make the package again.',
      409
    );
  }
  if (kind === 'film' && adultRefsCutShort(refs)) {
    return apiError(adultCutShortFilmMessage('downloaded'), 409);
  }
  const { shots, sounds } = filmPartsOf(refs);
  const ending =
    kind === 'film' ? undefined : 'Take them out of the cut and make the package again.';
  // What was sent inside the request, by its content.
  const sentInside = refs.contents ?? [];
  const inside = sentInside.length
    ? (await import('@/lib/adult/cloud-upload-check-server')).storedContentsLeaving(
        owner && owner !== '_global' ? owner : null,
        sentInside
      )
    : 'go';
  if (inside === 'waiting') {
    const { untracedWaitingMessage } = await import('@/lib/adult/untraced-waiting');
    return apiError(untracedWaitingMessage(1, kind, 'shot', 0, 0, 0, 1), 409, {
      untracedWaiting: 1,
    });
  }
  if (inside === 'again') return apiError(adultSentItemUncheckedMessage(kind), 409);
  if (inside === 'adult') {
    return apiError(
      adultHeldBlockedMessage(['a picture, clip or sound sent with it'], kind, ending),
      409
    );
  }
  const held =
    (await refuseHeldShotsFor(
      owner,
      shots,
      kind,
      [{ url: refs.logo }, ...sounds],
      ending,
      forOwner
    )) ??
    ((await soundContentHeld(owner, { shots, sounds, clips: sentInside })) ||
    (await keptSoundHeld(owner, [...sounds, ...shots.map(shot => ({ url: shot.narrationUrl }))]))
      ? heldSoundRefusal(kind, ending)
      : null);
  if (held) return held;
  const { filmMadeRefs, refuseUntracedWaitingShots } =
    await import('@/lib/adult/untraced-egress-server');
  const userId = owner && owner !== '_global' ? owner : null;
  // Made already, with its overlays and logo in it (the encode's refs list only those it laid
  // down): each is counted as a shot is.
  // A picture sent inside the request is asked about by its hash, above.
  const whole = (url: string | null | undefined) => (isAdultRefCutShort(url) ? undefined : url);
  if (kind !== 'film') {
    const its = filmPartsOf(packed ?? refs);
    return refuseUntracedWaitingShots(
      [
        ...its.shots.map(({ url, entryId, title }) => ({ url: whole(url), entryId, title })),
        // (Music that is gone since has no picture to check.)
        ...its.sounds.map(({ url }) => ({ pipUrl: url })),
      ],
      { userId },
      kind,
      { forOwner, everyShot: 'packed' }
    );
  }
  return refuseUntracedWaitingShots(
    filmMadeRefs(
      shots.map(shot => ({ ...shot, url: whole(shot.url), pipUrl: whole(shot.pipUrl) })),
      whole(refs.logo)
    ),
    { userId },
    'film',
    { forOwner, everyShot: 'made' }
  );
}

/** A Gallery ZIP's takes, kept with it so its download is checked again. */
export type AdultZipRefs = { entries: ZipTake[] };

/** What was packed, read back; undefined: not said (an earlier version). Null: not readable. */
function packedPicturesOf(value: unknown): PackedPicture[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const pictures = value as (Partial<PackedPicture> | null)[];
  const whole = pictures.every(
    each =>
      typeof each?.url === 'string' &&
      /^[0-9a-f]{64}$/.test(String(each.sha256)) &&
      (each.kept === undefined || Number.isInteger(each.kept))
  );
  return whole ? (pictures as PackedPicture[]) : null;
}

/** Kept ZIP refs, read back; null when there are none to check (then the ZIP may not leave). */
export function normalizeAdultZipRefs(value: unknown): AdultZipRefs | null {
  if (!value || typeof value !== 'object') return null;
  const raw = (value as { entries?: unknown }).entries;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const entries: AdultZipRefs['entries'] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const entry = item as {
      entryId?: unknown;
      promptId?: unknown;
      urls?: unknown;
      packed?: unknown;
      title?: unknown;
    };
    if (typeof entry.entryId !== 'string' || !entry.entryId.trim()) return null;
    const packed = packedPicturesOf(entry.packed);
    if (packed === null) return null;
    entries.push({
      entryId: entry.entryId.trim(),
      ...(typeof entry.promptId === 'string' && entry.promptId.trim()
        ? { promptId: entry.promptId.trim() }
        : {}),
      urls: Array.isArray(entry.urls)
        ? entry.urls.filter((url): url is string => typeof url === 'string' && url.length > 0)
        : [],
      ...(packed ? { packed } : {}),
      ...(typeof entry.title === 'string' && entry.title ? { title: entry.title } : {}),
    });
  }
  return { entries };
}

/** What a ZIP's take is asked about by, on the held lists: what was packed, where that is known. */
const zipTakeRefs = (entry: AdultZipRefs['entries'][number]): AdultMediaRef[] => [
  { entryId: entry.entryId, ...(entry.promptId ? { promptId: entry.promptId } : {}) },
  ...(entry.packed ?? entry.urls.map(url => ({ url }))).map(({ url }) => ({ url })),
];

type ZipAnswers = {
  index: AdultHeldIndex;
  /** The takes that may not leave now, and why; `list`: a held list says so. */
  stay: Map<string, { why: Exclude<ZipTakeAnswer, 'go'>; list: boolean }>;
};
/** How often takes whose record changed while others were asked about are asked again. */
const ZIP_ASKS = 3;

/** Each of these takes in full, by itself: those that may not leave go into `stay`. */
async function askEachZipTake(
  owner: string | null | undefined,
  takes: readonly ZipTake[],
  index: AdultHeldIndex,
  stay: ZipAnswers['stay']
): Promise<void> {
  const [{ onlyNotChecked }, { zipTakeLeaving }] = await Promise.all([
    import('@/lib/adult/shared-lists-server'),
    import('@/lib/adult/zip-leaving-server'),
  ]);
  const giveWay = givingWay();
  const own = adultHeldIndexFor(owner);
  for (const entry of takes) {
    await giveWay();
    const held = zipTakeRefs(entry).filter(ref => index.held(ref));
    if (held.length > 0) {
      const why = held.every(ref => onlyNotChecked(index, ref))
        ? 'unread'
        : held.every(ref => heldForPictureCheckOnly(index, ref))
          ? 'waiting'
          : 'adult';
      stay.set(entry.entryId, { why, list: true });
      continue;
    }
    const why = await zipTakeLeaving(owner, entry, own);
    if (why !== 'go') stay.set(entry.entryId, { why, list: false });
  }
}

/**
 * The one question a ZIP's takes are asked, as it is made and as it is downloaded: the held lists,
 * then each take in full (zip-leaving-server.ts). That takes a while, so what is on record of all
 * that may go is looked up once more after each round, in one go: one it changed for is asked again.
 * Nothing waits after the last look. It knows a take by what is packed and by its entry: another
 * picture of the take, or what one was made from, refused meanwhile without a hold, is seen at the
 * next download.
 */
async function askZipTakes(
  owner: string | null | undefined,
  entries: readonly ZipTake[]
): Promise<ZipAnswers> {
  const { zipTakesOnRecord } = await import('@/lib/adult/zip-leaving-server');
  const stay: ZipAnswers['stay'] = new Map();
  /** On record now, by take. Null: it can't be read. */
  const onRecord = (of: readonly ZipTake[]) => {
    try {
      const now = adultHeldIndexFor(owner);
      const takes = of.map(take => ({ take, refs: zipTakeRefs(take) }));
      return now.unreadable ? null : zipTakesOnRecord(owner, takes, now);
    } catch (error) {
      reportAdultRegisterUnreadable(error, 'a ZIP about to be sent');
      return null;
    }
  };
  /** Every take that may go so far, with what was on record as it was asked about. */
  const going = new Map<ZipTake, string>();
  let asking = entries;
  for (let round = 1; ; round += 1) {
    const before = onRecord(asking);
    // (Of all of them: the caller's message asks it about any.)
    const index = before
      ? await adultHeldIndexForShots(owner, [], entries.flatMap(zipTakeRefs))
      : adultHoldAllIndex();
    if (index.unreadable) return { index, stay };
    await askEachZipTake(owner, asking, index, stay);
    asking.forEach((take, at) => {
      if (stay.has(take.entryId)) going.delete(take);
      else going.set(take, before![at]!);
    });
    const takes = [...going.keys()];
    const now = onRecord(takes);
    if (!now) return { index: adultHoldAllIndex(), stay };
    asking = takes.filter((take, at) => going.get(take) !== now[at]);
    if (asking.length === 0) return { index, stay };
    if (round === ZIP_ASKS) {
      for (const { entryId } of asking) stay.set(entryId, { why: 'unread', list: false });
      return { index, stay };
    }
  }
}

/**
 * The takes a ZIP is about to be made of, asked as its download asks (refuseHeldZipDownload): those
 * it would be refused for, and why. `gone`: a file couldn't be read just now.
 */
export async function zipTakesThatStay(
  owner: string | null | undefined,
  entries: AdultZipRefs['entries']
): Promise<{ stay: Map<string, 'unread' | 'waiting' | 'adult'>; gone: boolean }> {
  const { index, stay } = await askZipTakes(owner, entries);
  if (index.unreadable) {
    return { stay: new Map(entries.map(({ entryId }) => [entryId, 'unread'])), gone: false };
  }
  const answers = [...stay].map(([entryId, { why }]) => [entryId, why] as const);
  return {
    stay: new Map(
      answers.map(([id, why]) => [id, why === 'gone' || why === 'away' ? 'unread' : why])
    ),
    gone: index.unreadFile === true || answers.some(([, why]) => why === 'gone'),
  };
}

/** Takes as the Gallery shows them, three at most: “One”, “Two” and 3 more. */
function zipTakeNames(owner: string | null | undefined, takes: readonly ZipTake[]): string {
  const of = owner?.trim() && owner !== '_global' ? owner.trim() : '';
  const named = takes.slice(0, 3).map(take => {
    let row: ComfyGalleryEntry | null = null;
    try {
      row = readGalleryEntryById(of, take.entryId);
    } catch {
      // Named as it was when the ZIP was started.
    }
    return zipTakeTitle(row?.prompt) || take.title || '';
  });
  const known = named.filter(Boolean).map(title => `“${title}”`);
  const more = takes.length - known.length;
  if (known.length === 0) return '';
  if (more > 0) return `${known.join(', ')} and ${more} more`;
  return known.length === 1 ? known[0]! : `${known.slice(0, -1).join(', ')} and ${known.at(-1)}`;
}
/** Which of the first three refused takes stay because of another of their pictures; '' for none. */
function refusedTogetherNote(
  owner: string | null | undefined,
  refused: readonly ZipTake[],
  /** Say which take it is. */
  named: boolean,
  staysWithAnother: (owner: string | null | undefined, take: ZipTake) => boolean
): string {
  const another = 'another picture of the same take was refused, so the take stays together.';
  return refused
    .slice(0, 3)
    .filter(take => staysWithAnother(owner, take))
    .map(take => {
      const name = named ? zipTakeNames(owner, [take]) : '';
      return name ? ` ${name}: ${another}` : ` A${another.slice(1)}`;
    })
    .join('');
}

/** Does one of these takes wait only because of another of its pictures? */
async function oneWaitsOnAnother(
  owner: string | null | undefined,
  takes: readonly ZipTake[]
): Promise<boolean> {
  const { waitsOnAnotherOfItsTake } = await import('@/lib/adult/untraced-egress-server');
  for (const { entryId, urls } of takes) {
    for (const url of urls) {
      if (await waitsOnAnotherOfItsTake({ url, entryId }, owner ?? null)) return true;
    }
  }
  return false;
}

/** What a ZIP being made says of the takes it leaves out: which they are, and why; '' for none. */
export async function zipLeftOutNames(
  owner: string | null | undefined,
  takes: readonly ZipTake[],
  why: 'adult' | 'waiting'
): Promise<string> {
  const names = zipTakeNames(owner, takes);
  if (!names) return '';
  if (why === 'waiting') {
    const { withTakeNote } = await import('@/lib/adult/untraced-egress-server');
    return withTakeNote(`Waiting: ${names}.`, await oneWaitsOnAnother(owner, takes.slice(0, 3)));
  }
  const { staysWithAnother } = await import('@/lib/adult/zip-leaving-server');
  return `Takes: ${names}.${refusedTogetherNote(owner, takes, takes.length > 1, staysWithAnother)}`;
}

/** A take's caption on its Gallery card, short enough for a message. */
export function zipTakeTitle(prompt: string | null | undefined): string {
  const caption = galleryCardCaption(prompt);
  return caption.length > 60 ? `${caption.slice(0, 59).trimEnd()}…` : caption;
}

/** A ZIP that holds a picture no one can tell about now, and why. */
function zipUnreadRefusal(
  owner: string | null | undefined,
  of: (why: ZipTakeAnswer) => ZipTake[]
): Response {
  const [gone, away, unread] = [of('gone'), of('away'), of('unread')];
  const it = (count: number) => (count === 1 ? 'it' : 'them');
  const takes = (stay: readonly ZipTake[]) => {
    const names = zipTakeNames(owner, stay);
    const count = stay.length === 1 ? '1 take in it' : `${stay.length} takes in it`;
    return names ? `${count} (${names})` : count;
  };
  const said = [
    unread.length > 0
      ? `a picture of ${takes(unread)}, or its adult check, couldn't be read. Try again in a minute; if it keeps happening, the server log says why.`
      : '',
    away.length > 0
      ? `a picture of ${takes(away)} couldn't be reached. Try again in a minute, when ComfyUI can be reached.`
      : '',
    gone.length > 0
      ? `a picture of ${takes(gone)} is no longer there, and no check that passed ${it(gone.length)} is on record. If the Gallery still has ${it(gone.length)}, make the ZIP again.`
      : '',
  ].filter(Boolean);
  return apiError(
    `This ZIP can't leave the app just now: ${said.join(' And ')} The ZIP is kept for about an hour.`,
    503
  );
}

/** With a take no longer in the Gallery the ZIP can't be made again: it is kept, not ended. */
const ZIP_KEPT_NOTE =
  'The ZIP is kept for about an hour, since some of its takes are no longer in the Gallery.';

/**
 * A Gallery ZIP about to be downloaded: its takes checked again, in full, so one that may not leave
 * now holds it (409, make it again). One made by an earlier version without its list doesn't leave
 * (409); an unreadable list, or a picture that can't be told about now, gives 503. Null when it may
 * go. `zipKept` in a 409: the ZIP isn't to be ended, since it couldn't be made again.
 */
export async function refuseHeldZipDownload(
  owner: string | null | undefined,
  refs: AdultZipRefs | null | undefined
): Promise<Response | null> {
  const kept = normalizeAdultZipRefs(refs);
  if (!kept) {
    return apiError(
      'This ZIP can’t be checked before it is downloaded (it was made by an earlier version). Make the ZIP again.',
      409
    );
  }
  const { withSourceReads } = await import('@/lib/comfyui/source-reads-server');
  const { index, stay } = await withSourceReads(() => askZipTakes(owner, kept.entries));
  if (index.unreadable) return unreadableRefusal('ZIP');
  if (index.unread) return apiError(adultUnreadShotMessage('ZIP', 'picture'), 503);
  if (stay.size === 0) return null;
  const staying = (why: ZipTakeAnswer) =>
    kept.entries.filter(({ entryId }) => stay.get(entryId)?.why === why);
  const refused = staying('adult');
  const heldEntries = [...refused, ...staying('waiting')];
  const held = heldEntries.length;
  if (held === 0) return zipUnreadRefusal(owner, staying);

  const { staysWithAnother, zipTakeIsThere } = await import('@/lib/adult/zip-leaving-server');
  const ends = kept.entries.every(({ entryId }) => zipTakeIsThere(owner, entryId));
  const then = ends ? 'Make the ZIP again' : ZIP_KEPT_NOTE;
  const mark = ends ? {} : { zipKept: true };
  const names = zipTakeNames(owner, heldEntries);
  if (refused.length === 0) {
    const { withTakeNote } = await import('@/lib/adult/untraced-egress-server');
    const another = await oneWaitsOnAnother(owner, heldEntries);
    const uploaded = (entry: ZipTake) => entry.urls.some(url => isOwnUploadAddress(url));
    const byServer = (entry: ZipTake) => {
      const holding = zipTakeRefs(entry).filter(ref => index.held(ref));
      return holding.length > 0 && holding.every(ref => waitsForServerCheck(index, ref));
    };
    return apiError(
      withPictureCheckState(
        `${withTakeNote(
          untracedWaitingMessage(
            held,
            'ZIP',
            'take',
            heldEntries.filter(uploaded).length,
            0,
            heldEntries.filter(entry => !uploaded(entry) && byServer(entry)).length
          ),
          another
        )}${names ? ` Waiting: ${names}.` : ''} ${ends ? `${then} then.` : `${then} Try again later.`}`
      ),
      409,
      { untracedWaiting: held, ...mark }
    );
  }
  // Only its owner may ask for a ZIP: told when a take's voice is the only reason.
  const holdOf = voiceHoldReader(owner, index);
  const holds = heldEntries.map(entry => holdOf(zipTakeRefs(entry)));
  if (holds.every(hold => hold !== null)) {
    return apiError(`${voiceHeldTakesMessage(holds)}${names ? ` Held: ${names}.` : ''}`, 409, {
      adultHeldLeftOut: held,
      ...mark,
    });
  }
  const why = refusedTogetherNote(owner, refused, held > 1, staysWithAnother);
  return apiError(
    `This ZIP can't leave the app: ${held === 1 ? '1 take in it is' : `${held} takes in it are`} withheld or not passed by the adult check since it was made${names ? `: ${names}` : ''}.${why} ${ends ? `${then}.` : then}`,
    409,
    { adultHeldLeftOut: held, ...mark }
  );
}

/**
 * A kept film (a Gallery entry) about to be shared: refused when the film is held, or when the
 * cut it keeps (its recipe on the server's copy) has a shot that is. Null when it may go.
 */
export async function adultHeldFilmRefusal(
  userId: string | null | undefined,
  entryId: string,
  what = 'film',
  deps: {
    index?: AdultHeldIndex;
    readEntries?: (owner: string) => readonly ComfyGalleryEntry[];
    /** The one asking is the film's owner, never a guest of its link (refuseAdultHeldShots). */
    forOwner?: boolean;
  } = {}
): Promise<Response | null> {
  let index = deps.index ?? adultHeldIndexFor(userId);
  if (index.unreadable) return unreadableRefusal(what);
  const filmHeld = () => {
    if (!index.held({ entryId })) return null;
    if (adultLegacyFilmCount(index, [{ entryId }]) > 0) {
      return apiError(
        `This ${what} can't be made: ${adultLegacyFilmNote(index, [{ entryId }])}`,
        409,
        { adultLegacyFilms: 1 }
      );
    }
    return apiError(
      `This ${what} can't be made: the film is withheld or holds a shot the adult check hasn't passed.`,
      409
    );
  };
  const own = filmHeld();
  // Held only through its shots' voice clips: its owner is told which, once the shots are read.
  const byVoice =
    own && deps.forOwner ? voiceHoldReader(userId, index)([{ entryId }]) !== null : false;
  if (own && !byVoice) return own;
  let shots: readonly AdultShotLike[] = [];
  let logo: string | undefined;
  let sounds: FilmSoundRef[] = [];
  let clips: string[] = [];
  try {
    const read = deps.readEntries
      ? (owner: string) => deps.readEntries!(owner).find(entry => entry.id === entryId)
      : (owner: string) => readGalleryEntryById(owner, entryId) ?? undefined;
    const owner = userId?.trim() && userId !== '_global' ? userId.trim() : '';
    const film = read(owner) ?? (owner ? read('') : undefined);
    shots = film?.cutRecipe?.shots ?? [];
    logo = film?.cutRecipe?.logo?.url?.trim() || undefined;
    if (film?.cutRecipe) ({ shots, sounds, clips } = await filmAsAsked(film.cutRecipe, userId));
  } catch (error) {
    if (error instanceof InlineSoundNotCheckedError) return inlineSoundRefusal(error, what);
    // The film can't be read: its shots can't be checked, so it isn't shared (fail closed).
    reportAdultRegisterUnreadable(error, 'a film about to be shared');
    return unreadableRefusal(what);
  }
  const extra = [...(logo ? [{ url: logo }] : []), ...sounds];
  if (!deps.index) index = await adultHeldIndexForShots(userId, shots, [{ entryId }, ...extra]);
  if (index.unreadable || index.unread) return refuseAdultHeldShots(index, shots, what);
  const byShots = () =>
    refuseAdultHeldShots(index, shots, what, extra, undefined, userId, deps.forOwner);
  return (
    (byVoice ? byShots() : null) ??
    filmHeld() ??
    byShots() ??
    ((await soundContentHeld(userId, { shots, sounds, clips })) ? heldSoundRefusal(what) : null)
  );
}

/**
 * A gallery as a backup or export may carry it: without the takes that may not leave — by their
 * own mark, a source's, or the held list. Anything that isn't a list is passed through.
 */
export function adultBackupGallery(gallery: unknown, index: AdultHeldIndex): unknown {
  if (!Array.isArray(gallery)) return gallery;
  const entries = gallery.filter((entry): entry is ComfyGalleryEntry =>
    Boolean(entry && typeof entry === 'object')
  );
  const parentOf = adultParentLookup(entries);
  return entries.filter(
    entry =>
      adultEntryMayLeave(entry, parentOf) &&
      !index.held({ entryId: entry.id, promptId: entry.promptId })
  );
}

/**
 * adultBackupGallery for this account's export, by every account's list: what a take was made from
 * can be on another's. `notChecked`: the takes left out because it couldn't be told (`again`: a
 * file couldn't be read, so another try can help). Null: a list can't be read, so nothing is
 * exported.
 */
export async function adultExportGallery(
  gallery: unknown,
  userId: string
): Promise<{ gallery: unknown; notChecked: number; again: boolean } | null> {
  const [{ galleryRowRefs }, { heldElsewhere, onlyNotChecked, withEveryList }] = await Promise.all([
    import('@/lib/adult/kept-copy-server'),
    import('@/lib/adult/shared-lists-server'),
  ]);
  const rows = Array.isArray(gallery)
    ? gallery.filter((entry): entry is ComfyGalleryEntry => Boolean(entry?.id))
    : [];
  const index = await withEveryList(
    adultHeldIndexFor(userId),
    userId,
    rows.flatMap(galleryRowRefs),
    { contents: new Map() }
  );
  if (index.unreadable) return null;
  const unsure = new Set<ComfyGalleryEntry>();
  const held = new Set<ComfyGalleryEntry>();
  for (const row of rows) {
    const refs = galleryRowRefs(row);
    if (refs.some(ref => heldElsewhere(index, ref) === 'held')) held.add(row);
    else if (refs.some(ref => heldElsewhere(index, ref))) {
      (refs.every(ref => !index.held(ref) || onlyNotChecked(index, ref)) ? unsure : held).add(row);
    }
  }
  const kept = adultBackupGallery(gallery, index);
  return {
    gallery: Array.isArray(kept) ? kept.filter(row => !held.has(row) && !unsure.has(row)) : kept,
    notChecked: unsure.size,
    again: Boolean(index.unreadFile),
  };
}

/** An upload said to be the identity lock, with none here to judge. */
const NO_IDENTITY_LOCK =
  "This picture can't go to a cloud engine: the app has no saved face picture to check it against. Choose the face picture again.";

/** The user a request is from (null: sign-in off). */
export async function requestUserId(request: Request): Promise<string | null> {
  const [{ isAuthEnabled }, { resolveRequestUser }] = await Promise.all([
    import('@/lib/auth/store'),
    import('@/lib/auth/access'),
  ]);
  if (!isAuthEnabled()) return null;
  return resolveRequestUser(request)?.id ?? null;
}

/**
 * A picture uploaded for a cloud engine: refused (409) when the gallery address it was read
 * from, or the ComfyUI file it names, is a take that may not leave. Null when it may go.
 */
export async function refuseAdultHeldCloudUpload(
  request: Request,
  incoming: {
    sourceUrl?: string;
    moreSourceUrls?: readonly string[];
    originalRef?: { filename: string; subfolder?: string; type?: string };
  },
  deps: { index?: AdultHeldIndex; userId?: string | null } = {}
): Promise<Response | null> {
  for (const sourceUrl of incoming.moreSourceUrls ?? []) {
    const refused = await refuseAdultHeldCloudUpload(request, { sourceUrl }, deps);
    if (refused) return refused;
  }
  const refs: AdultMediaRef[] = [];
  if (incoming.sourceUrl) refs.push({ url: incoming.sourceUrl });
  if (incoming.originalRef?.filename) {
    refs.push({
      url: `/view?${new URLSearchParams({
        filename: incoming.originalRef.filename,
        subfolder: incoming.originalRef.subfolder ?? '',
        type: incoming.originalRef.type ?? '',
      }).toString()}`,
    });
  }
  // Every account's list, for every address it names: what it was made from can be on another's.
  const index =
    deps.index ??
    (await adultHeldIndexForSource(
      deps.userId !== undefined ? deps.userId : await requestUserId(request),
      refs
    ));
  // Can't be read: no upload goes, whatever it names (its bytes may be a held take's).
  if (index.unreadable) return unreadableRefusal('picture');
  if (index.unread) return apiError(adultUnreadShotMessage('picture', 'picture'), 503);
  if (refs.length === 0) return null;
  // One of the app's own kept pictures, or the identity lock: the server's copy is judged (what
  // comes up may be a smaller version of it).
  const kept = keptMediaOf(incoming.sourceUrl);
  if (kept) {
    const { identityLockLeaving, isGalleryImportEntry, keptCopyLeaving } =
      await import('@/lib/adult/kept-copy-server');
    const owner = deps.userId ?? (await requestUserId(request));
    const verdict = kept.identity
      ? identityLockLeaving(owner, index)
      : await keptCopyLeaving({
          owner,
          entryId: kept.entryId,
          index,
          comfyUrl: getComfyUiBaseUrl(),
        });
    if (verdict === 'waiting') {
      await refreshPictureCheckReady();
      const { waitsOnAnotherOfItsTake, withTakeNote } =
        await import('@/lib/adult/untraced-egress-server');
      const another = await waitsOnAnotherOfItsTake({ url: incoming.sourceUrl }, owner ?? null);
      const imported = !kept.identity && isGalleryImportEntry(owner, kept.entryId) ? 1 : 0;
      return apiError(
        // A copy of a job's output: the server's own check of it, said as that.
        withPictureCheckState(
          withTakeNote(
            untracedWaitingMessage(
              1,
              'picture',
              'picture',
              0,
              imported,
              !imported &&
                !kept.identity &&
                waitsForServerCheck(adultHeldIndexFor(owner ?? null), { entryId: kept.entryId })
                ? 1
                : 0
            ),
            another
          )
        ),
        409,
        { untracedWaiting: 1, ...(imported ? { importedWaiting: 1 } : {}) }
      );
    }
    if (verdict === null) return apiError(NO_IDENTITY_LOCK, 409);
    // One the list holds is said below, with why.
    if (verdict === 'adult' && !refs.some(ref => index.held(ref))) {
      return apiError(adultHeldUploadMessage(), 409);
    }
  }
  if (!refs.some(ref => index.held(ref))) {
    // A file no one could be traced to, or a tool's result with no link to its source (or a
    // Phantom shot): goes only once its picture check let it go (untraced-egress-server.ts).
    const { isReadBeforeLeaving, readToLeave, withSourceNote } =
      await import('@/lib/adult/untraced-egress-server');
    const owner = deps.userId !== undefined ? deps.userId : await requestUserId(request);
    for (const ref of refs) {
      const url = ref.url?.startsWith('/view?') ? `/api/comfyui${ref.url}` : ref.url;
      if (!url || !isReadBeforeLeaving(url)) continue;
      const { verdict: read, why, sourceWaits } = await readToLeave(url, { userId: owner });
      if (read === 'waiting') {
        await refreshPictureCheckReady();
        const uploaded = isOwnUploadAddress(url) ? 1 : 0;
        const server =
          !uploaded && waitsForServerCheck(adultHeldIndexFor(owner ?? null), { url }) ? 1 : 0;
        return apiError(
          withPictureCheckState(
            withSourceNote(
              untracedWaitingMessage(1, 'picture', 'picture', uploaded, 0, server),
              why === 'source',
              sourceWaits
            )
          ),
          409,
          { untracedWaiting: 1, ...(uploaded ? { uploadedWaiting: 1 } : {}) }
        );
      }
      if (read === 'adult') return apiError(adultHeldUploadMessage(), 409);
    }
    return null;
  }
  const legacy = adultLegacyFilmCount(index, refs);
  return legacy > 0
    ? apiError(`This can't go to a cloud engine: ${adultLegacyFilmNote(index, refs)}`, 409, {
        adultLegacyFilms: legacy,
      })
    : apiError(adultHeldUploadMessage(), 409);
}

/**
 * The bytes of a picture uploaded for a cloud engine, judged by themselves, whatever source the
 * page names or none (adult/cloud-upload-check-server.ts): withheld, the held refusal (409); still
 * waiting for the picture check, or the check couldn't run, a 409 with Retry-After that says how
 * many wait and why. Null when they may go. Asked after refuseAdultHeldCloudUpload.
 */
export async function refuseUncheckedCloudUploadBytes(
  request: Request,
  bytes: Uint8Array,
  mime?: string,
  deps: { userId?: string | null } = {}
): Promise<Response | null> {
  const { cloudUploadBytesLeaving } = await import('@/lib/adult/cloud-upload-check-server');
  const userId = deps.userId !== undefined ? deps.userId : await requestUserId(request);
  const verdict = await cloudUploadBytesLeaving({ userId, bytes, mime });
  if (verdict === 'go') return null;
  if (verdict === 'adult') return apiError(adultHeldUploadMessage(), 409);
  const { pictureWaitingAnswer } = await import('@/lib/adult/untraced-egress-server');
  const { retryAfterSec } = await pictureWaitingAnswer();
  return apiError(
    withPictureCheckState(untracedWaitingMessage(1, 'picture', 'picture', 1)),
    409,
    { untracedWaiting: 1, uploadedWaiting: 1, pictureCheckWaiting: true },
    { 'Retry-After': String(retryAfterSec) }
  );
}
