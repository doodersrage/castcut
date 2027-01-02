'use client';

import {
  useCallback,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { activeStoryCastId } from '@/lib/story/late-send';
import { noteStillWrittenHere, stillWriteEnded } from '@/hooks/roleplay/story-beat-edit';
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
import { dropUnwrittenListedScene } from '@/lib/story/roleplay-library';
import type { RoleplayToolCache } from '@/lib/play/settings';
import {
  roleplayHandNote,
  roleplayHandNoteFor,
  type RoleplayHandFallback,
  type RoleplayHandNote,
} from '@/lib/story/roleplay-hand-note';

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
    options: { queueStill: boolean; liveStory?: boolean; askedCast: string | null }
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
  /**
   * The note that goes with those cards (built-in ones in the hand), when the page keeps the
   * cards itself: its bible flow deals the first hand and says it there.
   */
  handNoteState?: [RoleplayHandNote | null, Dispatch<SetStateAction<RoleplayHandNote | null>>];
  /** What picking a card says when a From photo story has no photo (desk wording by default). */
  referenceMissingMessage?: string;
  /**
   * The session Story is on now (useStorySessionGuard). Cards rolled for a lead who is no
   * longer the one playing are not shown — picking one put her scene into the new lead's story.
   */
  sessionRef?: MutableRefObject<string | undefined>;
  /** A first scene can't be written yet (useStoryFirstScene). */
  firstSceneWaits?: () => boolean;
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
  handNoteState,
  referenceMissingMessage = 'Upload a photo or pick a gallery still first.',
  sessionRef,
  firstSceneWaits,
}: UseRoleplaySceneFlowOptions) {
  const ownScenes = useState<RoleplayScene[]>([]);
  const [scenes, setScenes] = scenesState ?? ownScenes;
  const [scenesLoading, setScenesLoading] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  /** Built-in cards in this hand where the LLM's should be (no silent fallbacks): said with it. */
  const ownNote = useState<RoleplayHandNote | null>(null);
  const [rollNote, setRollNote] = handNoteState ?? ownNote;
  const scenesNote = roleplayHandNoteFor(scenes, rollNote);
  /** Every hand dealt from a `scenes` reply goes through here: the cards and what they are. */
  const showHand = useCallback(
    (
      hand: RoleplayScene[],
      fallback?: RoleplayHandFallback | null,
      options?: { factsMissing?: boolean }
    ) => {
      setScenes(hand);
      setRollNote(roleplayHandNote(hand, fallback, options));
    },
    [setRollNote, setScenes]
  );

  const rememberRejectedScenes = useCallback(
    (offered: RoleplayScene[], chosen?: RoleplayScene | null) => {
      const next = mergeRoleplayRejectedScenes(rejectedScenesMemory, offered, chosen);
      updateToolSettings({ rejectedScenes: next });
      return next;
    },
    [rejectedScenesMemory, updateToolSettings]
  );

  const rollScenes = useCallback(async () => {
    if (firstSceneWaits?.()) return;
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
      showHand(Array.isArray(data.scenes) ? data.scenes : [], data.fallback);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not roll scenes.');
    } finally {
      setScenesLoading(false);
    }
  }, [
    bio,
    firstSceneWaits,
    rememberRejectedScenes,
    requestBody,
    scenes,
    sessionRef,
    setError,
    setScenes,
    showHand,
    storyRef,
  ]);

  const writeStoryFacts = useCallback(
    async (story: RoleplayStoryBeat[]): Promise<string> => {
      try {
        const response = await fetch('/api/roleplay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // The facts written through the scene before this pick travel as storyFacts.
          body: JSON.stringify({ ...requestBody('scenes'), action: 'facts', story }),
        });
        const payload = (await response.json().catch(() => ({}))) as { facts?: unknown };
        return response.ok && typeof payload.facts === 'string' ? payload.facts.trim() : '';
      } catch (err) {
        console.warn('Story: the facts section could not be written', err);
        return '';
      }
    },
    [requestBody]
  );

  const playScene = useCallback(
    async (scene: RoleplayScene) => {
      if (firstSceneWaits?.()) return;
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
      const playedIn = sessionRef?.current;
      const askedCast = activeStoryCastId() ?? null;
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
      if (!skipStillForClip) noteStillWrittenHere(beat);
      try {
        const data = await requestRoleplayStillPrompt(requestBody('prompt', playing));
        // Patched into the reel as it is when the write finishes: while the scene was written,
        // stills finished and pose checks landed on the other scenes — the snapshot taken here
        // would put them back.
        const nextStory = await commitStill(data, beat, bio, writingStory, {
          queueStill: autoQueue && !skipStillForClip,
          liveStory: true,
          askedCast,
        });
        // Taken back or started over meanwhile: no next cards for a story that moved on.
        if (!storyHasBeat(nextStory, beat)) {
          return;
        }
        if (roleplayStoryPhase(nextStory) === 'complete') {
          setScenes([]);
          return;
        }
        // The story's facts section, written once per pick and kept with the story (Story item 5).
        // If it can't be written, the next hand is dealt without facts rather than with old ones.
        const storyFacts = await writeStoryFacts(nextStory);
        if (!storyHasBeat(storyRef.current, beat)) {
          return;
        }
        if (storyFacts) {
          updateToolSettings({ storyFacts: { text: storyFacts, throughAt: beat.at } });
        }
        const nextScenes = await fetch('/api/roleplay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...requestBody('scenes'),
            story: nextStory,
            rejectedScenes,
            storyFacts: storyFacts || undefined,
          }),
        });
        // The scene is written and kept from here: a reply that isn't JSON (a 502 page) is the
        // next cards failing, not the play.
        const nextPayload = (await nextScenes.json().catch(() => ({}))) as RoleplayApiPayload;
        if (!storyHasBeat(storyRef.current, beat)) {
          return;
        }
        if (nextScenes.ok && Array.isArray(nextPayload.scenes)) {
          showHand(nextPayload.scenes, nextPayload.fallback, { factsMissing: !storyFacts });
        } else {
          // The old hand holds the card just played: cleared, so it can't be played twice, and
          // the button reads "Roll four scenes" as the message says.
          setScenes([]);
          setError(
            `Scene played; the next cards could not be dealt: ${
              nextPayload.error?.trim() || 'no cards came back'
            }. Roll again.`
          );
        }
      } catch (err) {
        dropUnwrittenListedScene(playedIn, beat);
        updateToolSettings({ story: storyWithoutUnwrittenBeat(storyRef.current, beat) });
        setError(err instanceof Error ? err.message : 'Could not play that scene.');
      } finally {
        if (!skipStillForClip) stillWriteEnded(beat);
        setPlayingId(null);
      }
    },
    [
      autoQueue,
      bio,
      commitStill,
      firstSceneWaits,
      hasReferenceImage,
      playAsResolved,
      referenceMissingMessage,
      rememberRejectedScenes,
      requestBody,
      scenes,
      sessionRef,
      setScenes,
      showHand,
      skipStillForClip,
      setError,
      storyRef,
      updateToolSettings,
      writeStoryFacts,
    ]
  );

  return {
    scenes,
    setScenes,
    scenesLoading,
    scenesNote,
    showHand,
    playingId,
    rollScenes,
    playScene,
  };
}
