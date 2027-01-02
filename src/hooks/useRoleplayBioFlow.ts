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
import { activeStoryCastId } from '@/lib/story/late-send';
import { noteStillWrittenHere, stillWriteEnded } from '@/hooks/roleplay/story-beat-edit';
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
import { mayClearStory, storyClearWaits } from '@/lib/story/may-clear-story';
import {
  castOfStorySession,
  clearListedScenes,
  saveLateBible,
  watchOpenBible,
} from '@/lib/story/roleplay-library';
import { sayBibleNotUsed, sayLateBible, storyNotChecked } from '@/lib/story/story-notices';
import { storyHasBeat } from '@/lib/story/roleplay-story-write';
import { askedStory, isAskedStory, isStillAskedStory } from '@/lib/story/story-question';
import type { RoleplayToolCache } from '@/lib/play/settings';
import type { RoleplayHandFallback } from '@/lib/story/roleplay-hand-note';

const TOOL_ID = 'roleplay';

type UseRoleplayBioFlowOptions = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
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
    options: { queueStill: boolean; liveStory?: boolean; askedCast: string | null }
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
   * The session Story is on now (useStorySessionGuard). A bible written for a lead who is no
   * longer the one playing is not started — it would open in the new lead's session. It goes on
   * its own Cast.
   */
  sessionRef?: MutableRefObject<string | undefined>;
  /** A first scene can't be written yet (useStoryFirstScene): a new bible begins with one. */
  firstSceneWaits?: () => boolean;
};

export function useRoleplayBioFlow({
  storyRef,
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
  firstSceneWaits,
}: UseRoleplayBioFlowOptions) {
  const [bioLoading, setBioLoading] = useState(false);
  const leftRef = useRef(false);
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);

  const beginStoryFromBio = useCallback(
    async (nextBio: RoleplayBio, askedCast: string | null) => {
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
      if (!skipStillForClip) noteStillWrittenHere(introBeat);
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
          askedCast,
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
      } finally {
        if (!skipStillForClip) stillWriteEnded(introBeat);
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
      if (firstSceneWaits?.() || storyClearWaits()) return;
      if (playAsResolved === 'photo' && !hasReferenceImage) {
        setError(referenceMissingMessage);
        return;
      }
      const open = () => ({ sessionId: sessionRef?.current, story: storyRef.current });
      const writtenFor = sessionRef?.current;
      // The scenes the person saw as they asked, also when the server's answer is waited for.
      const asked = askedStory(open());
      const askedCast = activeStoryCastId() ?? null;
      const bibleCast = castOfStorySession(writtenFor ?? '');
      const bibleChanged = watchOpenBible(bibleCast);
      const may = mayClearStory(open);
      if (may !== true && !(await may)) return;
      setBioLoading(true);
      setError(null);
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
        const now = { sessionId: sessionRef?.current, story: storyRef.current };
        // A story getting its first id is the same story; one that is a Cast's is another.
        const sameStory = writtenFor
          ? now.sessionId === writtenFor
          : !castOfStorySession(now.sessionId ?? '') && isAskedStory(asked, now);
        if (sessionRef && !sameStory && now.sessionId !== writtenFor) {
          // Another one was opened while it was written: this bible is the previous lead's.
          if (bibleCast) sayLateBible(bibleCast.name, saveLateBible(bibleCast, data.bio));
          else sayBibleNotUsed();
          return;
        }
        if (leftRef.current && bibleCast) {
          const outcome = saveLateBible(bibleCast, data.bio);
          if (outcome !== 'saved' || !isStillAskedStory(asked, now)) {
            sayLateBible(bibleCast.name, outcome);
            return;
          }
        }
        if (!isStillAskedStory(asked, now)) {
          throw new Error(
            'The story has changed since, so its scenes were kept. The new bible was not used.'
          );
        }
        if (!leftRef.current && bibleChanged()) {
          throw new Error('The bible has changed since, so the new one was not used.');
        }
        if (firstSceneWaits?.()) {
          // Left: it is on the Cast by now.
          if (leftRef.current && bibleCast) sayLateBible(bibleCast.name, 'saved');
          else
            throw new Error(`${storyNotChecked(now.sessionId ?? '')} The new bible was not used.`);
          return;
        }
        // Only now: had the writer failed, the story would still be there.
        clearListedScenes(sessionRef?.current, storyRef.current);
        await beginStoryFromBio(data.bio, askedCast);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not write a bio.');
      } finally {
        setBioLoading(false);
      }
    },
    [
      beginStoryFromBio,
      firstSceneWaits,
      hasReferenceImage,
      playAsResolved,
      referenceMissingMessage,
      requestBody,
      sessionRef,
      setError,
      storyRef,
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
      if (firstSceneWaits?.()) return;
      setBioLoading(true);
      try {
        await beginStoryFromBio(nextBio, activeStoryCastId() ?? null);
        setOwnBibleOpen(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not start from this bible.');
      } finally {
        setBioLoading(false);
      }
    },
    [
      beginStoryFromBio,
      firstSceneWaits,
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
