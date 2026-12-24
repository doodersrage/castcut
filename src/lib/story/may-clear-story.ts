import { pushAppToast } from '@/lib/app/toast';
import type { RoleplayStoryBeat } from './roleplay';
import { noteServerStory, storyWaitsForServer } from './roleplay-library';
import { askForSavedStory } from './first-scene-check';
import { lookingForStory, sayNothingCleared, sayNotCheckedNothingCleared } from './story-notices';
import { askedStory, isStillAskedStory } from './story-question';

const SAY_LOOKING_AFTER_MS = 500;
const GIVE_UP_AFTER_MS = 10_000;

/**
 * Before scenes are taken out of the open story: true once it is known when it was begun
 * (storyWaitsForServer), which is nearly always at once. Without an answer, or with another story
 * open by then, nothing may be cleared, and Story says so.
 */
export function mayClearStory(
  open: () => { sessionId: string | undefined; story: RoleplayStoryBeat[] }
): true | Promise<boolean> {
  const { sessionId, story } = open();
  if (!sessionId || !storyWaitsForServer({ activeSessionId: sessionId, story })) return true;
  return answered(sessionId, open);
}

async function answered(id: string, open: Parameters<typeof mayClearStory>[0]): Promise<boolean> {
  const { story } = open();
  const asked = askedStory({ sessionId: id, story });
  const looking = window.setTimeout(
    () => pushAppToast({ text: lookingForStory(id) }),
    SAY_LOOKING_AFTER_MS
  );
  let giveUp: number | undefined;
  const found = await Promise.race([
    askForSavedStory(id, true),
    new Promise<'no-answer'>(done => {
      giveUp = window.setTimeout(() => done('no-answer'), GIVE_UP_AFTER_MS);
    }),
  ]);
  window.clearTimeout(looking);
  window.clearTimeout(giveUp);
  if (found !== 'no-answer') noteServerStory(id, found === 'none' ? null : found);
  // Story's own question may have been answered meanwhile.
  else if (storyWaitsForServer({ activeSessionId: id, story })) {
    sayNotCheckedNothingCleared(id);
    return false;
  }
  if (isStillAskedStory(asked, open())) return true;
  sayNothingCleared();
  return false;
}
