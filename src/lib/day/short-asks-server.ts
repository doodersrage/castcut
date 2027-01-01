/**
 * The app writes a Short into its script by itself only once the server's copy of that script was
 * asked for (#729): this browser's may be older (it is read once per page load), and written with a
 * new time it went over what another browser wrote. A newer one is merged in first, and what the
 * Short changed is written into that, in the same go. No answer: nothing is written, the words stay
 * on the cards, and it is asked again (ShortScriptWatcher, and Short itself while it is open).
 */
import {
  dismissSystemTrayMessage,
  getSystemTrayMessages,
  pushSystemTrayMessage,
} from '../app/system-tray-messages';
import { loadCharacters } from '../character/os';
import { tellSettingsRead } from '../settings/read-again';
import {
  askServerForScript,
  shortWrittenAt,
  type ServerScriptAnswer,
} from './scene-script-store-client';
import {
  shortsAhead,
  writeBoardIntoShort,
  writeParkedBoardsIntoShorts,
} from './short-write-through';

/** A Short that waits this long is said to. */
const SAY_AFTER_MS = 60_000;
/** How long cards wait for the newer script they went into, when nothing else is in the way. */
const NEWER_SCRIPT_MS = 60_000;

type Why = Exclude<ServerScriptAnswer, 'ready'>;
const REASON: Record<Why, string> = {
  'not read': "the server's copy of it can't be read right now",
  'tab not read': "what another tab saved can't be read right now",
  'older than its cards': "a newer script than the one here hasn't come from another tab",
  'changed in both': 'its script was changed here and in another browser',
};

/** The Casts whose Short waits: why now, and its notice once said. */
type Waiting = { why: Why; timer: number; notice: string | null };
const waiting = new Map<string, Waiting>();

/** The Shorts whose cards went into a newer script than there is: of what time, and waited out? */
type Newer = { writtenAt: number; timer: number; over: boolean };
const newer = new Map<string, Newer>();

/** Counted only while that stays the answer, for the same script of the same time. */
function countNewer(scriptId: string, answer: ServerScriptAnswer): void {
  const entry = newer.get(scriptId);
  const writtenAt = answer === 'older than its cards' ? shortWrittenAt(scriptId) : null;
  if (entry && entry.writtenAt === writtenAt) return;
  window.clearTimeout(entry?.timer);
  newer.delete(scriptId);
  if (writtenAt === null) return;
  const begun: Newer = { writtenAt, timer: 0, over: false };
  begun.timer = window.setTimeout(() => void (begun.over = true), NEWER_SCRIPT_MS);
  newer.set(scriptId, begun);
}

function say(castId: string, entry: Waiting): void {
  const name = loadCharacters()
    .find(member => member.id === castId)
    ?.name?.trim();
  entry.notice = pushSystemTrayMessage({
    text: `${name ? `${name}'s` : 'A'} Short isn't in its script yet: ${REASON[entry.why]}. Your changes are on its cards.`,
    tone: 'warning',
    ttlMs: 0,
    always: true,
  });
}

/** Said after its time, but not while it only waits for a newer script: that ends by itself. */
function sayInTime(castId: string, entry: Waiting): void {
  entry.timer = window.setTimeout(() => {
    if (entry.why === 'older than its cards') sayInTime(castId, entry);
    else say(castId, entry);
  }, SAY_AFTER_MS);
}

/** The minute counts from when the waiting began, whatever the reason is by then. */
function waits(castId: string, why: Why): void {
  const entry = waiting.get(castId);
  if (!entry) {
    const begun: Waiting = { why, timer: 0, notice: null };
    sayInTime(castId, begun);
    waiting.set(castId, begun);
  } else if (entry.why !== why) {
    entry.why = why;
    const shown = entry.notice;
    // Still there (not closed by hand): with the new reason.
    if (!shown || !getSystemTrayMessages().some(({ id }) => id === shown)) return;
    say(castId, entry);
    dismissSystemTrayMessage(shown);
  }
}

function waitsNoLonger(castId: string): void {
  const entry = waiting.get(castId);
  if (!entry) return;
  window.clearTimeout(entry.timer);
  if (entry.notice) dismissSystemTrayMessage(entry.notice);
  waiting.delete(castId);
}

type LinkedShort = { castId: string; scriptId: string };

/**
 * This Short's script asked for, then `write` in the same go: nothing comes in between. False when
 * it has to wait. `write` says whether it saved.
 */
export async function askThenWrite(short: LinkedShort, write: () => boolean): Promise<boolean> {
  const waited = newer.get(short.scriptId);
  const answer = await askServerForScript(short.scriptId, waited?.over ? waited.writtenAt : 0);
  countNewer(short.scriptId, answer);
  if (answer === 'ready') waitsNoLonger(short.castId);
  else waits(short.castId, answer);
  // A Short written has told the page. Told each time, the watcher would ask again and again.
  tellSettingsRead(answer === 'ready' && write());
  return answer === 'ready';
}

async function askAndWrite(): Promise<void> {
  const ahead = shortsAhead();
  for (const castId of [...waiting.keys()]) {
    if (!ahead.some(short => short.castId === castId)) waitsNoLonger(castId);
  }
  await Promise.all(
    ahead.map(async short => {
      // (Short itself writes the board while it is open.)
      if (short.board === 'on Short') return;
      // Everything is read again there: put on the board or linked anew meanwhile, it is left.
      await askThenWrite(short, () =>
        (short.board === 'open'
          ? [writeBoardIntoShort(short)]
          : writeParkedBoardsIntoShorts(short)
        ).some(board => board.wrote)
      );
    })
  );
}

let round: Promise<void> | null = null;
let again = false;

/** Does a Short wait for the server now, one here or the one Short has open? */
export const shortsWait = (): boolean => waiting.size > 0;

/** Every Short ahead of its script, one round at a time. */
export function writeShortsOnceAsked(): Promise<void> {
  again = true;
  round ??= (async () => {
    try {
      while (again) {
        again = false;
        await askAndWrite();
      }
    } finally {
      round = null;
    }
  })();
  return round;
}
