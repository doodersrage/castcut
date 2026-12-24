import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { getCharacter } from '@/lib/character/os';
// The stored Short is read whole through it.
import '@/lib/day/day-board-store';
import {
  normalizeDaySlots,
  upsertDaySlotStill,
  type DaySlot,
  type DaySlotStill,
} from '@/lib/day/planner';
import { DEFAULT_DAY_TOOL_CACHE, type DayToolCache } from '@/lib/play/settings';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { isBrowserStorageReady } from '@/lib/storage/browser-storage';

type Page = {
  /** Short's settings, or Shot's. */
  tool: 'day' | 'scene';
  castId: string | undefined;
  /** Whose mark its stills have. */
  mark: string | undefined;
  slots: DaySlot[];
  stillsRef: RefObject<DaySlotStill[]>;
  update: (patch: Pick<DayToolCache, 'stills' | 'stillsCharacterId'>) => void;
};
/** The moment's new part, or null when what it was made for isn't there any more. */
type Change = (
  still: DaySlotStill | undefined,
  slot: DaySlot
) => Omit<DaySlotStill, 'slotId'> | null;
const WHY = {
  gone: "isn't open any more",
  changed: 'has changed since',
  unreadable: "couldn't be updated just now",
};
export type NotKept = keyof typeof WHY;

/**
 * Keeps a narration line or a widened still on the Short it was made for: another Cast's, or a
 * new one, can be open by the time it is done, and the page can be gone. Gives the function for
 * one job, to be taken when it starts; that one's answer is why it isn't on its Short, or null.
 */
export function useKeepOnOwnShort(page: Page) {
  const latest = useRef<Page | null>(null);
  useEffect(() => {
    latest.current = page;
  });
  useEffect(() => () => void (latest.current = null), []);
  const { tool } = page;
  const castId = page.castId?.trim() ?? '';
  const mark = page.mark?.trim() ?? '';
  return useCallback(
    (slotId: DaySlot['id'], change: Change): NotKept | null => {
      const { shared, tools } = loadSettingsCache();
      // (Not the page's copy instead: it would be saved over a Short that can't be seen.)
      if (!isBrowserStorageReady() || !tools[tool]) return 'unreadable';
      const open = latest.current;
      const stored = open ? null : loadToolSettings(tool, DEFAULT_DAY_TOOL_CACHE);
      const casts = [shared.activeCharacterId, open ? open.castId : castId];
      const owner = (open ? open.mark : stored?.stillsCharacterId)?.trim() ?? '';
      if (casts.some(id => (id?.trim() ?? '') !== castId)) return 'gone';
      if (owner && owner !== mark && owner !== castId) return 'gone';
      const slots = open ? open.slots : normalizeDaySlots(stored?.slots, stored?.dayLength);
      const slot = slots.find(entry => entry.id === slotId);
      const stills = (open ? open.stillsRef.current : stored?.stills) ?? [];
      const made =
        slot &&
        change(
          stills.find(still => still.slotId === slotId),
          slot
        );
      if (!made) return 'changed';
      const next = upsertDaySlotStill(stills, { ...made, slotId });
      const patch = { stills: next, stillsCharacterId: owner || castId || undefined };
      if (open) {
        open.stillsRef.current = next;
        open.update(patch);
      } else saveToolSettings(tool, patch as DayToolCache);
      return null;
    },
    [castId, mark, tool]
  );
}

/**
 * Says which narration isn't on its Short, once its film is made (`inFilm`) or without one. Each
 * line is said once: the list is emptied.
 */
export function sayNarrationNotKept(
  castId: string | undefined,
  unsaid: Array<{ label: string; why: NotKept }>,
  inFilm: boolean,
  board: 'Short' | 'Shot' = 'Short'
): void {
  const lines = unsaid.splice(0);
  const [first] = lines;
  if (!first) return;
  const name = getCharacter(castId ?? '')?.name?.trim();
  const short = `${name || 'This Cast'}'s ${board}`;
  const why = lines.every(line => line.why === first.why)
    ? WHY[first.why]
    : "couldn't take them all";
  const what =
    lines.length === 1
      ? `the narration for ${first.label} ${inFilm ? 'is only in the film' : "wasn't kept"}`
      : inFilm
        ? `of ${lines.length} results, all are only in the film`
        : `none of the ${lines.length} results was kept`;
  pushSystemTrayMessage({ text: `${short} ${why}, so ${what}.`, tone: 'info', always: true });
}
