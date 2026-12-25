/**
 * Shorts when a start takes the server's settings (called by storage/merge.ts). Short saves its
 * whole day for any change, so a page open before the server's answer has saved an almost empty
 * one: taken over the server's, it lost every Short there. The server's day is the base, and what
 * was made on this page meanwhile is put beside it.
 */
import {
  dismissSystemTrayMessage,
  getSystemTrayMessages,
  pushSystemTrayMessage,
} from '../app/system-tray-messages';
import { getCharacter } from '../character/os';
import { scrubPlayToolCachesOnCastChange } from '../play/cast-change';
import { DEFAULT_DAY_TOOL_CACHE, type DayToolCache } from '../play/settings';
import { registerStartJoin, type SettingsSide, type StartJoin } from '../storage/merge';
import { PARKED_FIELDS, type ParkedDay } from './cast-park';
import { wholeDayBoard } from './day-board-store';
import { MOMENT_TEXTS, OTHER_COPY } from './episode-snapshot';
import { daySlotDefaultLabel, normalizeDaySlots, normalizeDaySlotStills } from './planner';
import { normalizeSavedScenes, type SavedScene } from './scenes';

type Day = Partial<DayToolCache>;

/** What a moment has without anyone making it. */
const EMPTY_SLOT_KEYS = ['id', 'label', 'timeOfDay', 'wardrobeAuto', 'sceneHintsDay'];

/** What was made in a Short (read whole). Empty moments, defaults and `shortLinkedFor` are not. */
function madeIn(day: Day): unknown[] {
  const slots = normalizeDaySlots(day.slots, day.dayLength).filter(
    ({ wardrobeId, ...slot }) =>
      (wardrobeId && !slot.wardrobeAuto) ||
      ![slot.id, slot.timeOfDay ?? slot.id].map(daySlotDefaultLabel).includes(slot.label) ||
      Object.entries(slot).some(([key, value]) => value && !EMPTY_SLOT_KEYS.includes(key))
  );
  const stills = normalizeDaySlotStills(day.stills).filter(
    still => Object.values(still).filter(Boolean).length > 1
  );
  const rest = [day.shortLink?.scriptId, day.dayEvent, day.dayThread];
  return [...slots, ...stills, ...rest.filter(Boolean)];
}

/** A side's Shorts by Cast as stored, the board's first, each with what was made in it. */
function shortsOf({ shared, tools }: SettingsSide, openCast: string, scenes: SavedScene[]) {
  const day: Day = tools?.day ?? {};
  const owner = day.stillsCharacterId?.trim() || shared?.activeCharacterId?.trim() || openCast;
  const board: Day = Object.fromEntries(PARKED_FIELDS.map(field => [field, day[field]]));
  // Another Cast's link isn't this Short's (cast-park.ts).
  if (board.shortLink?.castId !== owner) delete board.shortLink;
  const shorts = new Map<string, { short: Day; made: string }>();
  for (const [cast, short] of [[owner, board] as const, ...Object.entries(day.parkedDays ?? {})]) {
    const made = madeIn(wholeDayBoard(short, scenes));
    if (made.length && !shorts.has(cast)) shorts.set(cast, { short, made: JSON.stringify(made) });
  }
  return { day, owner, board, shorts };
}

const joinShorts: StartJoin = ({ shared, tools = {} }, sides, onlyFirst) => {
  const openCast = shared?.activeCharacterId?.trim() ?? '';
  const scenes = normalizeSavedScenes(tools.scene?.scenes);
  if (!sides.server.tools?.day) return tools;
  if (onlyFirst && shortsOf(sides.before, openCast, scenes).shorts.size) return tools;
  // After an earlier start on this page, what is here was made from the server's copy of then.
  const before = shortsOf(sides.last ?? sides.before, openCast, scenes);
  const page = shortsOf(sides.page, openCast, scenes);
  const server = shortsOf(sides.server, openCast, scenes);
  // Put away: as stored, but a board that leaves the page is read whole, as on any change of Cast.
  const away = (short: Day) => ({ at: Date.now(), ...wholeDayBoard(short, scenes) }) as ParkedDay;
  const parked = { ...server.day.parkedDays };
  const open = server.shorts.get(server.owner);
  if (open && server.owner !== openCast) parked[server.owner] = away(open.short);
  let board = server.shorts.get(openCast)?.short;
  let aside = server.day.setAsideDay ?? page.day.setAsideDay;
  /** The server's Short for this Cast is the one kept aside in `day`. */
  const keptIn = (kept: DayToolCache['setAsideDay'], cast: string) =>
    kept?.castId === cast &&
    JSON.stringify(madeIn(wholeDayBoard(kept, scenes))) === server.shorts.get(cast)?.made;
  // The server's is as this browser had it: what is here now was made from it. Not when an earlier
  // start kept it aside for one made here, and it wouldn't be aside any more.
  const builtOn = (cast: string) =>
    before.shorts.has(cast) &&
    before.shorts.get(cast)!.made === server.shorts.get(cast)?.made &&
    (keptIn(aside, cast) || !keptIn(page.day.setAsideDay, cast));
  for (const [cast, mine] of page.shorts) {
    const theirs = server.shorts.get(cast);
    if (theirs?.made === mine.made && !(cast === openCast && builtOn(cast))) continue;
    // Not changed here since that earlier start, but on the server: the server's.
    if (theirs && !builtOn(cast) && sides.last && before.shorts.get(cast)?.made === mine.made)
      continue;
    if (theirs && !builtOn(cast) && !keptIn(aside, cast)) {
      if (aside) {
        sayWords(cast, wholeDayBoard(mine.short, scenes));
        continue;
      }
      aside = { ...away(theirs.short), castId: cast, reason: OTHER_COPY, ownLink: true };
    }
    if (cast === openCast) board = mine.short;
    else parked[cast] = mine.short === page.board ? away(mine.short) : (mine.short as ParkedDay);
  }
  delete parked[openCast];
  // Nothing made here for the open Cast: the server's, unless it was emptied here.
  const bare = page.owner === openCast && !page.shorts.has(openCast);
  // Not after an earlier start: this browser's data may have been cleared since.
  if (bare && !sides.last && builtOn(openCast)) board = page.board;
  board ??= server.owner === openCast ? server.board : bare ? page.board : {};
  // Another Cast's pictures go as on any change of Cast.
  const base =
    server.owner === openCast
      ? server.day
      : scrubPlayToolCachesOnCastChange({ day: server.day }, server.owner, openCast).day;
  // Settings changed here. A default the page saved counts only over a stored value.
  const [had, defaults, now] = [before.day, DEFAULT_DAY_TOOL_CACHE, tools.day] as Day[];
  const differs = (value: unknown, from: unknown) => JSON.stringify(value) !== JSON.stringify(from);
  const changed = (Object.keys(page.day) as (keyof Day)[]).filter(key => {
    const edited = differs(page.day[key], had![key]);
    return differs(page.day[key], defaults![key])
      ? edited || onlyFirst
      : edited && had![key] !== undefined;
  });
  const linked = [server, page].flatMap(({ day }) => day.shortLinkedFor ?? []);
  const day = {
    ...base,
    ...Object.fromEntries(changed.map(key => [key, now![key]])),
    ...Object.fromEntries(PARKED_FIELDS.map(field => [field, board[field]])),
    parkedDays: Object.keys(parked).length ? parked : undefined,
    setAsideDay: aside,
    shortLinkedFor: [...new Set(linked)],
    stillsCharacterId: board.stills?.length ? openCast : undefined,
  } as DayToolCache;
  return { ...tools, day };
};

let arrived = false;
/** The last start put another board on the page than the one it had. */
export const boardArrived = (): boolean => arrived;

registerStartJoin((merged, sides, onlyFirst) => {
  // Another tool's late save: Short's settings aren't in it.
  const { day } = sides.server.tools ?? {};
  if (day && day === sides.page.tools?.day) return merged.tools;
  const tools = joinShorts(merged, sides, onlyFirst);
  arrived = JSON.stringify(tools?.day?.slots) !== JSON.stringify(sides.page.tools?.day?.slots);
  return tools;
});

/** The notices {@link sayWords} left: one for a Cast, unless a later one lacks some of its words. */
let said: Array<{ id: string | null; cast: string; lines: string[] }> = [];
/** All of `lines` are in `all` (a line typed on holds what it was). */
const holds = (all: string[], lines: string[]) =>
  lines.every(line => all.some(other => other.includes(line)));

/** A Short made here that found no room beside the server's: its words, until they are taken. */
function sayWords(cast: string, day: Day, whole = false) {
  const lines = (day.slots ?? []).flatMap(slot => MOMENT_TEXTS.flatMap(text => slot[text] || []));
  const words = lines.join('\n');
  const open = getSystemTrayMessages().map(({ id }) => id);
  said = said.filter(({ id }) => id && open.includes(id));
  const mine = said.filter(notice => notice.cast === cast);
  if (!whole && mine.some(notice => holds(notice.lines, lines))) return;
  for (const { id, lines: old } of mine) if (id && holds(lines, old)) dismissSystemTrayMessage(id);
  const shown = whole || words.length <= 80 ? words : `${words.slice(0, 80)}…`;
  const name = getCharacter(cast)?.name || 'this Cast';
  const start = 'Your saved shorts have loaded, and there was no room for the one you';
  const copy = async () => navigator.clipboard.writeText(words);
  const id = pushSystemTrayMessage({
    text: words
      ? `${start} wrote here before that for ${name}. Copy its words to keep them: “${shown}”`
      : `${start} made here before that for ${name}. It was without words, and couldn't be kept.`,
    tone: 'warning',
    ttlMs: 0,
    always: true,
    buttons: words
      ? [{ label: 'Copy', onClick: () => void copy().catch(() => sayWords(cast, day, true)) }]
      : [],
  });
  said.push({ id, cast, lines });
}
