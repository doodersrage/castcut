/**
 * A photo of Story takes a while to be read, sent and cut out. Another story can be opened
 * meanwhile, and the result was put into that one (#741).
 */

import { getCharacter } from '@/lib/character/os';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';
import { activeStoryCastId, castOwningStory } from '@/lib/story/late-send';
import { getRoleplayLibrarySession } from '@/lib/story/roleplay-library';

/**
 * Is the photo on the page the open story's? As a link opens another story, the session goes ahead
 * of the page's settings: the photo there is still the one of the story before (#741).
 */
export function photoIsOfOpenStory(
  sessionRef: { current: string | undefined } | undefined,
  /** The session of the settings the photo was read from. */
  photoSession: string | undefined
): boolean {
  return !sessionRef || (sessionRef.current || undefined) === (photoSession || undefined);
}

/**
 * The story a photo is begun for. The answer: is another one open now? If so it is said, once, and
 * the photo isn't used. `picked` names a photo a person chose; without it the page began by itself.
 * `notUsed` words the message for something else than the story's own photo.
 */
export function watchPhotoStory(
  sessionRef: { current: string | undefined } | undefined,
  picked?: string,
  notUsed?: (itsStory: string) => string
): () => boolean {
  if (!sessionRef) return () => false;
  const began = sessionRef.current;
  const cast = activeStoryCastId();
  const isAnother = (now: string | undefined) => {
    if (now === began) return false;
    const owner = castOwningStory(now);
    // A photo picked as Story opens is for the story it was opening: the active Cast's.
    if (picked && owner && owner === cast) return false;
    // A story getting its first id (the library save) is the same story.
    return Boolean(began || owner);
  };
  let told = false;
  return () => {
    // The page's own record stops when it's left; the stored draft goes on.
    const stored = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).activeSessionId;
    if (!isAnother(sessionRef.current) && !isAnother(stored || undefined)) return false;
    if (!told) {
      told = true;
      const name = getCharacter(castOwningStory(began))?.name.trim();
      const its = name ? `the story of ${name}` : 'its story';
      // Its saved copy can have lost the photo by now (#933): then nothing cuts it out by itself.
      const still = getRoleplayLibrarySession(began ?? '')?.snapshot.referenceImageFilename?.trim();
      pushSystemTrayMessage({
        text: notUsed
          ? notUsed(its)
          : picked
            ? `Another story was opened, so the photo “${picked}” was not used. Open ${its} and pick it again.`
            : `Another story was opened, so the photo in ${its} was not cut out. ${
                still
                  ? 'It is when you open that story again.'
                  : 'Open that story and pick it again.'
              }`,
        tone: 'warning',
        ttlMs: 20_000,
        always: true,
      });
    }
    return true;
  };
}

/** The clothes a story wears, to tell whether they were changed while a photo was made ready. */
const clothesOf = (story: RoleplayToolCache): string =>
  JSON.stringify(
    [
      story.customGarmentImageUrl,
      story.customGarmentImageFilename,
      story.customGarmentDescription,
      story.wardrobeId,
    ].map(value => value?.trim() || '')
  );

/**
 * For a clothing photo of Story, or its words read again (#1127). The answer: is another story open
 * now, or were other clothes picked in this one? Then the result isn't used, which is said once.
 */
export function watchStoryClothes(
  sessionRef: { current: string | undefined },
  /** The story's settings as the page had them when it began. */
  began: RoleplayToolCache,
  /** The photo a person added; without it the one there is read again. */
  picked?: string
): () => boolean {
  const session = sessionRef.current;
  const isAnotherStory = watchPhotoStory(
    sessionRef,
    picked,
    picked
      ? undefined
      : its =>
          `Another story was opened, so the new words for the clothing photo were not used. Open ${its} and press Rescan again.`
  );
  const before = clothesOf(began);
  // Said once, it stays so, also with the story open again by then.
  let late = false;
  return () => {
    late ||= isAnotherStory();
    if (late) return true;
    // A photo added as Story opens is for the story it was opening: that one's clothes are others.
    if (sessionRef.current !== session) return false;
    if (clothesOf(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE)) === before)
      return false;
    late = true;
    pushSystemTrayMessage({
      text: `The clothes were changed meanwhile, so ${
        picked ? `the photo “${picked}” was` : 'the new words for the clothing photo were'
      } not used.`,
      tone: 'warning',
      ttlMs: 20_000,
      always: true,
    });
    return true;
  };
}
