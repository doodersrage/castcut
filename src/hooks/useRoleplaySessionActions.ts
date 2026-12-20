'use client';

import { useCallback, useState, type MutableRefObject } from 'react';
import { countOf } from '@/lib/app/loss-question';
import { undoNotice } from '@/lib/app/undo-notice';
import { pushAppToast } from '@/lib/app/toast';
import { storyStartOverUndo } from '@/lib/story/start-over-undo';
import { storedStorySessionId } from '@/lib/story/roleplay-library';
import {
  roleplayUndoSceneQuestion,
  CUSTOM_ROLEPLAY_PERSONA_ID,
  ROLEPLAY_CONTENT,
  ROLEPLAY_TONES,
  getRoleplayArchetype,
  patchRoleplayStoryBeat,
  selectRoleplayClipTakePatch,
  pinRoleplayStillTakePatch,
  type RoleplayBio,
  type RoleplayContentId,
  type RoleplayStoryBeat,
  type RoleplayTone,
} from '@/lib/story/roleplay';
import { downloadRoleplayStoryBundle } from '@/lib/story/roleplay-export';
import { runDownloadWithNotice } from '@/lib/app/download-notice';
import type { FixAreaTarget } from '@/lib/edit/fix-area-client';
import { buildStoryFixAreaTarget } from '@/lib/story/roleplay-fix-area';
import type { RoleplayScene } from '@/lib/story/roleplay';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { confirmAction } from '@/components/ui/ConfirmDialog';

type AssembledFilmRef = MutableRefObject<{ filename: string; data: Uint8Array } | null>;

type UseRoleplaySessionActionsOptions = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  /** The session Story is on now (useStorySessionGuard), read when an Undo runs. */
  sessionRef: MutableRefObject<string | undefined>;
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  bio: RoleplayBio | undefined;
  personaId: string;
  tone: RoleplayTone;
  content: RoleplayContentId;
  assembledFilmRef: AssembledFilmRef;
  setScenes: (scenes: RoleplayScene[]) => void;
  setOwnBibleOpen: (open: boolean) => void;
  setError: (value: string | null) => void;
};

export function useRoleplaySessionActions({
  storyRef,
  sessionRef,
  toolSettings,
  updateToolSettings,
  bio,
  personaId,
  tone,
  content,
  assembledFilmRef,
  setScenes,
  setOwnBibleOpen,
  setError,
}: UseRoleplaySessionActionsOptions) {
  const [exporting, setExporting] = useState(false);
  /** What the last story download left out and why (null: nothing). */
  const [downloadNote, setDownloadNote] = useState<string | null>(null);

  const selectStillTake = useCallback(
    (beat: RoleplayStoryBeat, index: number) => {
      const latest =
        storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
      updateToolSettings({
        story: patchRoleplayStoryBeat(
          storyRef.current,
          latest,
          pinRoleplayStillTakePatch(latest, index)
        ),
      });
    },
    [storyRef, updateToolSettings]
  );

  // Fix an area (fix-area.ts) on a beat's shown still (shared with the phone Story).
  const fixAreaTargetForBeat = useCallback(
    (beat: RoleplayStoryBeat): FixAreaTarget | null =>
      buildStoryFixAreaTarget({ beat, storyRef, content, updateToolSettings }),
    [content, storyRef, updateToolSettings]
  );

  const setBeatPose = useCallback(
    (
      beat: RoleplayStoryBeat,
      patch: Pick<
        RoleplayStoryBeat,
        'poseLayout' | 'poseVariant' | 'posePhoto' | 'poseCamera' | 'poseLead' | 'poseLook'
      >
    ) => {
      const latest =
        storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, patch),
      });
    },
    [storyRef, updateToolSettings]
  );

  const selectClipTake = useCallback(
    (beat: RoleplayStoryBeat, index: number) => {
      const latest =
        storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
      updateToolSettings({
        story: patchRoleplayStoryBeat(
          storyRef.current,
          latest,
          selectRoleplayClipTakePatch(latest, index)
        ),
      });
    },
    [storyRef, updateToolSettings]
  );

  const copyBeatPrompt = useCallback(
    async (beat: RoleplayStoryBeat) => {
      const prompt = beat.prompt?.trim();
      if (!prompt) {
        return;
      }
      try {
        await navigator.clipboard.writeText(prompt);
      } catch {
        setError('Could not copy to clipboard.');
      }
    },
    [setError]
  );

  const downloadStory = useCallback(async () => {
    if (!bio && storyRef.current.length === 0) {
      setError('Write a bio or a scene first.');
      return;
    }
    setExporting(true);
    setError(null);
    await runDownloadWithNotice(
      async () => {
        const personaLabel =
          personaId === CUSTOM_ROLEPLAY_PERSONA_ID
            ? toolSettings.customPersona?.trim() || 'Custom'
            : (getRoleplayArchetype(personaId)?.label ?? personaId);
        const toneLabel = ROLEPLAY_TONES.find(entry => entry.id === tone)?.label ?? tone;
        const contentLabel = ROLEPLAY_CONTENT.find(entry => entry.id === content)?.label ?? content;
        return downloadRoleplayStoryBundle({
          bio,
          story: storyRef.current,
          tone: toneLabel,
          content: contentLabel,
          personaLabel,
          film: assembledFilmRef.current,
        });
      },
      setDownloadNote,
      setError,
      'Could not download the story.'
    );
    setExporting(false);
  }, [
    assembledFilmRef,
    bio,
    content,
    personaId,
    setError,
    storyRef,
    tone,
    toolSettings.customPersona,
  ]);

  /** Clear bio/story for the current Cast lead without shelving a separate session. */
  const clearBio = useCallback(() => {
    updateToolSettings({
      bio: undefined,
      story: [],
      rejectedScenes: [],
      scriptLink: undefined,
    });
    setScenes([]);
    setOwnBibleOpen(false);
  }, [setOwnBibleOpen, setScenes, updateToolSettings]);

  /** Clear the scenes, keep the bible. The question is asked in the page (StoryStartOverDialog). */
  const restartStory = useCallback(() => {
    const previousStory = structuredClone(storyRef.current);
    const previousRejected = structuredClone(toolSettings.rejectedScenes ?? []);
    const previousScriptLink = toolSettings.scriptLink;
    // The story cleared: Undo puts it back only while this session is still the open one.
    const clearedOn = sessionRef.current;
    updateToolSettings({ story: [], rejectedScenes: [], scriptLink: undefined });
    setScenes([]);
    if (previousStory.length > 0) {
      undoNotice({
        text: `Cleared ${countOf(previousStory.length, 'scene')} from the story`,
        undo: storyStartOverUndo({
          clearedOn,
          openSessions: () => [sessionRef.current, storedStorySessionId()],
          restore: () =>
            updateToolSettings({
              story: previousStory,
              rejectedScenes: previousRejected,
              scriptLink: previousScriptLink,
            }),
          refuse: text => pushAppToast({ text, tone: 'danger' }),
        }),
      });
    }
  }, [
    sessionRef,
    setScenes,
    storyRef,
    toolSettings.rejectedScenes,
    toolSettings.scriptLink,
    updateToolSettings,
  ]);

  /** Take the last scene back out of the reel — the step before it is open again. */
  const undoLastScene = useCallback(async () => {
    const last = storyRef.current[storyRef.current.length - 1];
    if (!last || !(await confirmAction(roleplayUndoSceneQuestion(last.title)))) {
      return;
    }
    // The reel as it is now: a still that finished while the question was open stays.
    const story = storyRef.current;
    if (story.length === 0) return;
    updateToolSettings({ story: story.slice(0, -1) });
    setScenes([]);
  }, [setScenes, storyRef, updateToolSettings]);

  return {
    undoLastScene,
    exporting,
    selectStillTake,
    fixAreaTargetForBeat,
    setBeatPose,
    selectClipTake,
    copyBeatPrompt,
    downloadStory,
    downloadNote,
    clearBio,
    restartStory,
  };
}
