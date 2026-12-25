/**
 * Whether a still or clip of a story may still be sent. Sending makes the story's Cast the active
 * one, and the open page follows the active Cast. So nothing is sent once another Cast is open:
 * the page stays where the person is.
 */

import { getCharacter, loadCharacters, roleplaySessionIdForCast } from '@/lib/character/os';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { loadSettingsCache } from '@/lib/settings/cache';
import { castIdForStorySession } from '@/lib/story/session-guard';

export type StorySend = {
  sessionId: string | undefined;
  /** The active Cast when it was asked for; once sent, the one it was sent for. */
  cast: string | undefined;
  /** A person asked for it. What the page starts by itself needs the story's own Cast active. */
  pressed: boolean;
};

/** Thrown right before a send that may not go out any more. */
export class StoryNotSentError extends Error {}

export function activeStoryCastId(): string | undefined {
  return loadSettingsCache().shared.activeCharacterId?.trim() || undefined;
}

/** The Cast a story is saved for, found as upsertCharacterFromRoleplaySession finds it. */
export function castOwningStory(sessionId: string | undefined): string | undefined {
  const id = sessionId?.trim();
  if (!id) return undefined;
  const owners = loadCharacters().filter(entry => roleplaySessionIdForCast(entry.id) === id);
  const owner = owners.find(entry => !entry.id.startsWith('char-rp-')) ?? owners[0];
  return (
    owner?.id ??
    castIdForStorySession(id) ??
    (id.startsWith('char-') ? getCharacter(id)?.id : undefined)
  );
}

export function mayStorySend(send: StorySend): boolean {
  const active = activeStoryCastId();
  const own = castOwningStory(send.sessionId);
  if (own && active === own) return true;
  return (send.pressed || !own) && active === send.cast;
}

export function assertStorySend(send: StorySend): void {
  if (!mayStorySend(send)) throw new StoryNotSentError();
}

const say = (text: string) =>
  void pushSystemTrayMessage({ text, tone: 'warning', ttlMs: 20_000, always: true });

export function sayStoryNotSent(title: string, what: 'still' | 'clip'): void {
  say(
    `Another Cast is open now, so the ${what} for “${title}” was not sent. The scene is kept: open its story and press Play another ${what}.`
  );
}

/** Its scene is gone, or was changed since. */
export function sayStoryNotUpdated(title: string): void {
  say(`Another story was opened, so “${title}” was not updated.`);
}

/** A job's scene was taken out of its story while the job ran. */
export function sayStorySceneGone(title: string): void {
  say(`“${title}” is no longer in the story, so it was not updated.`);
}

/** A scene's words were changed while others were written for it. */
export function sayStoryWordsNotUsed(title: string): void {
  say(`“${title}” was changed meanwhile, so the words written for it were not used.`);
}

/** Clips the page would have started by itself, or after the one before. */
export function sayStoryClipsNotStarted(titles: readonly string[]): void {
  say(
    titles.length === 1
      ? `Another Cast is open now, so the clip for “${titles[0]}” was not started. Open its story to make it.`
      : `Another Cast is open now, so ${titles.length} clips were not started. Open their story to make them.`
  );
}

/** One press for several scenes, one after another: it stops once another Cast is open. */
export async function sendStoryScenes<Scene extends { title: string }>(
  sessionId: string | undefined,
  scenes: readonly Scene[],
  send: (scene: Scene) => Promise<unknown>,
  what: 'still' | 'clip'
): Promise<void> {
  for (const [at, scene] of scenes.entries()) {
    const own = castOwningStory(sessionId);
    if (at > 0 && own && activeStoryCastId() !== own) {
      const left = scenes.slice(at);
      if (what === 'clip') sayStoryClipsNotStarted(left.map(entry => entry.title.trim()));
      else {
        say(
          `Another Cast is open now, so ${left.length === 1 ? '1 scene was' : `${left.length} scenes were`} not tried again.`
        );
      }
      return;
    }
    await send(scene);
  }
}
