'use client';

import {
  castPartnerExtendFields,
  castVoiceExtendFields,
  ensureCastVoiceClip,
} from '@/lib/cast/voice';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DayPlannerToolOrchestrationCore } from '@/hooks/day-planner/useDayPlannerToolOrchestrationCore';
import type { ClipExtendChoice } from '@/components/ClipExtendSheet';
import { pushAppToast } from '@/lib/app/toast';
import { castVideoReferences } from '@/lib/character/plate';
import {
  castReferencesForExtend,
  clipExtendProgressNote,
  extendFacesNote,
  extendKeyframeUncheckedNote,
  extendRestoreSkippedNote,
  startClipExtend,
  waitForClipExtend,
  type ClipExtendRequest,
} from '@/lib/clip/extend';
import { keepClipInGallery } from '@/lib/clip/gallery-keep';
import { sceneTakeNotSaved } from '@/lib/story/scene-take-notices';
import {
  extendClipGalleryChecks,
  extendLinesHeardWrongNote,
  extendGalleryQueueNotes,
  extendReferenceDropNote,
} from '@/lib/clip/extend-references';
import { upsertDaySlotStill, type DaySlot, type DaySlotStill } from '@/lib/day/planner';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import { loadSettingsCache } from '@/lib/settings/cache';
import { spokenLineHeat } from '@/lib/audio/spoken-line';
import { dayTalkExtendBySec, pendingDialogueStep } from '@/lib/day/clip-length';

/**
 * Day "Make it 30 s": the slot's finished clip grows to about 30 seconds in chained segments
 * (clip-extend-server.ts). The job id is kept on the slot's still, so leaving the page or
 * reloading picks the job up again; the long MP4 is kept in the Gallery and replaces the slot's
 * clip (the short one stays in the Gallery too). One clip at a time; a few minutes. Longer
 * dialogue picked in the Animate sheet (DaySlotStill.pendingDialogue) starts here once its first
 * clip lands.
 */
/** Which clip a still shows: its clip job (stable across URL rewrites), else the URL. */
function clipIdentity(still: DaySlotStill): string {
  return still.clipPromptId?.trim() || still.clipUrl?.trim() || '';
}

export function useDayExtendClip(ctx: DayPlannerToolOrchestrationCore) {
  const { slots, stillsRef, toolSettings, updateToolSettings } = ctx;
  const leadIsMan = ctx.character?.traits?.sex === 'man';
  const dayMood = toolSettings.dayMood;
  const [extending, setExtending] = useState<{ slotId: string; note: string } | null>(null);
  const [extendResult, setExtendResult] = useState<{ slotId: string; text: string } | null>(null);
  const watchingRef = useRef<string | null>(null);

  /** The slot's clip and scene for "Make it 30 s" (null without a finished clip). */
  const extendRequestFor = useCallback(
    (slot: DaySlot): Omit<ClipExtendRequest, 'direction' | 'beats'> | null => {
      const still = stillsRef.current.find(entry => entry.slotId === slot.id);
      const clipUrl = still?.clipStatus === 'completed' ? still.clipUrl?.trim() : '';
      if (!still || !clipUrl) return null;
      return {
        clipUrl,
        // The job that rendered the clip (its WAN graph is replayed), not a kept copy's entry.
        clipPromptId: still.clipRenderPromptId ?? still.clipPromptId,
        scene: slot.sceneHints?.trim() || still.beatKey?.trim() || slot.label,
        setting: slot.location,
        heat: spokenLineHeat(dayMood),
        // The Cast's face and plate for H3's reference model (M11): used when ComfyUI has it.
        ...castReferencesForExtend(
          { ...castVideoReferences(ctx.character), outfit: still.dressedPlateUrl },
          ctx.character?.traits?.sex === 'man' ? 'man' : 'woman'
        ),
        // Talking H3 parts speak in the Cast's kept voice (M11 T16), the same from clip to clip.
        // A recorded voice (no clip): its sample alone.
        ...castVoiceExtendFields(ctx.character?.id),
      };
    },
    [ctx.character, dayMood, stillsRef]
  );

  const patchStill = useCallback(
    (slotId: string, patch: Partial<DaySlotStill>) => {
      const latest = stillsRef.current.find(entry => entry.slotId === slotId);
      if (!latest) return;
      const next = upsertDaySlotStill(stillsRef.current, { ...latest, ...patch });
      // At once, so a patch right after this one (or the pending-dialogue effect) sees it.
      stillsRef.current = next;
      updateToolSettings({ stills: next });
    },
    [stillsRef, updateToolSettings]
  );

  /** Wait for the slot's job and put the long clip in place. Resolves to an error, or null. */
  const finishJob = useCallback(
    async (slotId: string, jobId: string, fromClip: string, prompt: string) => {
      if (watchingRef.current) return 'Already making a clip longer — one at a time.';
      watchingRef.current = slotId;
      setExtending({ slotId, note: 'Making it longer…' });
      try {
        const job = await waitForClipExtend(jobId, {
          onProgress: progress => setExtending({ slotId, note: clipExtendProgressNote(progress) }),
        });
        // A part whose face drifted (M11 T4): said, whatever page started it.
        const faces = extendFacesNote(job.faces);
        if (faces) pushAppToast({ text: faces, tone: 'warning' });
        const latest = stillsRef.current.find(entry => entry.slotId === slotId);
        // Same clip = same job id (the gallery sync may rewrite the URL of the same clip).
        if (!latest || clipIdentity(latest) !== fromClip) {
          patchStill(slotId, { extendJobId: undefined });
          return 'The clip changed while it was being made longer — try again.';
        }
        setExtending({ slotId, note: 'Saving to the Gallery…' });
        // The keyframe checks, and the Cast's pictures its parts were made without (2026-12-09).
        const keyframeChecks = extendClipGalleryChecks(job);
        const referenceDrops = extendReferenceDropNote(job);
        if (referenceDrops) pushAppToast({ text: referenceDrops, tone: 'warning' });
        // A keyframe a check couldn't look at is not clean: said, whatever page started it.
        const keyframeUnchecked = extendKeyframeUncheckedNote(job.keyframeUnchecked);
        if (keyframeUnchecked) pushAppToast({ text: keyframeUnchecked, tone: 'warning' });
        // A start frame left unrestored between parts, and why (#373).
        const restoreSkipped = extendRestoreSkippedNote(job);
        if (restoreSkipped) pushAppToast({ text: restoreSkipped, tone: 'warning' });
        // The talking parts not in the kept voice, for want of H3's reference model (#418): said,
        // and in the kept clip's notes.
        if (job.voiceFallback?.trim()) {
          pushAppToast({ text: job.voiceFallback.trim(), tone: 'warning' });
        }
        // A part that never said its line (#240): said, and on its Gallery checks above.
        const linesHeardWrong = extendLinesHeardWrongNote(
          job.linesHeardWrong,
          job.linesUnheard,
          job.wordlessParts
        );
        if (linesHeardWrong) pushAppToast({ text: linesHeardWrong, tone: 'warning' });
        // A last frame that couldn't be looked at (#417): what the parts were made for, and why.
        if (job.shotUnread?.trim()) pushAppToast({ text: job.shotUnread.trim(), tone: 'warning' });
        // Parts made with LTX-2.5 because the first clip's graph was missing (#389): said, and in
        // the kept clip's notes.
        if (job.engineFallback?.trim()) {
          pushAppToast({ text: job.engineFallback.trim(), tone: 'warning' });
        }
        // Parts made again without the face picture after other words (#443): said, and in the
        // kept clip's notes.
        if (job.faceDropped?.trim())
          pushAppToast({ text: job.faceDropped.trim(), tone: 'warning' });
        const queueNotes = extendGalleryQueueNotes(job);
        const keep = () =>
          keepClipInGallery({
            url: job.url!,
            kind: 'extend',
            prompt,
            tool: 'day',
            sourcePromptId: latest.clipPromptId,
            // A part's keyframe that failed every draft (M12 T3): a finding on the clip; one a
            // check couldn't look at: unchecked, with why — never clean.
            ...(keyframeChecks ? { checks: keyframeChecks } : {}),
            ...(queueNotes ? { queueNotes } : {}),
          });
        const kept = await keep();
        patchStill(slotId, {
          clipUrl: kept.url,
          // The kept copy's entry, so the gallery sync keeps showing it.
          clipPromptId: kept.promptId,
          clipRenderPromptId: latest.clipRenderPromptId ?? latest.clipPromptId,
          extendJobId: undefined,
        });
        // The clip is on its moment: done. Not in the Gallery is its own notice, with a button (#956).
        if (!kept.promptId) {
          const fromPrompt = prompt.includes(' · ')
            ? prompt.split(' · ').slice(1).join(' · ').trim()
            : '';
          const title =
            slots.find(entry => entry.id === slotId)?.label?.trim() || fromPrompt || slotId;
          sceneTakeNotSaved({
            title,
            kind: 'clip',
            what: 'the longer clip',
            saveAgain: async () => (await keep()).promptId,
          });
        }
        return null;
      } catch (error) {
        patchStill(slotId, { extendJobId: undefined });
        return error instanceof Error ? error.message : 'Could not make the clip longer.';
      } finally {
        watchingRef.current = null;
        setExtending(null);
      }
    },
    [patchStill, slots, stillsRef]
  );

  const extendSlotClip = useCallback(
    async (
      slot: DaySlot,
      choice?: ClipExtendChoice,
      length?: Pick<ClipExtendRequest, 'targetSec' | 'extendBySec'> & { label?: string }
    ): Promise<string | null> => {
      const request = extendRequestFor(slot);
      if (!request) return 'This moment has no finished clip.';
      if (watchingRef.current) return 'Already making a clip longer — one at a time.';
      setExtendResult(null);
      try {
        const llm = sharedLlmRequestBody(loadSettingsCache().shared);
        const job = await startClipExtend(
          {
            ...request,
            ...(choice?.scene?.trim() ? { scene: choice.scene.trim() } : {}),
            direction: choice?.direction,
            beats: choice?.beats,
            ...(choice?.partSeconds?.some(Boolean) ? { partSeconds: choice.partSeconds } : {}),
            lines: choice?.lines,
            tones: choice?.tones,
            lead: leadIsMan ? 'man' : 'woman',
            // Two people talking (M11 T21): who says each line, and the partner's voice.
            ...(choice?.speakers?.some(who => who === 'partner')
              ? {
                  speakers: choice.speakers,
                  ...castPartnerExtendFields(toolSettings.partnerCharacterId),
                }
              : {}),
            targetSec: length?.targetSec,
            extendBySec: length?.extendBySec,
          },
          llm
        );
        patchStill(slot.id, { extendJobId: job.id });
        const started = stillsRef.current.find(entry => entry.slotId === slot.id);
        return await finishJob(
          slot.id,
          job.id,
          started ? clipIdentity(started) : request.clipUrl,
          `${length?.label ?? 'Make it 30 s'} · ${slot.label}`
        );
      } catch (error) {
        return error instanceof Error ? error.message : 'Could not make the clip longer.';
      }
    },
    [extendRequestFor, finishJob, leadIsMan, patchStill, stillsRef, toolSettings.partnerCharacterId]
  );

  // A job that was running when the page was left: wait for it again.
  const { stills } = ctx;
  useEffect(() => {
    if (watchingRef.current) return;
    const pending = stills.find(still => still.extendJobId && still.clipUrl?.trim());
    if (!pending?.extendJobId || !pending.clipUrl) return;
    const { slotId, extendJobId } = pending;
    const fromClip = clipIdentity(pending);
    const timer = setTimeout(() => {
      void finishJob(slotId, extendJobId, fromClip, 'Make it 30 s').then(error =>
        setExtendResult({ slotId, text: error ?? 'Done — the clip is now about 30 seconds.' })
      );
    }, 0);
    return () => clearTimeout(timer);
  }, [finishJob, stills]);

  // Longer dialogue from the Animate sheet: once the clip it was queued with lands, continue it
  // in parts, one line each; a failed or replaced clip drops it. One extension at a time — a
  // slot waiting behind another job starts when that one is done (the stills change then).
  const dialogueRef = useRef(false);
  // Bumped when a dialogue job ends, so a slot waiting behind it is looked at again.
  const [dialogueTick, setDialogueTick] = useState(0);
  useEffect(() => {
    if (watchingRef.current || dialogueRef.current) return;
    if (
      !stills.some(
        still => pendingDialogueStep(still) === 'start' || pendingDialogueStep(still) === 'drop'
      )
    ) {
      return;
    }
    const timer = setTimeout(() => {
      if (watchingRef.current || dialogueRef.current) return;
      for (const still of stillsRef.current) {
        const step = pendingDialogueStep(still);
        if (step === 'drop') patchStill(still.slotId, { pendingDialogue: undefined });
        const slot = slots.find(entry => entry.id === still.slotId);
        if (step !== 'start' || !still.pendingDialogue || !slot) continue;
        const { slotId } = still;
        const { lines, tones, beats, partSeconds, speakers, targetSec, scene } =
          still.pendingDialogue;
        // Wordless parts: a MiniMax-H3 clip grown past its own ~5 s shot.
        const spoken = lines.some(line => line.trim());
        // Cleared first and flagged, so a re-render while the job starts cannot start it twice.
        patchStill(slotId, { pendingDialogue: undefined });
        dialogueRef.current = true;
        // A voice kept before voice clips were cut gets its clip first (talking parts speak in it).
        void (spoken ? ensureCastVoiceClip(ctx.character?.id) : Promise.resolve(null))
          .catch(() => null)
          .then(() =>
            extendSlotClip(
              slot,
              {
                ...(scene ? { scene } : {}),
                lines,
                tones,
                beats,
                partSeconds,
                ...(speakers ? { speakers: speakers.map(who => who || 'lead') } : {}),
              },
              {
                // Exactly one part per line, whatever the server measures the first clip at.
                extendBySec: dayTalkExtendBySec(lines.length),
                label: spoken ? `Dialogue, about ${targetSec} s` : `About ${targetSec} s`,
              }
            )
          )
          .then(error =>
            setExtendResult({
              slotId,
              text:
                error ??
                `Done — the ${spoken ? 'dialogue ' : ''}clip is now about ${targetSec} seconds.`,
            })
          )
          .finally(() => {
            dialogueRef.current = false;
            setDialogueTick(tick => tick + 1);
          });
        return;
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [ctx.character?.id, dialogueTick, extendSlotClip, patchStill, slots, stills, stillsRef]);

  return { extendSlotClip, extendRequestFor, extending, extendResult };
}
