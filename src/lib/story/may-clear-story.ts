import type { RoleplayStoryBeat } from './roleplay';
import { noteServerStory, storyWaitsForServer } from './roleplay-library';
import { askForSavedStory } from './first-scene-check';
import { lookingForStory, sayNothingCleared, sayNotCheckedNothingCleared } from './story-notices';
import { askedStory, isStillAskedStory } from './story-question';

const SAY_LOOKING_AFTER_MS = 500;
const GIVE_UP_AFTER_MS = 10_000;

/** The one clear (Start over, Undo last scene, a new bible) that waits for the server. */
type Wait = { id: string; line: string | null; end: () => void };
let waiting: Wait | null = null;
const listeners = new Set<() => void>();
function setWaiting(next: Wait | null): void {
  waiting = next;
  listeners.forEach(listener => listener());
}
export function subscribeStoryClearWait(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const storyClearWaits = () => waiting !== null;
export const storyClearLine = () => waiting?.line ?? null;

/** Another story was opened (`openId`), or the page was left: nothing is cleared. */
export function endStoryClearWait(openId?: string): void {
  if (!waiting || waiting.id === openId) return;
  const { end } = waiting;
  setWaiting(null);
  end();
}

/**
 * Before scenes are taken out of the open story: true once it is known when it was begun
 * (storyWaitsForServer), which is nearly always at once. Without an answer, or with another story
 * open by then, nothing may be cleared, and Story says so. False at once while another clear waits.
 * `clear` runs in the same step as the check: after it, Story may show scenes nobody has seen yet.
 */
export function mayClearStory(
  open: () => { sessionId: string | undefined; story: RoleplayStoryBeat[] },
  clear: () => void = () => {}
): boolean | Promise<boolean> {
  if (waiting) return false;
  const { sessionId, story } = open();
  if (!sessionId || !storyWaitsForServer({ activeSessionId: sessionId, story })) {
    clear();
    return true;
  }
  return answered(sessionId, open, clear);
}

async function answered(
  id: string,
  open: Parameters<typeof mayClearStory>[0],
  clear: () => void
): Promise<boolean> {
  const { story } = open();
  const asked = askedStory({ sessionId: id, story });
  const mine: Wait = { id, line: null, end: () => {} };
  const left = new Promise<'left'>(done => {
    mine.end = () => done('left');
  });
  const release = () => {
    if (waiting === mine) setWaiting(null);
  };
  setWaiting(mine);
  const looking = window.setTimeout(() => {
    mine.line = lookingForStory(id);
    if (waiting === mine) setWaiting(mine);
  }, SAY_LOOKING_AFTER_MS);
  let giveUp: number | undefined;
  const unanswered = new Promise<'no-answer'>(done => {
    giveUp = window.setTimeout(() => done('no-answer'), GIVE_UP_AFTER_MS);
  });
  try {
    const found = await Promise.race([askForSavedStory(id, true), unanswered, left]);
    if (found === 'left') {
      sayNothingCleared();
      return false;
    }
    if (found !== 'no-answer') noteServerStory(id, found === 'none' ? null : found);
    // Story's own question may have been answered meanwhile.
    else if (storyWaitsForServer({ activeSessionId: id, story })) {
      sayNotCheckedNothingCleared(id);
      return false;
    }
    if (isStillAskedStory(asked, open())) {
      clear();
      return true;
    }
    sayNothingCleared();
    return false;
  } finally {
    window.clearTimeout(looking);
    window.clearTimeout(giveUp);
    release();
  }
}
