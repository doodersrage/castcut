import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { pushAppToast } from '@/lib/app/toast';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { castOfStorySession } from '@/lib/story/roleplay-library';

/**
 * Story says that `scenes` were not kept. What a person typed is nowhere else, so the message keeps
 * those words until it is dismissed. Shown with Activity notifications off too.
 */
export function sayScenesNotKept(text: string, scenes: readonly RoleplayStoryBeat[]): void {
  const typed = scenes.filter(scene => scene.id.startsWith('own-') || scene.textEdited);
  sayNotKept(
    text,
    typed.map(scene => scene.blurb)
  );
}

/** Story says that something was not kept; the message keeps `words`, if any, as above. */
export function sayNotKept(text: string, words: readonly (string | undefined)[]): void {
  const typed = words.map(entry => entry?.trim()).filter(Boolean);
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

/** A new bible for `name` that was ready only after Story was left, and began no story. */
export function sayLateBible(name: string, outcome: 'saved' | 'changed' | 'gone'): void {
  const said = {
    saved: `The new bible for ${name} is saved on the Cast. The scenes in Story were kept.`,
    changed: `The bible for ${name} has changed since, so the new one was not used.`,
    gone: `${name} is no longer in your Cast, so the new bible was not used.`,
  };
  pushSystemTrayMessage({
    text: said[outcome],
    ttlMs: 20_000,
    always: true,
  });
}

/** A bible written for a story that is no Cast's, with another one open by now. */
export function sayBibleNotUsed(): void {
  pushSystemTrayMessage({
    text: 'Another story was opened while a new bible was written, so the new bible was not used.',
    ttlMs: 20_000,
    always: true,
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
  const cast = castOfStorySession(sessionId);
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
