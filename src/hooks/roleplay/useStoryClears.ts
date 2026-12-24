'use client';

import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { countOf } from '@/lib/app/loss-question';
import { pushAppToast } from '@/lib/app/toast';
import { undoNotice } from '@/lib/app/undo-notice';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '@/lib/play/settings';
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
import { loadToolSettings } from '@/lib/settings/cache';
import { storyStartOverUndo } from '@/lib/story/start-over-undo';
import {
  askedStory,
  isAskedStory,
  isStillAskedStory,
  storyWithScenesBack,
  type AskedStory,
} from '@/lib/story/story-question';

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
  /** This page is still open: once left, `storyRef` stays as it was. */
  const openRef = useRef(false);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  /** "Undo the last scene?" while it is open. */
  const questionRef = useRef<{ asked: AskedStory; close: AbortController } | null>(null);
  const openStory = useCallback(
    () => ({ sessionId: sessionRef.current, story: storyRef.current }),
    [sessionRef, storyRef]
  );
  useEffect(() => {
    // Every render, once the page has its new story: is another one behind the question?
    if (!questionRef.current) return;
    scheduleAfterCommit(() => {
      const question = questionRef.current;
      if (question && !isAskedStory(question.asked, openStory())) question.close.abort();
    });
  });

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
          restore: () => {
            // What came since stays: a scene written here, or sent by another browser.
            const now = [
              ...(openRef.current ? storyRef.current : []),
              ...(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).story ?? []),
              ...(listed()?.snapshot.story ?? []),
            ];
            updateToolSettings({
              story: storyWithScenesBack(previousStory, now),
              rejectedScenes: previousRejected,
            });
          },
          refuse: text => pushAppToast({ text, tone: 'danger' }),
        }),
      });
    }
  }, [rejectedScenes, sessionRef, setScenes, storyRef, updateToolSettings]);

  /** Take the last scene back out of the reel — the step before it is open again. */
  const undoLastScene = useCallback(async () => {
    const last = storyRef.current[storyRef.current.length - 1];
    if (!last) return;
    const asked = askedStory(openStory());
    const close = new AbortController();
    questionRef.current = { asked, close };
    const { signal } = close;
    const yes = await confirmAction({ ...roleplayUndoSceneQuestion(last.title), signal });
    questionRef.current = null;
    // Another story, or one more scene, came while the question was open.
    if (!yes || !isStillAskedStory(asked, openStory())) return;
    // The reel as it is now: a still that finished while the question was open stays.
    const story = storyRef.current;
    clearListedScenes(sessionRef.current, [last]);
    updateToolSettings({
      story: story.filter(scene => scene.id !== last.id || scene.at !== last.at),
    });
    setScenes([]);
  }, [openStory, sessionRef, setScenes, storyRef, updateToolSettings]);

  return { restartStory, undoLastScene };
}
