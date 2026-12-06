'use client';

import {
  useCallback,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  buildRoleplayRequestBody,
  requestRoleplayStillPrompt,
  type RoleplayApiPayload,
} from '@/lib/story/roleplay-play-core';
import {
  appendRoleplayStoryBeat,
  mergeRoleplayRejectedScenes,
  roleplayStoryPhase,
  type RoleplayBio,
  type RoleplayScene,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import type { RoleplayPlayAs } from '@/lib/story/roleplay';
import { storyHasBeat, storyWithoutUnwrittenBeat } from '@/lib/story/roleplay-story-write';
import type { RoleplayToolCache } from '@/lib/play/settings';

type UseRoleplaySceneFlowOptions = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  bio: RoleplayBio | undefined;
  rejectedScenesMemory: RoleplayScene[];
  requestBody: (
    action: 'bio' | 'scenes' | 'prompt',
    situation?: RoleplayScene
  ) => ReturnType<typeof buildRoleplayRequestBody>;
  commitStill: (
    data: RoleplayApiPayload,
    beat: RoleplayStoryBeat,
    bio: RoleplayBio,
    writingStory: RoleplayStoryBeat[],
    options: { queueStill: boolean; liveStory?: boolean }
  ) => Promise<RoleplayStoryBeat[]>;
  skipStillForClip: boolean;
  autoQueue: boolean;
  playAsResolved: RoleplayPlayAs;
  hasReferenceImage: boolean;
  setError: (value: string | null) => void;
  /**
   * The offered cards, when the page keeps them itself (phone Story: its request body and bible
   * flow read them). Without it the flow keeps its own.
   */
  scenesState?: [RoleplayScene[], Dispatch<SetStateAction<RoleplayScene[]>>];
  /** What picking a card says when a From photo story has no photo (desk wording by default). */
  referenceMissingMessage?: string;
  /**
   * The session Story is on now (useStorySessionGuard). Cards rolled for a lead who is no
   * longer the one playing are not shown — picking one put her scene into the new lead's story.
   */
  sessionRef?: MutableRefObject<string | undefined>;
};

export function useRoleplaySceneFlow({
  storyRef,
  updateToolSettings,
  bio,
  rejectedScenesMemory,
  requestBody,
  commitStill,
  skipStillForClip,
  autoQueue,
  playAsResolved,
  hasReferenceImage,
  setError,
  scenesState,
  referenceMissingMessage = 'Upload a photo or pick a gallery still first.',
  sessionRef,
}: UseRoleplaySceneFlowOptions) {
  const ownScenes = useState<RoleplayScene[]>([]);
  const [scenes, setScenes] = scenesState ?? ownScenes;
  const [scenesLoading, setScenesLoading] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  /** Built-in cards in this hand where the LLM's should be (no silent fallbacks): said with it. */
  const [rollNote, setRollNote] = useState<{ ids: string; text: string } | null>(null);
  const handIds = scenes.map(scene => scene.id).join('|');
  const scenesNote = rollNote && rollNote.ids === handIds ? rollNote.text : null;

  const rememberRejectedScenes = useCallback(
    (offered: RoleplayScene[], chosen?: RoleplayScene | null) => {
      const next = mergeRoleplayRejectedScenes(rejectedScenesMemory, offered, chosen);
      updateToolSettings({ rejectedScenes: next });
      return next;
    },
    [rejectedScenesMemory, updateToolSettings]
  );

  const rollScenes = useCallback(async () => {
    if (!bio) {
      setError('Write a bio first — the scenes need someone to happen to.');
      return;
    }
    if (roleplayStoryPhase(storyRef.current) === 'complete') {
      setScenes([]);
      return;
    }
    setScenesLoading(true);
    setError(null);
    try {
      const rejectedScenes = rememberRejectedScenes(scenes);
      const rolledFor = sessionRef?.current;
      const response = await fetch('/api/roleplay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...requestBody('scenes'),
          rejectedScenes,
        }),
      });
      const data = (await response.json()) as RoleplayApiPayload;
      if (!response.ok) {
        throw new Error(data.error ?? 'Could not roll scenes.');
      }
      // Another lead is playing now: these cards were written for the one before.
      if (sessionRef && sessionRef.current !== rolledFor) {
        return;
      }
      const hand = Array.isArray(data.scenes) ? data.scenes : [];
      setScenes(hand);
      const fell = data.fallback;
      setRollNote(
        fell && fell.cards > 0
          ? {
              ids: hand.map(scene => scene.id).join('|'),
              text: `Built-in cards: ${
                fell.cards === fell.of ? `all ${fell.of}` : `${fell.cards} of ${fell.of}`
              }, not the LLM’s — ${fell.reason}.`,
            }
          : null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not roll scenes.');
    } finally {
      setScenesLoading(false);
    }
  }, [bio, rememberRejectedScenes, requestBody, scenes, sessionRef, setError, setScenes, storyRef]);

  const playScene = useCallback(
    async (scene: RoleplayScene) => {
      if (!bio) {
        setError('Write a bio first.');
        return;
      }
      if (playAsResolved === 'photo' && !hasReferenceImage) {
        setError(referenceMissingMessage);
        return;
      }
      if (roleplayStoryPhase(storyRef.current) === 'complete') {
        setError('This story already ended. Restart to play another.');
        return;
      }
      setPlayingId(scene.id);
      setError(null);
      const playing: RoleplayScene =
        roleplayStoryPhase(storyRef.current) === 'finale' ? { ...scene, kind: 'ending' } : scene;
      const rejectedScenes = rememberRejectedScenes(scenes, playing);
      const writingStory = appendRoleplayStoryBeat(storyRef.current, playing, {
        stillStatus: skipStillForClip ? undefined : 'writing',
      });
      const beat = writingStory[writingStory.length - 1];
      if (!beat) {
        setPlayingId(null);
        return;
      }
      updateToolSettings({ story: writingStory, rejectedScenes });
      // The reel the write patches when it finishes is the live one (see below); it holds the
      // new scene from now, not from the next render.
      storyRef.current = writingStory;
      try {
        const data = await requestRoleplayStillPrompt(requestBody('prompt', playing));
        // Patched into the reel as it is when the write finishes: while the scene was written,
        // stills finished and pose checks landed on the other scenes — the snapshot taken here
        // would put them back.
        const nextStory = await commitStill(data, beat, bio, writingStory, {
          queueStill: autoQueue && !skipStillForClip,
          liveStory: true,
        });
        // Taken back or started over meanwhile: no next cards for a story that moved on.
        if (!storyHasBeat(nextStory, beat)) {
          return;
        }
        if (roleplayStoryPhase(nextStory) === 'complete') {
          setScenes([]);
          return;
        }
        const nextScenes = await fetch('/api/roleplay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...requestBody('scenes'),
            story: nextStory,
            rejectedScenes,
          }),
        });
        const nextPayload = (await nextScenes.json()) as RoleplayApiPayload;
        if (!storyHasBeat(storyRef.current, beat)) {
          return;
        }
        if (nextScenes.ok && Array.isArray(nextPayload.scenes)) {
          setScenes(nextPayload.scenes);
        }
      } catch (err) {
        updateToolSettings({ story: storyWithoutUnwrittenBeat(storyRef.current, beat) });
        setError(err instanceof Error ? err.message : 'Could not play that scene.');
      } finally {
        setPlayingId(null);
      }
    },
    [
      autoQueue,
      bio,
      commitStill,
      hasReferenceImage,
      playAsResolved,
      referenceMissingMessage,
      rememberRejectedScenes,
      requestBody,
      scenes,
      setScenes,
      skipStillForClip,
      setError,
      storyRef,
      updateToolSettings,
    ]
  );

  return {
    scenes,
    setScenes,
    scenesLoading,
    scenesNote,
    playingId,
    rollScenes,
    playScene,
  };
}
