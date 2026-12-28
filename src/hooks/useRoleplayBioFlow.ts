'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import {
  captureStoryBibleTarget,
  saveFinishedStoryBible,
  storyBibleTargetUnchanged,
} from '@/lib/story/story-bible-write';
import { rememberDraftFields } from '@/lib/app/remember-draft-fields';
import {
  buildRoleplayRequestBody,
  roleplayBioRequestForLead,
  type RoleplayApiPayload,
} from '@/lib/story/roleplay-play-core';
import {
  appendRoleplayStoryBeat,
  lastRoleplayPlotBeat,
  patchRoleplayStoryBeat,
  roleplayIntroScene,
  type RoleplayBio,
  type RoleplayScene,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import type { RoleplayPlayAs } from '@/lib/story/roleplay';
import { storyHasBeat } from '@/lib/story/roleplay-story-write';
import type { RoleplayToolCache } from '@/lib/play/settings';
import type { RoleplayHandFallback } from '@/lib/story/roleplay-hand-note';

const TOOL_ID = 'roleplay';

type UseRoleplayBioFlowOptions = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  activeCharacterId?: string;
  bio?: RoleplayBio;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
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
  setScenes: Dispatch<SetStateAction<RoleplayScene[]>>;
  /**
   * Deals the first hand with what it is (built-in cards said): useRoleplaySceneFlow's
   * showHand, or the phone page's own.
   */
  showHand: (hand: RoleplayScene[], fallback?: RoleplayHandFallback | null) => void;
  setOwnBibleOpen: (open: boolean) => void;
  /** What writing a bible says when a From photo story has no photo (desk wording by default). */
  referenceMissingMessage?: string;
  /** Phone Story plays From photo only: a story it opens is a From photo story. */
  photoOnly?: boolean;
  /**
   * The session Story is on now (useStorySessionGuard). A completed bible for a previous
   * session is saved to its Cast without opening a story in the current session.
   */
  sessionRef?: MutableRefObject<string | undefined>;
};

export function useRoleplayBioFlow({
  storyRef,
  activeCharacterId,
  bio,
  updateToolSettings,
  requestBody,
  commitStill,
  skipStillForClip,
  autoQueue,
  playAsResolved,
  hasReferenceImage,
  setError,
  setScenes,
  showHand,
  setOwnBibleOpen,
  referenceMissingMessage = 'Upload a photo or pick a gallery still first.',
  photoOnly = false,
  sessionRef,
}: UseRoleplayBioFlowOptions) {
  const [bioLoading, setBioLoading] = useState(false);
  const bioRef = useRef(bio);
  useEffect(() => {
    bioRef.current = bio;
  }, [bio]);

  const beginStoryFromBio = useCallback(
    async (nextBio: RoleplayBio) => {
      const intro = roleplayIntroScene(nextBio);
      const writingStory = appendRoleplayStoryBeat([], intro, {
        stillStatus: skipStillForClip ? undefined : 'writing',
      });
      const introBeat = writingStory[writingStory.length - 1];
      updateToolSettings({
        ...(photoOnly ? { playAs: 'photo' as const } : {}),
        bio: nextBio,
        story: writingStory,
        rejectedScenes: [],
      });
      // The write below patches the live reel; it holds the opening scene from now.
      storyRef.current = writingStory;
      rememberDraftFields({
        toolKey: TOOL_ID,
        label: 'Story',
        href: '/story',
        fields: [nextBio.name, nextBio.look],
      });
      if (!introBeat) {
        return;
      }
      try {
        const [stillResponse, scenesResponse] = await Promise.all([
          fetch('/api/roleplay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...requestBody('prompt', intro),
              bio: nextBio,
              story: [],
              rejectedScenes: [],
            }),
          }),
          fetch('/api/roleplay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...requestBody('scenes'),
              bio: nextBio,
              story: writingStory,
              rejectedScenes: [],
            }),
          }).catch(() => null),
        ]);
        const stillData = (await stillResponse.json()) as RoleplayApiPayload;
        if (!stillResponse.ok || !stillData.prompt?.trim()) {
          throw new Error(
            stillData.error ??
              (skipStillForClip
                ? 'Bio saved, but the first clip prompt failed.'
                : 'Bio saved, but the first still failed.')
          );
        }
        const nextStory = await commitStill(stillData, introBeat, nextBio, writingStory, {
          queueStill: autoQueue && !skipStillForClip,
          // Patch the reel as it is then — a start-over meanwhile is not undone.
          liveStory: true,
        });
        if (!storyHasBeat(nextStory, introBeat)) {
          return;
        }
        if (scenesResponse) {
          const scenesData = (await scenesResponse.json()) as RoleplayApiPayload;
          const hand =
            scenesResponse.ok && Array.isArray(scenesData.scenes) ? scenesData.scenes : [];
          showHand(hand, scenesData.fallback);
        } else {
          setScenes([]);
        }
      } catch (err) {
        updateToolSettings({
          story: patchRoleplayStoryBeat(
            storyRef.current,
            introBeat,
            skipStillForClip ? {} : { stillStatus: 'error' }
          ),
        });
        throw err;
      }
    },
    [
      autoQueue,
      commitStill,
      photoOnly,
      requestBody,
      skipStillForClip,
      setScenes,
      showHand,
      storyRef,
      updateToolSettings,
    ]
  );

  const writeBio = useCallback(
    async (options?: {
      /** Starting over for the same Cast lead: the new bible keeps this name. */
      characterName?: string;
    }) => {
      if (playAsResolved === 'photo' && !hasReferenceImage) {
        setError(referenceMissingMessage);
        return;
      }
      setBioLoading(true);
      setError(null);
      const writtenFor = sessionRef?.current;
      const target = captureStoryBibleTarget(writtenFor, activeCharacterId);
      const originalBio = JSON.stringify(bioRef.current);
      try {
        const response = await fetch('/api/roleplay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            roleplayBioRequestForLead(requestBody('bio'), options?.characterName)
          ),
        });
        const data = (await response.json()) as RoleplayApiPayload;
        if (!response.ok || !data.bio) {
          throw new Error(data.error ?? 'Could not write a bio.');
        }
        if (sessionRef && sessionRef.current !== writtenFor) {
          const result = saveFinishedStoryBible(target, data.bio);
          pushSystemTrayMessage({
            always: true,
            text:
              result === 'saved'
                ? 'The new bible was saved on the original Cast. Your current story was left as it was.'
                : result === 'changed'
                  ? 'The original Cast’s bible changed while writing. The new bible was not saved.'
                  : 'The original Cast is no longer available. The new bible was not saved.',
            tone: result === 'saved' ? 'success' : 'warning',
            ttlMs: 0,
          });
          return;
        }
        if (
          (target && !storyBibleTargetUnchanged(target)) ||
          JSON.stringify(bioRef.current) !== originalBio
        ) {
          setError('The bible changed while writing. The new bible was not saved.');
          return;
        }
        await beginStoryFromBio(data.bio);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not write a bio.');
      } finally {
        setBioLoading(false);
      }
    },
    [
      activeCharacterId,
      beginStoryFromBio,
      hasReferenceImage,
      playAsResolved,
      referenceMissingMessage,
      requestBody,
      sessionRef,
      setError,
    ]
  );

  const applyOwnBible = useCallback(
    async (nextBio: RoleplayBio) => {
      if (playAsResolved === 'photo' && !hasReferenceImage) {
        setError(referenceMissingMessage);
        return;
      }
      setError(null);
      const hasPlot = Boolean(lastRoleplayPlotBeat(storyRef.current));
      if (hasPlot || storyRef.current.length > 0) {
        updateToolSettings({ bio: nextBio });
        setOwnBibleOpen(false);
        return;
      }
      setBioLoading(true);
      try {
        await beginStoryFromBio(nextBio);
        setOwnBibleOpen(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not start from this bible.');
      } finally {
        setBioLoading(false);
      }
    },
    [
      beginStoryFromBio,
      hasReferenceImage,
      playAsResolved,
      referenceMissingMessage,
      setError,
      setOwnBibleOpen,
      storyRef,
      updateToolSettings,
    ]
  );

  return { bioLoading, writeBio, applyOwnBible };
}
