'use client';

import { useCallback, useEffect, useState } from 'react';
import type { DayPlannerToolOrchestrationCore } from '@/hooks/day-planner/useDayPlannerToolOrchestrationCore';
import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import { resolveCastPlatePrepareModelFetched } from '@/lib/cast/plate-prepare';
import { probeImageUrlDimensions } from '@/lib/storage/browser-image-dimensions';
import { fetchComfyObjectInfoNodeTypesCached } from '@/lib/comfyui/object-info-cache';
import { galleryEntryPrimaryViewUrl, loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import {
  activeDayEndPose,
  buildDayEndPoseEditPrompt,
  DAY_END_POSE_EDIT_NEGATIVE,
  dayEndPoseSupported,
  type DayEndPose,
} from '@/lib/day/end-pose';
import { dayPartnerNoun } from '@/lib/day/partner';
import { endPoseClearSteps } from '@/lib/day/end-pose-clear';
import { SAY_THE_POSE } from '@/lib/day/short-action-reasons';
import {
  CLEAR_END_POSE_QUESTION,
  CLEARED_END_POSE_NOTICE,
  NEWER_END_POSE_NOTICE,
} from '@/lib/day/short-loss-questions';
import { pushAppToast } from '@/lib/app/toast';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import {
  dayStillsCachePatch,
  normalizeDayMood,
  upsertDaySlotStill,
  type DaySlotId,
} from '@/lib/day/planner';
import { DEFAULT_VIDEO_TOOL_CACHE, loadToolSettings } from '@/lib/settings/cache';
import { dayClipEngineFor, type DayClipVideoSettings } from '@/lib/day/clip-engine';

/**
 * The engine a Day slot's clip queues on: the Video tool's pick, except two-person adult
 * stills, which stay on WAN (clipEngineForShot).
 */
export function resolveDayClipEngine(input: {
  stillPromptId?: string;
  dayMood?: string | null;
  sharedModel?: string;
  /** The slot has a spoken line — a talking clip, LTX-2.5 unless two-person adult. */
  speaking?: boolean;
}): string {
  const parentEntry = input.stillPromptId
    ? loadComfyGallery().find(entry => entry.promptId === input.stillPromptId)
    : undefined;
  return dayClipEngineFor({
    stillPrompt: parentEntry?.prompt,
    dayMood: input.dayMood,
    sharedModel: input.sharedModel,
    speaking: input.speaking,
    video: loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE) as DayClipVideoSettings,
  });
}

/**
 * Day "End pose" (day-end-pose.ts): pick another finished still as the frame the slot's clip
 * lands on, or re-pose the start still with a short same-camera edit; Animate then queues a
 * first+last-frame clip. Hidden when this ComfyUI lacks the node for the clip's engine.
 */
export function useDayEndPose(ctx: DayPlannerToolOrchestrationCore) {
  const { actions, character, shared, stills, stillsRef, toolSettings, updateToolSettings } = ctx;
  const [nodeTypes, setNodeTypes] = useState<ReadonlySet<string> | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [reposingSlotId, setReposingSlotId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchComfyObjectInfoNodeTypesCached()
      .then(types => {
        if (!cancelled) setNodeTypes(types);
      })
      .catch(() => {
        /* no ComfyUI — End pose stays hidden */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(
    (slotId: DaySlotId, endPose: DayEndPose | undefined) => {
      const next = upsertDaySlotStill(stillsRef.current, { slotId, endPose });
      stillsRef.current = next;
      updateToolSettings(dayStillsCachePatch(next, shared.activeCharacterId));
    },
    [shared.activeCharacterId, stillsRef, updateToolSettings]
  );

  const endPoseSupportedFor = useCallback(
    (slotId: string) => {
      const still = stills.find(entry => entry.slotId === slotId);
      const engine = resolveDayClipEngine({
        stillPromptId: still?.promptId,
        dayMood: toolSettings.dayMood,
        sharedModel: shared.model,
      });
      return dayEndPoseSupported(engine, nodeTypes);
    },
    [nodeTypes, shared.model, stills, toolSettings.dayMood]
  );

  const pickEndPoseStill = useCallback(
    (slotId: DaySlotId, fromSlotId: DaySlotId) => {
      const start = stillsRef.current.find(entry => entry.slotId === slotId);
      const from = stillsRef.current.find(entry => entry.slotId === fromSlotId);
      const imageUrl = from?.status === 'completed' ? from.imageUrl?.trim() : '';
      if (!imageUrl) return;
      setStatus(null);
      save(slotId, {
        imageUrl,
        source: 'still',
        fromSlotId,
        ...(start?.promptId ? { forTake: start.promptId } : {}),
      });
    },
    [save, stillsRef]
  );

  const clearEndPose = useCallback(
    (slotId: DaySlotId) => {
      setStatus(null);
      // A re-pose render can be the only link to its picture: Clear acts with Undo (or asks
      // first with notices off).
      void loseWithUndo({
        ...endPoseClearSteps({
          slotId,
          read: id => stillsRef.current.find(entry => entry.slotId === id)?.endPose,
          save,
          onSkipped: () => void pushAppToast({ text: NEWER_END_POSE_NOTICE }),
        }),
        text: CLEARED_END_POSE_NOTICE,
        ask: CLEAR_END_POSE_QUESTION,
      });
    },
    [save, stillsRef]
  );

  const reposeEndPose = useCallback(
    async (slotId: DaySlotId, poseWords: string) => {
      const words = poseWords.trim();
      const start = stillsRef.current.find(entry => entry.slotId === slotId);
      const imageUrl = start?.status === 'completed' ? start.imageUrl?.trim() : '';
      if (!words || !imageUrl) {
        setStatus(words ? 'That still isn’t ready yet.' : SAY_THE_POSE);
        return;
      }
      const forTake = start?.promptId;
      setReposingSlotId(slotId);
      setStatus('Re-posing the still…');
      try {
        const noun = dayPartnerNoun(character ?? {});
        const parentEntry = forTake
          ? loadComfyGallery().find(entry => entry.promptId === forTake)
          : undefined;
        // The Prepare plate edit's settings: Edit 2511, keep framing, no face lock re-inject —
        // at the still's own shape (the square sidebar latent made a portrait still 1328² and
        // wider, so the clip cut to it instead of moving there).
        const size = await probeImageUrlDimensions(imageUrl).catch(() => null);
        const promptId = await actions.sendComfyUi(
          buildDayEndPoseEditPrompt(words, noun),
          undefined,
          undefined,
          {
            inputImageUrl: imageUrl,
            identityLock: false,
            queueModel: await resolveCastPlatePrepareModelFetched(shared.model),
            queueTool: 'fitting',
            turboEditStrength: 'balanced',
            preserveInputAspect: true,
            ...(size ? { castPlateReference: true, figurePixelSize: size } : {}),
            explicitNegative: DAY_END_POSE_EDIT_NEGATIVE,
            queueHints: '',
            parentGalleryEntryId: parentEntry?.id,
            characterId: shared.activeCharacterId,
            lookId: shared.activeLookId ?? character?.activeLookId,
            sourceImageUrl: imageUrl,
            rating: normalizeDayMood(toolSettings.dayMood),
            repeatOf: forTake,
          }
        );
        const id = typeof promptId === 'string' ? promptId.trim() : '';
        if (!id) {
          setStatus('ComfyUI did not accept the re-pose edit — is it running?');
          return;
        }
        const [entry] = await waitForGalleryPromptIds([id], {
          timeoutMs: 5 * 60_000,
          pollMs: 2_500,
        });
        const resultUrl = entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '';
        if (!resultUrl) {
          setStatus('The re-pose edit did not finish — no end pose set.');
          return;
        }
        // The slot was requeued meanwhile: this edit belongs to the old take.
        const current = stillsRef.current.find(entry => entry.slotId === slotId);
        if (forTake && current?.promptId !== forTake) {
          setStatus('Re-pose discarded — the still changed meanwhile.');
          return;
        }
        save(slotId, {
          imageUrl: resultUrl,
          source: 'edit',
          poseWords: words,
          ...(forTake ? { forTake } : {}),
        });
        setStatus('End pose ready — Animate to move into it.');
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Could not re-pose that still.');
      } finally {
        setReposingSlotId(null);
      }
    },
    [actions, character, save, shared, stillsRef, toolSettings.dayMood]
  );

  const activeEndPoseFor = useCallback(
    (slotId: string) => activeDayEndPose(stills.find(entry => entry.slotId === slotId)),
    [stills]
  );

  return {
    endPoseStatus: status,
    endPoseReposingSlotId: reposingSlotId,
    endPoseSupportedFor,
    activeEndPoseFor,
    pickEndPoseStill,
    clearEndPose,
    reposeEndPose,
  };
}
