'use client';

import { useCallback, useState, type MutableRefObject } from 'react';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { storyClearWaits } from '@/lib/story/may-clear-story';
import { sayNothingCleared } from '@/lib/story/story-notices';
import {
  askedStory,
  isAskedStory,
  isStillAskedStory,
  type AskedStory,
} from '@/lib/story/story-question';

export type StoryStartOverChoice = 'keep-bible' | 'new-bible' | 'cancel';

/**
 * "Start the story over" for desk and phone Story: ask in the page, then either clear the
 * scenes and keep the bible, or have the bible written again for the same Cast lead. The question
 * is about the story it was opened for: it closes, and clears nothing, once that is another one.
 */
export function useStoryStartOver({
  clearStory,
  clearScenes,
  writeBio,
  leadName,
  sessionId,
  story,
  sessionRef,
  storyRef,
}: {
  /** Empty the reel, keep the bible (what starting over always did). */
  clearStory: () => void;
  /** Drop the offered scene cards — they continue the story that is being replaced. */
  clearScenes: () => void;
  /** The page's own bible-writing flow: writes a bible, then opens the story from it. */
  writeBio: (options?: { characterName?: string }) => Promise<void>;
  /** The Cast lead's name — a new bible is for the same lead, so it keeps the name. */
  leadName?: string;
  /** The open story as rendered, and as it is at the click. */
  sessionId: string | undefined;
  story: readonly RoleplayStoryBeat[];
  sessionRef: MutableRefObject<string | undefined>;
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
}) {
  const [asked, setAsked] = useState<AskedStory | null>(null);
  if (asked && !isAskedStory(asked, { sessionId, story })) setAsked(null);
  const ask = useCallback(() => {
    if (storyClearWaits()) return;
    setAsked(askedStory({ sessionId: sessionRef.current, story: storyRef.current }));
  }, [sessionRef, storyRef]);
  const resolve = useCallback(
    (choice: StoryStartOverChoice) => {
      setAsked(null);
      const now = { sessionId: sessionRef.current, story: storyRef.current };
      if (!asked || choice === 'cancel') return;
      if (!isStillAskedStory(asked, now)) {
        sayNothingCleared();
        return;
      }
      if (choice === 'keep-bible') {
        clearStory();
        return;
      }
      if (choice === 'new-bible') {
        // The reel is replaced when the new bible arrives, not before: if the writer fails,
        // the story is still there.
        clearScenes();
        void writeBio({ characterName: leadName });
      }
    },
    [asked, clearScenes, clearStory, leadName, sessionRef, storyRef, writeBio]
  );
  return { open: asked !== null, sceneCount: asked?.story.length ?? 0, ask, resolve };
}
