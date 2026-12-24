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
 * whose stills are another Cast's, and never makes a short (that is still the board's first edit
 * on Short).
 */
import { loadCharacters } from '../character/os';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
} from '../play/settings';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { dayMomentsFromShort, dayShortFingerprint } from './day-as-short';
import { isSlimSlot } from './day-board-merge';
import { normalizeDaySlots, type DaySlot } from './planner';
import { normalizeSavedScenes } from './scenes';
import { saveDayAsShort, type DayShortLink } from './scene-links';
import { loadSceneScriptStore } from './scene-script-store-client';

/**
 * Its short is here (the scripts arrive from their own store after the page on a browser that
 * never opened Castcut). Written before it is, saveDayAsShort finds no linked script and makes a
 * second short of the same moments — so a board waits for its short (ShortScriptWatcher runs
 * again when the scripts change).
 */
function shortIsHere(link: DayShortLink, castId: string): boolean {
  return loadSceneScriptStore().scripts.some(
    script => script.id === link.scriptId && script.castId === castId
  );
}

let shortPagesSyncing = 0;

/** Short's own sync is on this page (from mount to unmount): this leaves the board to it. */
export function shortPageSyncing(): () => void {
  shortPagesSyncing += 1;
  return () => {
    shortPagesSyncing = Math.max(0, shortPagesSyncing - 1);
  };
}

export type BoardWriteThrough =
  | {
      wrote: false;
      why:
        | 'short open'
        | 'no link'
        | 'in step'
        | 'another cast'
        | 'short not here'
        | 'edit not told apart';
    }
  | { wrote: true; scriptId: string }
  | { wrote: false; why: 'error'; error: string };

/** The moments as they last matched the short: the link's fingerprint is them, then the mood. */
function momentsInStep(link: DayShortLink): DaySlot[] | null {
  try {
    const read = JSON.parse(link.fingerprint.slice(0, link.fingerprint.lastIndexOf(']') + 1));
    return (read as [DaySlot, string][]).map(([slot]) => slot);
  } catch {
    return null;
  }
}

/**
 * A parked board's moments to write: one edited on it since it last matched its short is its own
 * (the last words typed before another Cast was opened), any other is as the short's Scenes hold
 * it. Null when a moment differs from its Scene and what it was is unknown: whose edit, unclear.
 */
function parkedMoments(
  board: DayToolCache,
  held: readonly DaySlot[],
  inStep: readonly DaySlot[] | null
): DaySlot[] | null {
  const slim = new Set((board.slots ?? []).filter(isSlimSlot).map(slot => slot.id));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let unclear = false;
  const own = normalizeDaySlots(board.slots, board.dayLength);
  const moments = held.map(scene => {
    const slot = own.find(entry => entry.id === scene.id);
    if (!slot || slim.has(slot.id) || same(slot, scene)) return scene;
    const was = inStep?.find(entry => entry.id === slot.id);
    if (!inStep || isSlimSlot(was)) unclear = true;
    return same(slot, was) ? scene : slot;
  });
  return unclear ? null : moments;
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
  const written: Record<string, { link: DayShortLink; slots: DayToolCache['slots'] }> = {};
  const scenes = normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes);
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
    if (!shortIsHere(link, castId)) {
      out.push({ wrote: false, why: 'short not here' });
      continue;
    }
    // A parked short's board is kept slim (its moments are its short's: slimDayBoard), and an
    // edit made on it since — a still, the mood — is what is ahead: its moments come from the
    // short, its own stills and mood stay, as the board on screen would have them. A moment
    // edited on it keeps its words; changed on its Scene too, it waits there to be chosen.
    const held = dayMomentsFromShort(asBoard, scenes, link);
    const before = momentsInStep(link);
    const moments = held ? parkedMoments(asBoard, held, before) : asBoard.slots;
    if (moments === null) {
      out.push({ wrote: false, why: 'edit not told apart' });
      continue;
    }
    const whole = { ...asBoard, slots: moments };
    const inStep = before ? { ...asBoard, slots: before } : null;
    const leadName = loadCharacters().find(member => member.id === castId)?.name ?? '';
    const result = saveDayAsShort({ day: whole, castId, leadName, link, inStep });
    if ('error' in result) {
      out.push({ wrote: false, why: 'error', error: result.error });
      continue;
    }
    written[castId] = { link: result.link, slots: whole.slots };
    out.push({ wrote: true, scriptId: result.scriptId });
  }
  if (Object.keys(written).length) {
    // Read again: saving the shorts may have touched the Day's settings meanwhile.
    const now = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).parkedDays ?? {};
    saveToolSettings('day', {
      parkedDays: Object.fromEntries(
        Object.entries(now).map(([castId, board]) => [
          castId,
          // Kept whole with its new link, so the next pass finds it in step.
          written[castId]
            ? { ...board, slots: written[castId].slots, shortLink: written[castId].link }
            : board,
        ])
      ),
    });
  }
  return out;
}

/** The stored board into its short, when it is ahead of it. */
export function writeBoardIntoShort(): BoardWriteThrough {
  if (shortPagesSyncing > 0) return { wrote: false, why: 'short open' };
  const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const link = day.shortLink;
  const castId = link?.castId?.trim() ?? '';
  if (!link?.scriptId || !castId) return { wrote: false, why: 'no link' };
  // The board's stills are another Cast's (the board was swapped): its link isn't theirs.
  const owner = day.stillsCharacterId?.trim();
  if (owner && owner !== castId) return { wrote: false, why: 'another cast' };
  if (dayShortFingerprint(day) === link.fingerprint) return { wrote: false, why: 'in step' };
  if (!shortIsHere(link, castId)) return { wrote: false, why: 'short not here' };
  const leadName = loadCharacters().find(member => member.id === castId)?.name ?? '';
  const result = saveDayAsShort({ day, castId, leadName, link });
  if ('error' in result) return { wrote: false, why: 'error', error: result.error };
  saveToolSettings('day', { shortLink: result.link });
  return { wrote: true, scriptId: result.scriptId };
}
