'use client';

import { useCallback, type MutableRefObject } from 'react';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { countOf } from '@/lib/app/loss-question';
import { pushAppToast } from '@/lib/app/toast';
import { undoNotice } from '@/lib/app/undo-notice';
import type { RoleplayToolCache } from '@/lib/play/settings';
import {
  roleplayUndoSceneQuestion,
  type RoleplayScene,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { clearListedStoryScenes, storedStorySessionId } from '@/lib/story/roleplay-library';
import { storyStartOverUndo } from '@/lib/story/start-over-undo';

/** The buttons that take scenes out of the story, for desk and phone Story. */
export function useStoryClears({
  storyRef,
  sessionRef,
  rejectedScenes,
  updateToolSettings,
  setScenes,
}: {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  /** The session Story is on now (useStorySessionGuard), read when an Undo runs. */
  sessionRef: MutableRefObject<string | undefined>;
  rejectedScenes: RoleplayToolCache['rejectedScenes'];
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  setScenes: (scenes: RoleplayScene[]) => void;
}) {
  /** Clear the scenes, keep the bible. The question is asked in the page (StoryStartOverDialog). */
  const restartStory = useCallback(() => {
    const previousStory = structuredClone(storyRef.current);
    const previousRejected = structuredClone(rejectedScenes ?? []);
    // The story cleared: Undo puts it back only while this session is still the open one.
    const clearedOn = sessionRef.current;
    clearListedStoryScenes(clearedOn);
    updateToolSettings({ story: [], rejectedScenes: [] });
    setScenes([]);
    if (previousStory.length > 0) {
      undoNotice({
        text: `Cleared ${countOf(previousStory.length, 'scene')} from the story`,
        undo: storyStartOverUndo({
          clearedOn,
          openSessions: () => [sessionRef.current, storedStorySessionId()],
          restore: () =>
            updateToolSettings({ story: previousStory, rejectedScenes: previousRejected }),
          refuse: text => pushAppToast({ text, tone: 'danger' }),
        }),
      });
    }
  }, [rejectedScenes, sessionRef, setScenes, storyRef, updateToolSettings]);

  /** Take the last scene back out of the reel — the step before it is open again. */
  const undoLastScene = useCallback(async () => {
    const last = storyRef.current[storyRef.current.length - 1];
    if (!last || !(await confirmAction(roleplayUndoSceneQuestion(last.title)))) {
      return;
    }
    // The reel as it is now: a still that finished while the question was open stays.
    const story = storyRef.current;
    if (story.length === 0) return;
    if (story.length === 1) clearListedStoryScenes(sessionRef.current);
    updateToolSettings({ story: story.slice(0, -1) });
    setScenes([]);
  }, [sessionRef, setScenes, storyRef, updateToolSettings]);

  return { restartStory, undoLastScene };
}
