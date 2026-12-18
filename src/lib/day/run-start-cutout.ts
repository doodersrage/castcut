/**
 * Start on a Scene run waits for the plate's cut-out (hooks/day-planner/useSceneRun.ts).
 *
 * With Isolate on white on, every take of a run goes out on the plate's cut-out. A run sent while
 * the cut-out is still being made carries "cut-out pending" to the server, and every shot then
 * fails with "Isolate on white is on, but the photo still has its original background" (the first
 * real test film, 2026-12-11: Start pressed 8 s after a new plate). So Start waits for it, up to
 * `limitMs`, and sends the run once it is ready. If the limit passes, or the cut-out stops without
 * one, Start sends nothing and says why; leaving the page while it waits sends nothing either.
 *
 * A cut-out that failed for good (no matte to be had) is not pending (plate.ts,
 * dayPlateIsolatePending): the plate then goes as it is, and Start goes straight on.
 */

/** How long Start waits for the plate's cut-out: 2 minutes (tests shorten it). */
export const plateCutoutWait = {
  limitMs: 120_000,
  /** How often it looks again. */
  intervalMs: 500,
  /** Pending with no cut-out being made for this long: it isn't coming. */
  stuckMs: 10_000,
};

export const PLATE_CUTOUT_WAITING = 'Waiting for the plate’s cut-out…';

/** Said when Start gives up waiting (the run stays as it was; nothing was sent). */
export const PLATE_CUTOUT_NOT_READY = 'the plate’s cut-out isn’t ready yet';

/**
 * Said when the cut-out stopped without finishing (pending, none being made). The page tries a
 * plate's cut-out once a visit, so Start can't make it go again; turning the plate's "Cut out
 * background" off and on does (it clears that once-only guard), or the plate goes uncut with it off.
 */
export const PLATE_CUTOUT_DIDNT_FINISH =
  'the plate’s cut-out didn’t finish. In Setup on Scene or Script, turn Cut out background off and on to try again, or leave it off to use the photo as it is';

/** The tray line for a Start that sent nothing: what works next, never a promise that's false. */
export function notStartedTrayText(
  label: string,
  reason: string,
  options: { startRetries?: boolean } = {}
): string {
  return `“${label}” didn't start — ${reason}.${options.startRetries === false ? '' : ' Start tries again.'}`;
}

export type PlateCutoutState = {
  isolateSubject?: boolean;
  isolatePending?: boolean;
  isolateBusy?: boolean;
};

/** Ready to send; a cut-out being made; or pending with none being made. */
export function plateCutoutGate(state: PlateCutoutState): 'ready' | 'making' | 'stuck' {
  if (!state.isolateSubject || !state.isolatePending) return 'ready';
  return state.isolateBusy ? 'making' : 'stuck';
}

export type PlateCutoutWaitResult = 'ready' | 'timeout' | 'failed' | 'left';

/**
 * Wait until the cut-out is ready (`read` is looked at each `intervalMs`). `left` says the page
 * has gone: nothing is to be sent then.
 */
export async function waitForPlateCutout(options: {
  read: () => PlateCutoutState;
  left: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<PlateCutoutWaitResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const { limitMs, intervalMs, stuckMs } = plateCutoutWait;
  const started = now();
  let stuckSince: number | null = null;
  for (;;) {
    if (options.left()) return 'left';
    const gate = plateCutoutGate(options.read());
    if (gate === 'ready') return 'ready';
    const at = now();
    if (gate === 'stuck') {
      stuckSince ??= at;
      if (at - stuckSince >= stuckMs) return 'failed';
    } else {
      stuckSince = null;
    }
    if (at - started >= limitMs) return 'timeout';
    await sleep(intervalMs);
  }
}
