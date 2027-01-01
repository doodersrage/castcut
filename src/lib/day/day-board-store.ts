/**
 * The Short's board as stored (Step 5f part 3b, 2026-11-10): slim — each moment its short's
 * Scene holds kept as its id and what a Scene doesn't hold (slimDayBoard) — and read back whole
 * (dayBoardFromShort). Registered with the settings cache, so every loadToolSettings('day') and
 * saveToolSettings('day', …) goes through it: whatever reads the board gets it whole, and
 * whatever writes it changes the whole board, stored slim only when it reads back the same.
 * 3.13 and on read a slim copy (its reader shipped there): the release to roll back to is 3.15.2.
 */
import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { loadSettingsCache, loadToolSettings, registerToolStoreCodec } from '../settings/cache';
import {
  isStoredSlim,
  putAwayWhole,
  storedDayBoard,
  takeStillsRead,
  wholeDayBoard,
} from './day-board-whole';
// Registers the sync merge's keeper of a card whose Scene was deleted on another device.
import './day-board-merge';
import type { DaySlotStill } from './planner';
import { normalizeSavedScenes, type SavedScene } from './scenes';

export { storedDayBoard, wholeDayBoard };

/**
 * The board's stills as stored, not filled from its short (a card's still stored as its take
 * read as that take): what the board itself keeps — the board's stills pull writes a kept take
 * in when this lacks it, so it stays the board's once the Scene unkeeps it.
 */
export function storedDayStills(): DaySlotStill[] {
  const stored = loadSettingsCache().tools.day;
  if (!stored || !Array.isArray(stored.stills)) return [];
  if (!stored.shortLink?.scriptId || !stored.shortLink.castId) return stored.stills;
  return takeStillsRead(stored, savedScenes()).stills ?? [];
}

function savedScenes(): SavedScene[] {
  return normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes);
}

// Read on every load: the last one kept while the stored board and the Scenes are the same.
let last: { stored: unknown; scenes: unknown; whole: unknown } | null = null;

registerToolStoreCodec('day', {
  fromStore: stored => {
    const linked = Boolean(stored?.shortLink?.scriptId);
    const slimAway = Object.values(stored?.parkedDays ?? {}).some(isStoredSlim);
    if (!stored || (!linked && !slimAway)) return stored;
    const scenesStored = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes;
    if (last && last.stored === stored && last.scenes === scenesStored) {
      return last.whole as typeof stored;
    }
    const scenes = normalizeSavedScenes(scenesStored);
    const board = linked ? wholeDayBoard(stored, scenes) : stored;
    // The other browser's open board, put away by the server as it was stored there.
    const whole = slimAway
      ? { ...board, parkedDays: putAwayWhole(stored.parkedDays!, scenes) }
      : board;
    last = { stored, scenes: scenesStored, whole };
    return whole;
  },
  toStore: settings => storedDayBoard(settings, savedScenes()),
});
