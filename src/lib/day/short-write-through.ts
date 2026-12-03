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
import { DEFAULT_DAY_TOOL_CACHE } from '../play/settings';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { dayShortFingerprint } from './day-as-short';
import { saveDayAsShort } from './scene-links';

let shortPagesSyncing = 0;

/** Short's own sync is on this page (from mount to unmount): this leaves the board to it. */
export function shortPageSyncing(): () => void {
  shortPagesSyncing += 1;
  return () => {
    shortPagesSyncing = Math.max(0, shortPagesSyncing - 1);
  };
}

export type BoardWriteThrough =
  | { wrote: false; why: 'short open' | 'no link' | 'in step' | 'another cast' }
  | { wrote: true; scriptId: string }
  | { wrote: false; why: 'error'; error: string };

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
  const leadName = loadCharacters().find(member => member.id === castId)?.name ?? '';
  const result = saveDayAsShort({ day, castId, leadName, link });
  if ('error' in result) return { wrote: false, why: 'error', error: result.error };
  saveToolSettings('day', { shortLink: result.link });
  return { wrote: true, scriptId: result.scriptId };
}
