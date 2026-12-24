import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { pushAppToast } from '@/lib/app/toast';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { castOfSession } from '@/lib/story/roleplay-library';

/**
 * Story says that `scenes` were not kept. What a person typed is nowhere else, so the message keeps
 * those words until it is dismissed. Shown with Activity notifications off too.
 */
export function sayScenesNotKept(text: string, scenes: readonly RoleplayStoryBeat[]): void {
  const typed = scenes
    .filter(scene => scene.id.startsWith('own-') || scene.textEdited)
    .map(scene => scene.blurb.trim())
    .filter(Boolean);
  if (typed.length === 0) {
    pushSystemTrayMessage({ text, ttlMs: 20_000, always: true });
    return;
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typed.join('\n'));
    } catch {
      // Over http there is no clipboard; the words can be selected in the message.
      pushAppToast({ text: 'Could not copy to clipboard.', tone: 'danger' });
    }
  };
  pushSystemTrayMessage({
    text: `${text} Your words: ${typed.map(words => `“${words}”`).join(' ')}`,
    ttlMs: 0,
    always: true,
    buttons: [{ label: 'Copy text', onClick: () => void copy() }],
  });
}

/** A "yes" to a question about a story (story-question.ts) or bible that has changed since. */
export function sayNothingCleared(what: 'story' | 'bible' = 'story'): void {
  pushSystemTrayMessage({
    text: `The ${what} has changed since, so nothing was cleared.`,
    ttlMs: 20_000,
    always: true,
  });
}

const whose = (sessionId: string) => {
  const cast = castOfSession(sessionId);
  return `${cast?.characterName?.trim() || cast?.name || 'this Cast'}'s`;
};
export const lookingForStory = (sessionId: string) =>
  `Looking for ${whose(sessionId)} saved story…`;
export const storyNotChecked = (sessionId: string) =>
  `Couldn't check the server for ${whose(sessionId)} saved story.`;

/** Scenes were to go before the server said what it has (may-clear-story.ts). */
export function sayNotCheckedNothingCleared(sessionId: string): void {
  pushSystemTrayMessage({
    text: `${storyNotChecked(sessionId)} Nothing was cleared.`,
    ttlMs: 20_000,
    always: true,
  });
}
