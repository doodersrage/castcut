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
import {
  clearListedScenes,
  getRoleplayLibrarySession,
  storedStorySessionId,
} from '@/lib/story/roleplay-library';
import { storyHasBeat } from '@/lib/story/roleplay-story-write';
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
    const clearedAt = Date.now();
    const listed = () => getRoleplayLibrarySession(clearedOn ?? '');
    const begun = listed()?.createdAt;
    const othersStay = clearListedScenes(clearedOn, previousStory);
    /** The saved story shown since is another one, begun elsewhere: Undo must not replace it. */
    const anotherShown = () => {
      const now = listed();
      return othersStay || Boolean(now && now.createdAt !== begun && now.createdAt < clearedAt);
    };
    updateToolSettings({ story: [], rejectedScenes: [] });
    setScenes([]);
    if (previousStory.length > 0) {
      undoNotice({
        text: `Cleared ${countOf(previousStory.length, 'scene')} from the story`,
        undo: storyStartOverUndo({
          clearedOn,
          openSessions: () =>
            anotherShown() ? [null] : [sessionRef.current, storedStorySessionId()],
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
    // The reel as it is now: a still that finished while the question was open stays, and when
    // another story was shown meanwhile, the scene asked about isn't in it.
    const story = storyRef.current;
    if (!storyHasBeat(story, last)) return;
    clearListedScenes(sessionRef.current, [last]);
    updateToolSettings({
      story: story.filter(scene => scene.id !== last.id || scene.at !== last.at),
    });
    setScenes([]);
  }, [sessionRef, setScenes, storyRef, updateToolSettings]);

  return { restartStory, undoLastScene };
}
