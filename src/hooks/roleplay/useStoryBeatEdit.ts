'use client';

import { castVoiceExtendFields } from '@/lib/cast/voice';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import {
  castReferencesForExtend,
  clipExtendProgressNote,
  startClipExtend,
  extendKeyframeUncheckedNote,
  extendRestoreSkippedNote,
  waitForClipExtend,
  type ClipExtendRequest,
} from '@/lib/clip/extend';
import { keepClipInGallery } from '@/lib/clip/gallery-keep';
import {
  extendClipGalleryChecks,
  extendLinesHeardWrongNote,
  extendGalleryQueueNotes,
  extendReferenceDropNote,
} from '@/lib/clip/extend-references';
import { pushAppToast } from '@/lib/app/toast';
import { castVideoReferences } from '@/lib/character/plate';
import { getCharacter } from '@/lib/character/os';
import { useStoryTakeRemoval } from '@/hooks/roleplay/useStoryTakeRemoval';
import { storyBeatKey as mediaSceneKey } from '@/lib/play/pose-targets';
import { saySceneTake, sceneTakeNotAdded, sceneTakeNotSaved } from '@/lib/story/scene-take-notices';
import { SCENE_FULL, sceneAtWork, sceneFull, type SceneTakeKind } from '@/lib/story/scene-takes';
import {
  useStoryBeatMediaTools,
  type StoryBeatMediaTools,
} from '@/hooks/roleplay/useStoryBeatMediaTools';
import type { ClipExtendChoice } from '@/components/ClipExtendSheet';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { activeStoryCastId } from '@/lib/story/late-send';
import { clipUrlIsAnimatedImage } from '@/lib/clip/media-kind';
import { requestClipVoice } from '@/lib/clip/voice';
import { spokenLineHeat } from '@/lib/audio/spoken-line';
import { loadSettingsCache } from '@/lib/settings/cache';
import { leadIsMan } from '@/hooks/roleplay/useRoleplayBeatQueueCore';
import {
  normalizeSpokenLine,
  normalizeSpokenLineTone,
  type SpokenLineTone,
} from '@/lib/video/ltx25-renderer';
import {
  storyBeatKey,
  noteStillWrittenHere,
  stillWriteEnded,
  storyBeatRewriteRevertPatch,
  storyBeatRewriteStartPatch,
  storyBeatScene,
  storyBeatTextLocked,
  storyBeforeBeat,
} from '@/hooks/roleplay/story-beat-edit';
import {
  requestRoleplayStillPrompt,
  type buildRoleplayRequestBody,
  type RoleplayApiPayload,
} from '@/lib/story/roleplay-play-core';
import {
  editRoleplayStoryBeatPatch,
  patchRoleplayStoryBeat,
  type RoleplayBio,
  type RoleplayScene,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import type { RoleplayToolCache } from '@/lib/play/settings';

type UseStoryBeatEditOptions = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  /** The session Story is on now (useStorySessionGuard). */
  sessionRef: MutableRefObject<string | undefined>;
  /** The story as rendered — watched for silent clips with a line (automatic Add voice). */
  story?: RoleplayStoryBeat[];
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  bio: RoleplayBio | undefined;
  requestBody: (
    action: 'bio' | 'scenes' | 'prompt',
    situation?: RoleplayScene
  ) => ReturnType<typeof buildRoleplayRequestBody>;
  commitStill: (
    data: RoleplayApiPayload,
    beat: RoleplayStoryBeat,
    bio: RoleplayBio,
    writingStory: RoleplayStoryBeat[],
    options: { queueStill: boolean; liveStory: boolean; askedCast: string | null }
  ) => Promise<RoleplayStoryBeat[]>;
  /** Why a still cannot be written right now (no photo / plate), as picking a card says it. */
  referenceMissingMessage: string | null;
  setError: (value: string | null) => void;
};

export type StoryBeatEditActions = {
  /** Set (or clear) the film's voice-over for the scene. */
  saveBeatNarration: (beat: RoleplayStoryBeat, narration: string) => void;
  /** Sharpen & smooth, Copy moves, Lip-sync, Relight (useStoryBeatMediaTools). */
  media: StoryBeatMediaTools;
  /** Save a scene's edited text. False when it was refused (the editor stays open). */
  saveBeatText: (beat: RoleplayStoryBeat, text: { title: string; blurb: string }) => boolean;
  /** Set (or clear) what the lead says in the scene's clip. */
  saveBeatLine: (beat: RoleplayStoryBeat, line: string) => void;
  /** Keep the whole still for the scene's talking clip (else chest-up when the face is small). */
  saveBeatLineFullFrame: (beat: RoleplayStoryBeat, fullFrame: boolean) => void;
  /** How the scene's line is said (natural clears it). */
  saveBeatLineTone: (beat: RoleplayStoryBeat, tone: SpokenLineTone) => void;
  /** Two-person scenes: what the other person answers. */
  saveBeatReply: (beat: RoleplayStoryBeat, reply: string) => void;
  /**
   * Give a finished silent clip a soundtrack (and the scene's line) — two-person adult clips
   * render on WAN without sound. Resolves to an error message, or null when done.
   */
  voiceBeatClip: (beat: RoleplayStoryBeat) => Promise<string | null>;
  /** The scene whose clip is getting its voice, if any (see `storyBeatKey`). */
  voicingKey: string | null;
  /** "Make it 30 s": carry the scene's clip on in chained segments. Resolves to an error, or null. */
  extendBeatClip: (beat: RoleplayStoryBeat, choice?: ClipExtendChoice) => Promise<string | null>;
  /** The scene's clip and text for the Make it 30 s sheet (null without a finished clip). */
  extendRequestFor: (
    beat: RoleplayStoryBeat
  ) => Omit<ClipExtendRequest, 'direction' | 'beats'> | null;
  /** The scene being made longer, and how far it is. */
  extending: { key: string; note: string } | null;
  /** How a job picked up after a reload ended (the card shows it). */
  extendResult: { key: string; text: string } | null;
  /** Write the scene's still again from its text and queue it. */
  rewriteBeat: (beat: RoleplayStoryBeat) => Promise<void>;
  /** The scene being written again, if any (see `storyBeatKey`). */
  rewritingKey: string | null;
  /** "Remove this still" / "Remove this clip": the shown one goes, with an Undo. */
  removeTake: (beat: RoleplayStoryBeat, kind: SceneTakeKind) => Promise<void>;
  /** Something is being made on the scene: nothing is removed until it is done. */
  atWork: (beat: RoleplayStoryBeat) => boolean;
};

/**
 * Edit a scene's text in the reel, then write and queue its still again. Shared by desk and
 * phone Story: both write a still through the same request and the same `commitStill`.
 */

/** Which clip a scene shows: its clip job (stable across URL rewrites), else the URL. */
function beatClipIdentity(beat: RoleplayStoryBeat): string {
  return beat.clipPromptId?.trim() || beat.clipUrl?.trim() || '';
}
export function useStoryBeatEdit({
  storyRef,
  sessionRef,
  story,
  updateToolSettings,
  bio,
  requestBody,
  commitStill,
  referenceMissingMessage,
  setError,
}: UseStoryBeatEditOptions): StoryBeatEditActions {
  const [rewritingKey, setRewritingKey] = useState<string | null>(null);
  // State lags a render behind: two quick taps must not start two writes.
  const rewritingRef = useRef<string | null>(null);

  const saveBeatText = useCallback(
    (beat: RoleplayStoryBeat, text: { title: string; blurb: string }) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest) {
        return false;
      }
      // The card disables the editor too; this is the state as of this tap.
      if (storyBeatTextLocked(latest) || rewritingRef.current === storyBeatKey(latest)) {
        setError('That scene is being written — change its text once its still is queued.');
        return false;
      }
      const patch = editRoleplayStoryBeatPatch(latest, text);
      if (patch) {
        setError(null);
        updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, latest, patch) });
      }
      return true;
    },
    [setError, storyRef, updateToolSettings]
  );

  const saveBeatLine = useCallback(
    (beat: RoleplayStoryBeat, line: string) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest) return;
      const next = normalizeSpokenLine(line);
      if ((latest.line ?? '') === next) return;
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, { line: next || undefined }),
      });
    },
    [storyRef, updateToolSettings]
  );

  const rewriteBeat = useCallback(
    async (beat: RoleplayStoryBeat) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest || rewritingRef.current || storyBeatTextLocked(latest)) {
        return;
      }
      if (!bio) {
        setError('Set the bible on Cast first — the still needs someone to be in it.');
        return;
      }
      if (referenceMissingMessage) {
        setError(referenceMissingMessage);
        return;
      }
      if (sceneFull(latest, 'still')) {
        setError(SCENE_FULL.still);
        return;
      }
      const askedCast = activeStoryCastId() ?? null;
      const key = storyBeatKey(latest);
      rewritingRef.current = key;
      setRewritingKey(key);
      setError(null);
      noteStillWrittenHere(latest);
      const startPatch = storyBeatRewriteStartPatch(latest);
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, startPatch),
      });
      try {
        const data = await requestRoleplayStillPrompt({
          ...requestBody('prompt', storyBeatScene(latest)),
          story: storyBeforeBeat(storyRef.current, latest),
        });
        // Always queued: "Write and queue again" is asked for by name, whatever the
        // queue-on-pick setting says.
        await commitStill(data, { ...latest, ...startPatch }, bio, storyRef.current, {
          queueStill: true,
          liveStory: true,
          askedCast,
        });
      } catch (err) {
        // Nothing was sent: show the earlier still again rather than an empty failed take.
        const now = storyRef.current.find(entry => storyBeatKey(entry) === key);
        if (now) {
          updateToolSettings({
            story: patchRoleplayStoryBeat(
              storyRef.current,
              now,
              storyBeatRewriteRevertPatch(latest, now)
            ),
          });
        }
        setError(err instanceof Error ? err.message : 'Could not write that scene again.');
      } finally {
        stillWriteEnded(latest);
        rewritingRef.current = null;
        setRewritingKey(null);
      }
    },
    [bio, commitStill, referenceMissingMessage, requestBody, setError, storyRef, updateToolSettings]
  );

  const saveBeatLineFullFrame = useCallback(
    (beat: RoleplayStoryBeat, fullFrame: boolean) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest) return;
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, {
          lineFullFrame: fullFrame || undefined,
        }),
      });
    },
    [storyRef, updateToolSettings]
  );

  const saveBeatLineTone = useCallback(
    (beat: RoleplayStoryBeat, tone: SpokenLineTone) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest) return;
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, {
          lineTone: normalizeSpokenLineTone(tone),
        }),
      });
    },
    [storyRef, updateToolSettings]
  );

  const saveBeatNarration = useCallback(
    (beat: RoleplayStoryBeat, narration: string) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest) return;
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, {
          narration: narration.replace(/\s+/g, ' ').trim().slice(0, 140) || undefined,
        }),
      });
    },
    [storyRef, updateToolSettings]
  );

  const saveBeatReply = useCallback(
    (beat: RoleplayStoryBeat, reply: string) => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (!latest) return;
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, {
          replyLine: normalizeSpokenLine(reply) || undefined,
        }),
      });
    },
    [storyRef, updateToolSettings]
  );

  const [voicingKey, setVoicingKey] = useState<string | null>(null);
  const voiceBeatClip = useCallback(
    async (beat: RoleplayStoryBeat): Promise<string | null> => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      const clipUrl = latest?.clipStatus === 'completed' ? latest.clipUrl?.trim() : '';
      if (!latest || !clipUrl) return 'This scene has no finished clip.';
      if (sceneFull(latest, 'clip')) return SCENE_FULL.clip;
      setVoicingKey(storyBeatKey(latest));
      try {
        const url = await requestClipVoice({
          clipUrl,
          scene: `${latest.title}. ${latest.blurb}`,
          place: loadSettingsCache().tools.roleplay?.setting?.trim() || undefined,
          line: latest.line,
          heat: spokenLineHeat(loadSettingsCache().tools.roleplay?.content),
          lead: leadIsMan() ? 'man' : 'woman',
        });
        const now = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
        const same = latest.clipPromptId?.trim()
          ? now?.clipPromptId?.trim() === latest.clipPromptId.trim()
          : now?.clipUrl?.trim() === clipUrl;
        if (!now || !same) {
          return 'The clip changed while its voice was being made — try again.';
        }
        const keep = () =>
          keepClipInGallery({
            url,
            kind: 'voice',
            prompt: `Add voice · ${now.title}`,
            tool: 'roleplay',
            sourcePromptId: now.clipPromptId,
          });
        const kept = await keep();
        const after =
          storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? now;
        if (sceneFull(after, 'clip')) {
          return sceneTakeNotAdded({
            title: after.title,
            kind: 'clip',
            what: 'the one with sound',
            promptId: kept.promptId,
            saveAgain: async () => (await keep()).promptId,
          });
        }
        updateToolSettings({
          story: patchRoleplayStoryBeat(storyRef.current, after, {
            clipUrl: kept.url,
            clipPromptId: kept.promptId,
            clipRenderPromptId: after.clipRenderPromptId ?? after.clipPromptId,
          }),
        });
        // The clip is on its scene: done. Not in the Gallery is its own notice, with a button (#956).
        if (!kept.promptId) {
          sceneTakeNotSaved({
            title: after.title,
            kind: 'clip',
            what: 'the new clip with sound',
            saveAgain: async () => (await keep()).promptId,
          });
        }
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : 'Add voice failed.';
      } finally {
        setVoicingKey(null);
      }
    },
    [storyRef, updateToolSettings]
  );

  const [extending, setExtending] = useState<{ key: string; note: string } | null>(null);
  const extendRequestFor = useCallback(
    (beat: RoleplayStoryBeat): Omit<ClipExtendRequest, 'direction' | 'beats'> | null => {
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      const clipUrl = latest?.clipStatus === 'completed' ? latest.clipUrl?.trim() : '';
      if (!latest || !clipUrl) return null;
      return {
        clipUrl,
        clipPromptId: latest.clipRenderPromptId ?? latest.clipPromptId,
        scene: `${latest.title}. ${latest.blurb}`,
        heat: spokenLineHeat(loadSettingsCache().tools.roleplay?.content),
        // The scene's Cast for H3's reference model (M11), as in Day.
        ...castReferencesForExtend(
          castVideoReferences(getCharacter(loadSettingsCache().shared.activeCharacterId)),
          leadIsMan() ? 'man' : 'woman'
        ),
        // Talking H3 parts speak in the Cast's kept voice (M11 T16), the same from clip to clip.
        // A recorded voice (no clip): its sample alone.
        ...castVoiceExtendFields(loadSettingsCache().shared.activeCharacterId),
      };
    },
    [storyRef]
  );
  const watchingExtendRef = useRef<string | null>(null);
  const [extendResult, setExtendResult] = useState<{ key: string; text: string } | null>(null);
  const patchBeat = useCallback(
    (beat: RoleplayStoryBeat, patch: Partial<RoleplayStoryBeat>) => {
      const now = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (now) updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, now, patch) });
    },
    [storyRef, updateToolSettings]
  );
  /** Wait for the scene's job and put the long clip in place. Resolves to an error, or null. */
  const finishExtend = useCallback(
    async (beat: RoleplayStoryBeat, jobId: string, fromUrl: string): Promise<string | null> => {
      const key = storyBeatKey(beat);
      if (watchingExtendRef.current) return 'Already making a clip longer — one at a time.';
      watchingExtendRef.current = key;
      setExtending({ key, note: 'Making it longer…' });
      try {
        const job = await waitForClipExtend(jobId, {
          onProgress: progress => setExtending({ key, note: clipExtendProgressNote(progress) }),
        });
        const now = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
        if (!now || beatClipIdentity(now) !== fromUrl) {
          patchBeat(beat, { extendJobId: undefined });
          return 'The clip changed while it was being made longer — try again.';
        }
        setExtending({ key, note: 'Saving to the Gallery…' });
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
            prompt: `Make it 30 s · ${now.title}`,
            tool: 'roleplay',
            sourcePromptId: now.clipPromptId,
            // A part's keyframe that failed every draft (M12 T3): a finding on the clip; one a
            // check couldn't look at: unchecked, with why — never clean.
            ...(keyframeChecks ? { checks: keyframeChecks } : {}),
            ...(queueNotes ? { queueNotes } : {}),
          });
        const kept = await keep();
        const after = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
        if (after && sceneFull(after, 'clip')) {
          patchBeat(beat, { extendJobId: undefined });
          return sceneTakeNotAdded({
            title: after.title,
            kind: 'clip',
            what: 'the longer one',
            promptId: kept.promptId,
            saveAgain: async () => (await keep()).promptId,
          });
        }
        patchBeat(beat, {
          clipUrl: kept.url,
          clipPromptId: kept.promptId,
          clipRenderPromptId: now.clipRenderPromptId ?? now.clipPromptId,
          extendJobId: undefined,
        });
        // The clip is on its scene: done. Not in the Gallery is its own notice, with a button (#956).
        if (!kept.promptId) {
          sceneTakeNotSaved({
            title: (after ?? now).title,
            kind: 'clip',
            what: 'the longer clip',
            saveAgain: async () => (await keep()).promptId,
          });
        }
        return null;
      } catch (error) {
        patchBeat(beat, { extendJobId: undefined });
        return error instanceof Error ? error.message : 'Could not make the clip longer.';
      } finally {
        watchingExtendRef.current = null;
        setExtending(null);
      }
    },
    [patchBeat, storyRef]
  );
  const extendBeatClip = useCallback(
    async (beat: RoleplayStoryBeat, choice?: ClipExtendChoice): Promise<string | null> => {
      const request = extendRequestFor(beat);
      if (!request) return 'This scene has no finished clip.';
      const latest = storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at);
      if (latest && sceneFull(latest, 'clip')) return SCENE_FULL.clip;
      if (watchingExtendRef.current) return 'Already making a clip longer — one at a time.';
      try {
        const job = await startClipExtend(
          {
            ...request,
            direction: choice?.direction,
            beats: choice?.beats,
            lines: choice?.lines,
            tones: choice?.tones,
            ...(choice?.partSeconds?.some(Boolean) ? { partSeconds: choice.partSeconds } : {}),
            lead: leadIsMan() ? 'man' : 'woman',
          },
          sharedLlmRequestBody(loadSettingsCache().shared)
        );
        patchBeat(beat, { extendJobId: job.id });
        const current = storyRef.current.find(
          entry => entry.id === beat.id && entry.at === beat.at
        );
        return await finishExtend(
          beat,
          job.id,
          current ? beatClipIdentity(current) : request.clipUrl
        );
      } catch (error) {
        return error instanceof Error ? error.message : 'Could not make the clip longer.';
      }
    },
    [extendRequestFor, finishExtend, patchBeat, storyRef]
  );
  // A job that was running when the page was left: wait for it again.
  useEffect(() => {
    if (watchingExtendRef.current || !story) return;
    const pending = story.find(entry => entry.extendJobId && entry.clipUrl?.trim());
    if (!pending?.extendJobId || !pending.clipUrl) return;
    const key = storyBeatKey(pending);
    const jobId = pending.extendJobId;
    const fromUrl = beatClipIdentity(pending);
    const timer = setTimeout(() => {
      void finishExtend(pending, jobId, fromUrl).then(error =>
        setExtendResult({ key, text: error ?? 'Done — the clip is now about 30 seconds.' })
      );
    }, 0);
    return () => clearTimeout(timer);
  }, [finishExtend, story]);

  // A scene with a line whose clip came back silent (WAN): add the voice without a tap. Once per
  // clip, one at a time.
  const triedVoiceRef = useRef(new Set<string>());
  useEffect(() => {
    if (voicingKey || !story) return;
    for (const entry of story) {
      const clipUrl = entry.clipStatus === 'completed' ? entry.clipUrl?.trim() : '';
      if (!entry.line?.trim() || !clipUrl || triedVoiceRef.current.has(clipUrl)) continue;
      if (entry.extendJobId) continue;
      if (!clipUrlIsAnimatedImage(clipUrl, { promptId: entry.clipPromptId })) continue;
      triedVoiceRef.current.add(clipUrl);
      if (sceneFull(entry, 'clip')) {
        saySceneTake(
          `“${entry.title}” already has 8 clips, so the sound was not added. Remove one, then press Add sound.`
        );
        continue;
      }
      void voiceBeatClip(entry);
      return;
    }
  }, [story, voiceBeatClip, voicingKey]);

  const media = useStoryBeatMediaTools({ storyRef, updateToolSettings });

  const toolAt = media.busy?.key;
  const extendingKey = extending?.key;
  const atWork = useCallback(
    (beat: RoleplayStoryBeat) =>
      sceneAtWork(beat) ||
      toolAt === mediaSceneKey(beat) ||
      [voicingKey, extendingKey, rewritingKey].includes(storyBeatKey(beat)),
    [extendingKey, rewritingKey, toolAt, voicingKey]
  );
  const removeTake = useStoryTakeRemoval({ storyRef, sessionRef, updateToolSettings, atWork });

  // One object per change: it is a context value, and every card in the reel reads it.
  return useMemo(
    () => ({
      media,
      saveBeatText,
      saveBeatLine,
      saveBeatLineFullFrame,
      saveBeatLineTone,
      saveBeatReply,
      saveBeatNarration,
      voiceBeatClip,
      voicingKey,
      extendBeatClip,
      extendRequestFor,
      extending,
      extendResult,
      rewriteBeat,
      rewritingKey,
      removeTake,
      atWork,
    }),
    [
      media,
      extendBeatClip,
      extendRequestFor,
      extending,
      extendResult,
      rewriteBeat,
      rewritingKey,
      removeTake,
      atWork,
      saveBeatLine,
      saveBeatLineFullFrame,
      saveBeatLineTone,
      saveBeatReply,
      saveBeatNarration,
      saveBeatText,
      voiceBeatClip,
      voicingKey,
    ]
  );
}
