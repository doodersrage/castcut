import 'server-only';

import {
  adultHeldFilmRefusal,
  adultHeldIndexFor,
  adultHeldIndexForShots,
} from '../gallery/adult-held-server';
import { apiError } from '../api/response';
import {
  ADULT_COMPUTED_HOLD_REASONS,
  ADULT_FILM_WAITS_REASONS,
  adultShotRefs,
  type AdultHeldMark,
  type AdultMediaRef,
  type AdultShotLike,
} from '../gallery/adult-check';
import { readAdultHeldRegister } from '../sqlite/adult-held';
import { readGalleryEntryById } from '../sqlite/gallery';
import { filmAsAsked } from './inline-sounds-server';
import { readComfyFileCheck } from '../sqlite/comfy-file-owners';
import { hadNoUsableAnswer, sawNobodyIn } from './untraced-file-check';
import {
  REVIEW_WITHHELD_MESSAGE,
  untracedReviewRefusal,
  untracedWaitingAddresses,
} from './untraced-egress-server';
import { heldForPictureCheckOnly, UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';
import {
  ageUnsettled,
  bareAnswerStands,
  gateAskedLately,
  gateKeyOf,
  readGateVerdict,
} from './server-verdict-server';

/**
 * Files one ask starts a check again for, at most: those that waited longest. It counts the files
 * asked about, not the ones they were made from.
 */
const STARTS_MAX = 8;
/** After this many starts with no usable answer, only once an hour. */
const QUICK_TRIES = 3;
const SLOW_RETRY_MS = 60 * 60_000;

/** The address of an entry's kept original. */
const keptOriginal = (entryId: string) =>
  `/api/gallery/media/${encodeURIComponent(entryId)}?variant=original`;

/** By content: how often a page's ask started its check, and when last. In memory only. */
const tries = new Map<string, { count: number; at: number }>();
/** By account and content: when this account's ask last had the file read. */
const lastRead = new Map<string, number>();

/** Tests: as after a restart. */
export function resetWaitingCheckTries(): void {
  tries.clear();
  lastRead.clear();
}

/** The check this hold waits for, when it may be asked again now; told without reading the file. */
function dueCheck(mark: Pick<AdultHeldMark, 'id'>, now: number): { id: string; at: number } | null {
  const checkKey = /^untraced:(.+)$/.exec(mark.id)?.[1];
  const fileKey = /(?:^|:)(f:[^:]+)$/.exec(checkKey ?? '')?.[1];
  // Its bytes as they were held: a kept copy's mark doesn't carry them.
  const sha256 = readAdultHeldRegister('').entries[mark.id]?.h;
  if (!checkKey || !fileKey || !sha256) return null;
  const id = `${checkKey}|${sha256}`;
  const known = readComfyFileCheck(checkKey, sha256);
  const gate = readGateVerdict(gateKeyOf(fileKey), sha256);
  // Answered (withheld, nobody seen, bare skin, two answers that differ): that stands.
  if (
    known?.state !== 'pending' ||
    !hadNoUsableAnswer(known.reason) ||
    gate?.state === 'withheld' ||
    sawNobodyIn(gate?.why) ||
    bareAnswerStands(gate) ||
    ageUnsettled(gate)
  ) {
    tries.delete(id);
    return null;
  }
  const tried = tries.get(id);
  const slow = tried && tried.count >= QUICK_TRIES && now - tried.at < SLOW_RETRY_MS;
  if (slow || now - known.at < UNTRACED_RETRY_AFTER_MS || gateAskedLately(gate, now)) return null;
  return { id, at: known.at };
}

/** The checks these addresses wait for that may start again now, by content. Reads no file. */
function dueChecks(
  urls: readonly string[],
  userId: string | null,
  now: number
): Map<string, { url: string; at: number }> {
  const index = adultHeldIndexFor(userId);
  const due = new Map<string, { url: string; at: number }>();
  for (const url of urls) {
    if (!heldForPictureCheckOnly(index, { url })) continue;
    for (const mark of index.marks?.({ url }) ?? []) {
      const check = dueCheck(mark, now);
      const reader = `${userId ?? ''}|${check?.id}`;
      if (!check || now - (lastRead.get(reader) ?? -Infinity) < UNTRACED_RETRY_AFTER_MS) continue;
      if (!due.has(check.id)) due.set(check.id, { url, at: check.at });
    }
  }
  return due;
}

/**
 * Of the addresses a page asked about: those held only while the server's own picture check waits,
 * whose last try gave no usable answer and is long enough ago, have it started again, as their next
 * way out would. Read as the asking account: someone else's file is not read. `entryOf`: the
 * Gallery entry a shot names with its address; its kept original is read when the address can't
 * be. Never throws.
 */
export async function startWaitingChecksAgain(
  urls: readonly string[],
  userId: string | null,
  entryOf?: ReadonlyMap<string, string>
): Promise<void> {
  try {
    const now = Date.now();
    const due = dueChecks(urls, userId, now);
    const first = [...due].sort(([, a], [, b]) => a.at - b.at).slice(0, STARTS_MAX);
    // Noted before anything is awaited: the page's next ask finds them started.
    for (const [id] of first) lastRead.set(`${userId ?? ''}|${id}`, now);
    for (const [id, { url }] of first) {
      const read = async (address: string) =>
        (await untracedWaitingAddresses([address], { userId })).get(address);
      let verdict = await read(url);
      const entryId = entryOf?.get(url);
      if (verdict === 'unread' && entryId) {
        verdict = await read(keptOriginal(entryId));
      }
      if (verdict !== 'unread') tries.set(id, { count: (tries.get(id)?.count ?? 0) + 1, at: now });
    }
  } catch (error) {
    console.error('[adult-check] a waiting check could not be started again:', error);
  }
}

/**
 * A finished film was refused (`refusal`): when everything in it that is held only waits, the
 * checks that are due start again, for the film's account and by startWaitingChecksAgain's limits.
 * With one withheld in it, nothing starts. `entryId`: the film is a kept one, whose own file is
 * asked about as well. Changes no answer; never throws.
 */
export async function startFilmChecksAgain(
  refusal: Response | null,
  owner: string | null | undefined,
  film: { shots: readonly AdultShotLike[]; extra?: readonly AdultMediaRef[]; entryId?: string }
): Promise<void> {
  if (refusal?.status !== 409) return;
  try {
    const userId = owner && owner !== '_global' ? owner : null;
    const extra = film.extra ?? [];
    const refs = [...film.shots.flatMap(adultShotRefs), ...extra];
    const own = film.entryId ? [{ entryId: film.entryId, url: keptOriginal(film.entryId) }] : [];
    const urls = [...new Set([...refs, ...own].flatMap(ref => ref.url?.trim() || []))];
    // Asked first, as it reads nothing: what follows may read the film's files.
    if (dueChecks(urls, userId, Date.now()).size === 0) return;
    const index = await adultHeldIndexForShots(userId, film.shots, [...extra, ...own]);
    const onlyWaits = (ref: AdultMediaRef) =>
      !index.held(ref) || heldForPictureCheckOnly(index, ref);
    // The film's own mark, from a save while a shot waited, waits with it.
    const filmWaits = own.every(ref => {
      const marks = index.marks?.(ref) ?? [];
      return (
        !index.held(ref) || (marks.length > 0 && marks.every(mark => mark.state === 'pending'))
      );
    });
    if (refs.every(onlyWaits) && filmWaits) {
      const entryOf = film.shots.flatMap(({ url, entryId }) =>
        url?.trim() && entryId?.trim() ? [[url.trim(), entryId.trim()] as const] : []
      );
      await startWaitingChecksAgain(urls, userId, new Map(entryOf));
    }
  } catch (error) {
    console.error('[adult-check] the checks a film waits for could not be started again:', error);
  }
}

/** A kept film's cut, with its sounds, as its account's ask for it goes by. */
async function keptFilmOf(owner: string | null, entryId: string) {
  const recipe = (
    readGalleryEntryById(owner ?? '', entryId) ?? (owner ? readGalleryEntryById('', entryId) : null)
  )?.cutRecipe;
  if (!recipe) return null;
  const { shots, sounds } = await filmAsAsked(recipe, owner);
  return { shots, extra: [{ url: recipe.logo?.url }, ...sounds], entryId };
}

/**
 * startFilmChecksAgain for a kept film whose review link was not made, by the cut it keeps.
 * (Opening a link reads the shots that wait, which starts their due checks: untracedReviewRefusal.)
 */
export async function startSharedFilmChecksAgain(
  refusal: Response | null,
  owner: string | null,
  entryId: string
): Promise<void> {
  if (refusal?.status !== 409) return;
  try {
    const film = await keptFilmOf(owner, entryId);
    if (film) await startFilmChecksAgain(refusal, owner, film);
  } catch (error) {
    console.error('[adult-check] the checks a film waits for could not be started again:', error);
  }
}

/** Said at an open link while the film itself is still to be checked. */
const FILM_WAITS_MESSAGE =
  'This film can’t be shared yet: it is waiting for the adult check. Try again in a few minutes.';
const FILM_NO_ANSWER_MESSAGE =
  'This film can’t be shared yet: the adult check has no answer about it yet. Try again later.';

/**
 * What is said of a held film that is held only until the server's own checks of it, or of what is
 * in it, answer. Null: it is held for more than that, or it can't be told.
 */
async function filmOnlyWaits(owner: string | null, entryId: string): Promise<string | null> {
  try {
    const film = await keptFilmOf(owner, entryId);
    const own = [{ entryId }, { entryId, url: keptOriginal(entryId) }];
    const parts = [...(film?.shots.flatMap(adultShotRefs) ?? []), ...(film?.extra ?? [])];
    const index = await adultHeldIndexForShots(owner, film?.shots ?? [], [
      ...(film?.extra ?? []),
      ...own,
    ]);
    if (index.unreadable || index.unread) return null;
    if (!parts.every(ref => !index.held(ref) || heldForPictureCheckOnly(index, ref))) return null;
    const marks = own.flatMap(ref => index.marks?.(ref) ?? []);
    const waits =
      marks.length > 0 &&
      marks.every(mark => mark.state === 'pending' || ADULT_FILM_WAITS_REASONS.has(mark.why));
    if (!waits) return null;
    return marks.some(mark => mark.why === ADULT_COMPUTED_HOLD_REASONS.filmNoAnswer)
      ? FILM_NO_ANSWER_MESSAGE
      : FILM_WAITS_MESSAGE;
  } catch {
    return null;
  }
}

/**
 * What an open review link answers instead of its film; null: it plays. 409: the film, or a shot
 * in it, waits for its check (the film's own is started again when it is due). 410: withheld. 503:
 * it can't be told now, and the link may play again.
 */
export async function openReviewRefusal(review: {
  ownerId: string | null;
  entryId: string;
}): Promise<Response | null> {
  const { ownerId, entryId } = review;
  // A shot no one could be traced to waits for its picture check before the film plays.
  const waiting = await untracedReviewRefusal(ownerId, entryId);
  if (waiting) {
    // The film couldn't be read (503), or a shot of it is withheld (410): said as that.
    if (waiting.status === 503 || waiting.status === 410) return waiting;
    return apiError(
      'This film can’t be shared yet: a shot in it is waiting for the picture check.',
      409
    );
  }
  // Withheld since the link was made (a shot of it, or the film): the link stops playing it —
  // its cut's shots read now, so a shot held after the film was cut stops it too.
  const refused = await adultHeldFilmRefusal(ownerId, entryId, 'review link');
  // The adult check record can't be read (503): said as it is — the link may play again.
  if (!refused || refused.status === 503) return refused;
  const waits = await filmOnlyWaits(ownerId, entryId);
  if (!waits) return apiError(REVIEW_WITHHELD_MESSAGE, 410);
  void startSharedFilmChecksAgain(refused, ownerId, entryId);
  return apiError(waits, 409);
}
