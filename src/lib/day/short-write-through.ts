/**
 * A short's board edits into its script wherever they are made (item 4 of the Short brief,
 * 2026-12-03). Short's own sync (useDayShortSync) writes the board into its script while Short
 * is open; an edit made elsewhere — Send to Short slot on Scene, a pose from Pose, an outfit from
 * Fitting, a Cast plate switched, a short imported — waited for Short to be opened again, and
 * meanwhile Script, Cut and the Scenes read the moment as it was. ShortScriptWatcher calls this
 * after any settings change: a linked board ahead of its script is written into it, as Short
 * would (saveDayAsShort: each card's own fields only, the rest of the script kept).
 *
 * Not while Short's own sync is mounted (it does the same, on its own timer), not for a board
 * whose stills or short are another Cast's, and never makes a short (that is still the board's
 * first edit on Short).
 */
import { dismissSystemTrayMessage, pushSystemTrayMessage } from '../app/system-tray-messages';
import { loadCharacters } from '../character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '../settings/cache';
import { dayShortFingerprint } from './day-as-short';
import { parkedMoments, withParkedEditsWaiting } from './parked-moments';
import { normalizeSavedScenes, settleWorking } from './scenes';
import { saveDayAsShort, type DayShortLink } from './scene-links';
import { loadSceneScriptStore } from './scene-script-store-client';
import { shortCardsOfRemovedScenes } from './short-cards-removed';
import { isShortPageSyncing } from './short-page-syncing';

/**
 * Its short is here (the scripts arrive from their own store after the page on a browser that
 * never opened Castcut). Written before it is, saveDayAsShort finds no linked script and makes a
 * second short of the same moments — so a board waits for its short (ShortScriptWatcher runs
 * again when the scripts change).
 */
function shortIsHere(link: DayShortLink, castId: string): boolean {
  return Boolean(linkedShort(link, castId));
}

function linkedShort(link: DayShortLink, castId: string) {
  return loadSceneScriptStore().scripts.find(
    script => script.id === link.scriptId && script.castId === castId
  );
}

export type BoardWriteThrough =
  | {
      wrote: false;
      why:
        'short open' | 'no link' | 'in step' | 'another cast' | 'short not here' | 'failed before';
    }
  | { wrote: true; scriptId: string }
  | { wrote: false; why: 'error'; error: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Each Cast's Short whose last try failed: how it stood after that, why, and its notice. */
const failedShorts = new Map<string, { stood: string; error: string; notice: string | null }>();

/** A Cast's linked boards as stored: the open one, a put-away one. */
function boardsOf(castId: string) {
  const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const parked = day.parkedDays?.[castId];
  return [day, ...(parked ? [{ ...DEFAULT_DAY_TOOL_CACHE, ...parked }] : [])]
    .filter(board => board.shortLink?.castId?.trim() === castId)
    .map(board => ({
      link: board.shortLink!,
      print: dayShortFingerprint({ ...board, stillsCharacterId: castId }),
    }));
}

const UNREADABLE = 'unreadable';

/** Everything a try to write this Cast's Short goes by. Never throws: it is asked after a failure. */
function howItStands(castId: string): string {
  try {
    return standsAs(castId);
  } catch {
    return UNREADABLE;
  }
}

function standsAs(castId: string): string {
  const boards = boardsOf(castId);
  const ids = new Set(boards.map(board => board.link.scriptId));
  return JSON.stringify([
    boards,
    loadSceneScriptStore().scripts.flatMap(({ id, updatedAt }) =>
      ids.has(id) ? [[id, updatedAt]] : []
    ),
    (loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? []).filter(
      // (An empty entry breaks every Short's saving: gone, it is worth a try.)
      scene => !scene || ids.has(scene.fromScript?.scriptId ?? '')
    ),
  ]);
}

/**
 * Not again after a failed try until its board, link, script or Shots changed (or the page is
 * loaded anew): a try's own saves start the next one, and each sent the script with a new time,
 * over what other browsers wrote.
 */
export function mayTryShort(castId: string): boolean {
  const failed = failedShorts.get(castId);
  return !failed || failed.stood !== howItStands(castId);
}

/** A try failed: remembered as things stand after it, and said once, until it is saved. */
export function shortTryFailed(castId: string, thrown: unknown): void {
  const error = errorText(thrown);
  // An empty board: nothing is waiting to be saved.
  if (/^Nothing to make/.test(error)) return forgetShort(castId);
  const was = failedShorts.get(castId);
  const stood = howItStands(castId);
  // Not a save that failed, but what is stored: it fails the same way every time.
  const damaged = stood === UNREADABLE || thrown instanceof TypeError;
  let notice = was?.notice ?? null;
  if (was?.error !== error) {
    if (notice) dismissSystemTrayMessage(notice);
    const name = loadCharacters()
      .find(member => member.id === castId)
      ?.name?.trim();
    const whose = name ? `${name}'s ` : '';
    // No link: one to Short does nothing for a Short open with another Cast.
    notice = pushSystemTrayMessage({
      text: damaged
        ? `${whose || 'A '}Short could not be saved into its script: something saved can't be read. Your changes are still on its cards. (${error})`
        : `${whose || 'A '}Short could not be saved into its script. Your changes are still on its cards. Open ${whose}Short to try again. (${error})`,
      tone: 'danger',
      ttlMs: 0,
      always: true,
    });
  }
  failedShorts.set(castId, { stood, error, notice });
}

function forgetShort(castId: string): void {
  const notice = failedShorts.get(castId)?.notice;
  if (notice) dismissSystemTrayMessage(notice);
  failedShorts.delete(castId);
}

/** Saved since, here or by Short itself (or its board is gone): forgotten, its notice too. */
function forgetSavedShorts(): void {
  for (const castId of [...failedShorts.keys()]) {
    try {
      if (boardsOf(castId).some(({ link, print }) => print !== link.fingerprint)) continue;
    } catch {
      continue;
    }
    forgetShort(castId);
  }
}

/**
 * Each parked board (another Cast's Short, parked while this one is on the board: cast-park.ts)
 * into its short, when it is ahead of it — as the board on screen is. Only the board on screen
 * used to be written, so whether a parked Cast's short caught up depended on which page made it
 * the board first (a real install, 2026-12-04: the same cut opened two ways showed two pictures).
 */
export function writeParkedBoardsIntoShorts(): BoardWriteThrough[] {
  const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const parked = day.parkedDays ?? {};
  const out: BoardWriteThrough[] = [];
  for (const [castId, board] of Object.entries(parked)) {
    const link = board?.shortLink;
    if (!link?.scriptId || link.castId?.trim() !== castId) {
      out.push({ wrote: false, why: 'no link' });
      continue;
    }
    // As Short sees it: this Cast's board, its own stills.
    const asBoard = { ...DEFAULT_DAY_TOOL_CACHE, ...board, stillsCharacterId: castId };
    if (dayShortFingerprint(asBoard) === link.fingerprint) {
      out.push({ wrote: false, why: 'in step' });
      continue;
    }
    const script = linkedShort(link, castId);
    if (!script) {
      out.push({ wrote: false, why: 'short not here' });
      continue;
    }
    if (!mayTryShort(castId)) {
      out.push({ wrote: false, why: 'failed before' });
      continue;
    }
    try {
      // A parked short's board is kept slim (its moments are its short's: slimDayBoard), and an
      // edit made on it since — a still, the mood — is what is ahead: its moments come from the
      // short, its own stills and mood stay, as the board on screen would have them.
      // What was edited on it since is its own (parked-moments.ts); a moment whose scene was removed
      // on Script isn't written back.
      // The open Shot as its page has it: an edit not on the Shot yet counts too.
      const sceneCache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const scenes = normalizeSavedScenes(settleWorking(sceneCache).scenes ?? sceneCache.scenes);
      const removed = shortCardsOfRemovedScenes({ day: asBoard, script, scenes, castId });
      const { slots, waiting, keepTakes } = parkedMoments({
        board: asBoard,
        putAwayAt: board.at,
        scenes,
        link,
        script,
        removed,
      });
      const whole = { ...asBoard, slots, stills: removed?.stills ?? asBoard.stills };
      const leadName = loadCharacters().find(member => member.id === castId)?.name ?? '';
      const result = saveDayAsShort({
        day: whole,
        castId,
        leadName,
        link,
        keepTakes,
        waiting: waiting.map(slot => slot.id),
      });
      if ('error' in result) {
        shortTryFailed(castId, result.error);
        out.push({ wrote: false, why: 'error', error: result.error });
        continue;
      }
      if (waiting.length) {
        const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
        const saved = normalizeSavedScenes(cache.scenes);
        const next = withParkedEditsWaiting({ board: asBoard, scenes: saved, link, waiting });
        saveToolSettings('scene', { ...cache, scenes: next });
      }
      // Kept whole with its new link at once, so the next pass finds it in step. Read again: saving
      // the short may have touched the Day's settings meanwhile.
      const now = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).parkedDays ?? {};
      if (now[castId]) {
        const kept = {
          ...now[castId],
          slots,
          ...(result.stills ? { stills: result.stills.stills } : {}),
          shortLink: result.link,
        };
        saveToolSettings('day', { parkedDays: { ...now, [castId]: kept } });
      }
      out.push({ wrote: true, scriptId: result.scriptId });
    } catch (error) {
      // The Casts after it are written all the same; the next change to it tries this one again.
      shortTryFailed(castId, error);
      out.push({ wrote: false, why: 'error', error: errorText(error) });
    }
  }
  forgetSavedShorts();
  return out;
}

/** The stored board into its short, when it is ahead of it. */
export function writeBoardIntoShort(): BoardWriteThrough {
  forgetSavedShorts();
  if (isShortPageSyncing()) return { wrote: false, why: 'short open' };
  const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const link = day.shortLink;
  const castId = link?.castId?.trim() ?? '';
  if (!link?.scriptId || !castId) return { wrote: false, why: 'no link' };
  // The board's stills are another Cast's (the board was swapped): its link isn't theirs.
  const owner = day.stillsCharacterId?.trim();
  if (owner && owner !== castId) return { wrote: false, why: 'another cast' };
  // Nor is its short, when another Cast is open, or none: an earlier release left the last Cast's
  // link on the board of one without a Short, and what was typed there went into their script.
  if (castId !== loadSettingsCache().shared.activeCharacterId?.trim())
    return { wrote: false, why: 'another cast' };
  if (dayShortFingerprint(day) === link.fingerprint) return { wrote: false, why: 'in step' };
  if (!shortIsHere(link, castId)) return { wrote: false, why: 'short not here' };
  if (!mayTryShort(castId)) return { wrote: false, why: 'failed before' };
  const leadName = loadCharacters().find(member => member.id === castId)?.name ?? '';
  try {
    const result = saveDayAsShort({ day, castId, leadName, link });
    if ('error' in result) {
      shortTryFailed(castId, result.error);
      return { wrote: false, why: 'error', error: result.error };
    }
    saveToolSettings('day', { ...result.stills, shortLink: result.link });
    forgetSavedShorts();
    return { wrote: true, scriptId: result.scriptId };
  } catch (error) {
    // The put-away Shorts are written all the same.
    shortTryFailed(castId, error);
    return { wrote: false, why: 'error', error: errorText(error) };
  }
}
