/**
 * Whether the Cast's Short (or Shots) a take was asked for is still the one that is open: every
 * Short has the same moments (morning, night), so a late write has to ask before it is made.
 */
import { pushAppToast } from '../app/toast';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
} from '../play/settings';
import { loadSettingsCache, loadToolSettings } from '../settings/cache';
import { momentReplaced, ownScript } from './board-owner';

/** Another Cast or Short is open: what was asked for wasn't queued, or was and isn't on its Short. */
export type BoardStop = 'not-queued' | 'not-kept';
/** How a take or clip ended without being on its moment. */
export type TakeEnd = BoardStop | 'failed';

/** A take or clip stopped: nothing more is queued or stored for it. */
export class BoardLeft extends Error {
  constructor(readonly queued: boolean) {
    super('Another Cast or Short is open now.');
  }
}

export type PressedBoard = {
  /** Asked again after every wait, before anything is stored or queued. */
  same: () => boolean;
  /** Stops the job when it isn't the same. `queued`: its job is on its way already. */
  check: (queued?: boolean) => void;
  /** Says it once, for what was asked by hand. `what`: "new take for Morning"; `it` goes without. */
  say: (what: string, queued: boolean, it?: string) => void;
  /**
   * One after the other, until another Cast or Short is open: how many are queued and which aren't
   * is said once then. `end`: over for another reason. `things`: "moments".
   */
  inTurn: <T extends { label: string }>(
    asked: ReadonlyArray<T>,
    things: string,
    step: (slot: T) => Promise<TakeEnd | 'end' | void>
  ) => Promise<void>;
};

/** A queue's `send` that asks first, and once more right before the job is posted. */
export function sendWhileSame<P, A, H, O extends object, R>(
  board: PressedBoard,
  send: (prompt: P, sport?: A, historyId?: H, options?: O) => Promise<R>
): (prompt: P, sport?: A, historyId?: H, options?: O) => Promise<R> {
  return async (prompt, sport, historyId, options) => {
    board.check();
    const id = await send(prompt, sport, historyId, {
      ...(options as O),
      stillWanted: board.same,
    });
    if (!id) board.check();
    return id;
  };
}

type Short = Pick<DayToolCache, 'slots' | 'shortLink'>;

/**
 * Taken at the press. `page`: its page as it is by then, null once it was left. A change is on the
 * page a moment before it is stored, so while it is open both are asked for the Cast, and the page
 * for the Short. A Shot asks for itself (useShotTake).
 */
export function pressedBoard(
  tool: 'day' | 'scene',
  cast: { id: string | undefined; name?: string },
  page: () => { castId: string | undefined; short: Short; shotId?: string } | null,
  /** The Shot it is for has to stay open as well (a clip's: it is kept on the open one). */
  ownShot = false
): PressedBoard {
  const castId = cast.id ?? '';
  const storedCast = () => loadSettingsCache().shared.activeCharacterId ?? '';
  const short = (): Short => page()?.short ?? loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  // (A Cast opened just now, not stored yet.)
  const shot = () =>
    ownShot
      ? (page() ?? { shotId: loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).activeSceneId })
          .shotId
      : undefined;
  const shotId = shot();
  const castBefore = page() ? storedCast() : castId;
  const then = short();
  const script = ownScript(then, castId);
  const moments = (then.slots ?? []).filter(slot => slot.location || slot.sceneHints);
  const sameCast = () => {
    const now = page();
    if (now && (now.castId ?? '') !== castId) return false;
    const stored = storedCast();
    return stored === castId || Boolean(now && stored === castBefore);
  };
  const same = () => {
    if (!sameCast()) return false;
    if (tool === 'scene') return shot() === shotId;
    // (None then and one now is the same Short, saved since.)
    if (script) return ownScript(short(), castId) === script;
    // Every moment another plan's: another Short of this Cast.
    const slots = short().slots ?? [];
    return !(
      moments.length > 1 &&
      moments.every(was =>
        momentReplaced(was, slots.find(slot => slot.id === was.id) ?? { location: '' })
      )
    );
  };
  const why = () =>
    tool === 'scene'
      ? `Another ${sameCast() ? 'shot' : 'Cast'} is open now`
      : `${cast.name?.trim() || 'This Cast'}’s Short isn’t open any more`;
  const say = (text: string) => void pushAppToast({ text: `${why()}${text}.`, ttlMs: 12_000 });
  return {
    same,
    check: (queued = false) => {
      if (!same()) throw new BoardLeft(queued);
    },
    say: (what, queued, it = tool === 'scene' ? 'the shot' : 'it') =>
      say(queued ? `, so ${it} didn’t get the ${what}` : `, so the ${what} wasn’t made`),
    inTurn: async (asked, things, step) => {
      const queued = new Set<object>();
      for (const slot of asked) {
        // (Stopped by itself, a step had queued its moment already.)
        const end = same()
          ? await step(slot).catch((error: unknown) => {
              if (error instanceof BoardLeft) return 'not-kept' as const;
              throw error;
            })
          : 'not-queued';
        if (end === 'end') return;
        if (!end || end === 'not-kept') queued.add(slot);
        if (!end || end === 'failed') continue;
        const left = asked.filter(entry => !queued.has(entry)).map(({ label }) => label);
        const count = `${queued.size || 'none'} of ${asked.length} ${things} ${queued.size > 1 ? 'are' : 'is'} queued`;
        return say(`: ${count}${left.length ? `. Not queued: ${left.join(', ')}` : ''}`);
      }
    },
  };
}
