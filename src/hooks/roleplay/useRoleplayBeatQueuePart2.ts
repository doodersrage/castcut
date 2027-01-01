'use client';

import {
  clipWriteEnded,
  noteClipWrittenHere,
  storyBeatKey,
  withClipWriteLock,
} from './story-beat-edit';

import { sayIfSceneGone } from '@/hooks/roleplay/story-page-left';
import { madeFrom } from '@/lib/media/file-source';
import { castAccent, pronounceForCast, withAccent } from '@/lib/cast/speech';
import { useRenderBackend } from '@/lib/engine/render-backend-status';
import {
  framedTalkingStill,
  talkingStillFraming,
  talkingStillBody,
} from '@/lib/clip/talking-clip-framing-client';
import { stillWordsSeated } from '@/lib/clip/talking-clip-framing';
import {
  adultAgeLineIn,
  neutralizeYouthWords,
  withAdultAgeLine,
} from '@/lib/adult/adult-age-safeguard';
import { stripStillPromptForClip } from '@/lib/clip/prompt-from-still';
import {
  ROOM_SOUND_UNDER_TALKING,
  stillHeldGesture,
  stillInMotion,
  withAdultLtxLines,
  isLtx25Model,
  conversationClipPrompt,
  conversationPartnerNoun,
  LTX25_TALKING_FULL_FRAME_LONG_SIDE,
  normalizeSpokenLine,
  talkingClipPrompt,
} from '@/lib/video/ltx25-renderer';
import { leadIsMan } from '@/hooks/roleplay/useRoleplayBeatQueueCore';
import { castVoiceSampleFor, ensureCastVoiceClip } from '@/lib/cast/voice';
import { isAdultContentPrompt } from '@/lib/adult/adult-age-safeguard';
import { stillPromptPeople } from '@/lib/still/clip-prompt';
import { RAPID_DUO_RECIPE_MARK } from '@/lib/prompt/recipe-mark';
import { useCallback, useEffect, useRef } from 'react';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { loadEngineSettings } from '@/lib/engine/settings';
import { engineIdForTool } from '@/lib/engine/play-tools';
import { resolveFalExtendParentUrl } from '@/lib/cloud/fal-extend-upload';
import {
  DEFAULT_VIDEO_TOOL_CACHE,
  loadSettingsCache,
  loadToolSettings,
} from '@/lib/settings/cache';
import { saySentNotAdded } from '@/lib/story/scene-take-notices';
import { SCENE_FULL, sceneFull } from '@/lib/story/scene-takes';
import { storyClipEngineFor, storyClipWriterModel } from '@/lib/story/clip-engine';
import {
  beginRoleplayClipRetryPatch,
  isRoleplayAdultContent,
  lastCompletedRoleplayStillUrl,
  normalizeRoleplayContent,
  patchRoleplayStoryBeat,
  roleplayClipQueueResultPatch,
  roleplayClipTakes,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import {
  buildIntimateClipPrompt,
  clipFromNudeStill,
  stripClipWardrobeMentions,
} from '@/lib/play/intimate-clip-prompt';
import { parseIntimateLayout } from '@/lib/day/pose-guide';
import {
  looksLikeVideoUrl,
  nextRoleplayMotionKind,
  shouldAutoQueueRoleplayClip,
} from '@/lib/story/roleplay-film';
import { extractVideoLastFrame } from '@/lib/video/last-frame';
import {
  canFalExtendFromParentUrl,
  continueClipPathRanMessage,
  resolveVideoContinuePath,
  type VideoContinuePath,
} from '@/lib/video/clip-mode';
import { registerContinueStitch } from '@/lib/video/continue-stitch';
import {
  activeStoryCastId,
  assertStorySend,
  mayStorySend,
  sayStoryClipsNotStarted,
  sayStoryNotSent,
  StoryNotSentError,
  type StorySend,
} from '@/lib/story/late-send';
import type {
  RoleplayBeatQueueCore,
  UseRoleplayBeatQueueOptions,
} from '@/hooks/roleplay/useRoleplayBeatQueueCore';

export function useRoleplayBeatQueuePart2(
  options: UseRoleplayBeatQueueOptions,
  core: RoleplayBeatQueueCore
) {
  const {
    storyRef,
    toolSettings,
    updateToolSettings,
    shared,
    actions,
    playAs,
    referenceImageUrl,
    beatOutput,
    autoQueue,
    content,
    setError,
  } = options;
  const { roleplayCharacterQueueFields, isElsewhere, landResult, castRef } = core;

  const autoClipQueuedRef = useRef(new Set<string>());
  /** Clips not started because another Cast is open: said once for each story and visit. */
  const notStartedRef = useRef({ told: new Set<string>(), scenes: new Map<string, string>() });
  const sayNotStarted = useCallback((beat: RoleplayStoryBeat, send: StorySend) => {
    const { told, scenes } = notStartedRef.current;
    const story = send.sessionId ?? '';
    if (told.has(story)) return;
    scenes.set(`${beat.id}:${beat.at}`, beat.title.trim());
    if (scenes.size > 1) return;
    // Those of one moment together. A link makes its Cast the active one just after the page is
    // there: look again first.
    window.setTimeout(() => {
      const titles = [...scenes.values()];
      scenes.clear();
      if (mayStorySend(send)) return;
      told.add(story);
      sayStoryClipsNotStarted(titles);
    }, 1000);
  }, []);
  const queueBeatMotionRef = useRef<
    (
      beat: RoleplayStoryBeat,
      options?: {
        source?: { imageUrl: string; parentPromptId?: string; fromClip: boolean };
        retry?: boolean;
        /** The page starts it by itself. */
        auto?: boolean;
      }
    ) => Promise<void>
  >(async () => undefined);

  const queueBeatMotion = useCallback(
    async (
      beat: RoleplayStoryBeat,
      motionOptions?: {
        source?: { imageUrl: string; parentPromptId?: string; fromClip: boolean };
        retry?: boolean;
        /** The page starts it by itself. */
        auto?: boolean;
      }
    ) => {
      const latest =
        storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
      const retry = motionOptions?.retry === true;
      if (retry && sceneFull(latest, 'clip')) {
        setError(SCENE_FULL.clip);
        return;
      }
      const stillUrl = lastCompletedRoleplayStillUrl(latest) || latest.imageUrl?.trim() || '';
      const source =
        retry || !motionOptions?.source
          ? stillUrl
            ? {
                imageUrl: stillUrl,
                parentPromptId: latest.promptId?.trim(),
                fromClip: false,
              }
            : playAs === 'photo' && referenceImageUrl
              ? { imageUrl: referenceImageUrl, fromClip: false }
              : null
          : motionOptions.source;
      const hasInit = Boolean(source?.imageUrl);
      /** It starts from a still, not from a clip, the Story's own picture or its text. */
      const fromStill =
        hasInit && !source?.fromClip && Boolean(stillUrl || motionOptions?.source?.imageUrl);
      if (!hasInit && !latest.prompt?.trim() && !latest.blurb?.trim()) {
        setError('Write a scene prompt, or add a still, before queueing a clip.');
        return;
      }

      const auto = motionOptions?.auto === true;
      const send: StorySend = {
        sessionId: toolSettings.activeSessionId,
        cast: auto ? castRef.current.activeCharacterId?.trim() || undefined : activeStoryCastId(),
        pressed: !auto,
      };
      if (auto && !mayStorySend(send)) {
        sayNotStarted(latest, send);
        return;
      }
      const autoKey = `${latest.id}:${latest.at}:${latest.imageUrl ?? ''}`;
      if (auto) autoClipQueuedRef.current.add(autoKey);
      const notSent = () => {
        if (auto) {
          // As before it was started, so it starts when its story is opened again.
          autoClipQueuedRef.current.delete(autoKey);
          const now = storyRef.current.find(
            entry => entry.id === latest.id && entry.at === latest.at
          );
          const marked = now?.clipStatus === 'writing' && !now.clipPromptId?.trim();
          landResult(latest, marked ? { clipStatus: undefined } : {}, {
            what: 'clip',
            state: 'waits',
          });
          sayNotStarted(latest, send);
          return;
        }
        const now = storyRef.current.find(
          entry => entry.id === latest.id && entry.at === latest.at
        ) ?? { ...latest, ...startPatch };
        const failed = roleplayClipQueueResultPatch(now, undefined);
        if (landResult(latest, failed, { what: 'clip', state: 'failed' })) {
          sayStoryNotSent(latest.title.trim(), 'clip');
        }
      };

      const startPatch = retry
        ? beginRoleplayClipRetryPatch(latest)
        : { clipStatus: 'writing' as const };
      noteClipWrittenHere(latest);
      // Said at once: the lock is given a moment later, and a second press must find it writing.
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, startPatch),
      });
      await withClipWriteLock(storyBeatKey(latest), async () => {
        try {
          /** The clip can't be made: said, and its scene is as it was, also with another story open. */
          const stop = (why: string) => {
            clipWriteEnded(latest);
            setError(why);
            const now = storyRef.current.find(
              entry => entry.id === latest.id && entry.at === latest.at
            ) ?? { ...latest, ...startPatch };
            landResult(latest, roleplayClipQueueResultPatch(now, undefined), {
              what: 'clip',
              state: 'failed',
            });
          };

          // Story renders on ComfyUI only (engine/play-tools.ts): its continue path is ComfyUI's.
          const engine = engineIdForTool('roleplay', loadEngineSettings().engine);
          const parentClipUrl = source?.fromClip ? source.imageUrl : '';
          let continuePath: VideoContinuePath = 'last-frame';
          let extendUrl = '';
          let pathNote: string | null = null;

          if (!retry && parentClipUrl && looksLikeVideoUrl(parentClipUrl)) {
            continuePath = resolveVideoContinuePath({ engine, parentUrl: parentClipUrl });
            if (engine === 'fal') {
              if (canFalExtendFromParentUrl(parentClipUrl)) {
                extendUrl = parentClipUrl;
                continuePath = 'extend';
              } else {
                const resolved = await resolveFalExtendParentUrl({
                  parentUrl: parentClipUrl,
                  falApiKey: loadSettingsCache().shared.sessionFalApiKey,
                });
                if (resolved.url) {
                  extendUrl = resolved.url;
                  continuePath = 'extend';
                } else if (resolved.refused) {
                  stop(resolved.uploadError ?? 'This clip can’t be sent to Fal.');
                  return;
                } else if (resolved.uploadAttempted) {
                  continuePath = 'last-frame';
                  pathNote = `${
                    resolved.uploadError?.trim() ||
                    'Could not upload that local clip to Fal for extend-video.'
                  } Continuing from the last frame instead.`;
                } else {
                  continuePath = 'last-frame';
                }
              }
            } else if (continuePath === 'extend' && engine === 'grok') {
              extendUrl = parentClipUrl;
            }
          }

          const useNativeExtend = Boolean(extendUrl) && continuePath === 'extend';
          if (pathNote) {
            setError(pathNote);
          }

          let inputImage: File | undefined;
          let inputImageUrl: string | undefined = useNativeExtend ? undefined : source?.imageUrl;
          if (!useNativeExtend && source?.imageUrl && looksLikeVideoUrl(source.imageUrl)) {
            try {
              const blob = await extractVideoLastFrame(source.imageUrl);
              inputImage = madeFrom(
                new File([blob], 'roleplay-last-frame.jpg', {
                  type: blob.type || 'image/jpeg',
                }),
                blob
              );
              inputImageUrl = undefined;
            } catch (err) {
              stop(err instanceof Error ? err.message : 'Could not read the last frame.');
              return;
            }
          }

          const parentClipPromptId = retry
            ? roleplayClipTakes(latest)
                .map(take => take.clipPromptId?.trim())
                .filter((id): id is string => Boolean(id))
                .at(-1)
            : source?.parentPromptId;
          const parentEntry = parentClipPromptId
            ? loadComfyGallery().find(entry => entry.promptId === parentClipPromptId)
            : latest.promptId
              ? loadComfyGallery().find(entry => entry.promptId === latest.promptId)
              : undefined;
          if (!pathNote) {
            setError(null);
          }
          // The still prompt talks to the edit model (Image 1 / Image 3 pose map) — not the clip's.
          // Explicit adult beats use Short/Day's buildIntimateClipPrompt (locked camera, calm faces,
          // pose-specific motion) instead of /api/video-prompt + still-image locks, which invented
          // camera drifts and injected contradictory Image 1 / FOREGROUND / wall-partner boilerplate.
          const adultStory = isRoleplayAdultContent(normalizeRoleplayContent(toolSettings.content));
          const clipBeat =
            latest.blurb?.trim() || stripStillPromptForClip(latest.prompt) || latest.title || '';
          const intimateLayout = adultStory ? parseIntimateLayout(clipBeat) : null;
          const stillAgeLine = adultAgeLineIn(parentEntry?.prompt);
          // A spoken line makes a talking clip (LTX-2.5 speaks the quoted words, lip-synced).
          const spokenLine = normalizeSpokenLine(latest.line);

          const queueClipMode = retry
            ? hasInit
              ? ('i2v' as const)
              : ('t2v' as const)
            : useNativeExtend
              ? ('extend' as const)
              : hasInit
                ? ('i2v' as const)
                : ('t2v' as const);

          // LTX-2.5 converts image-to-video clips only, and drifts off two-person sex acts — those
          // (and text-to-video / extend) stay on WAN.
          const stillSaysSolo =
            !(parentEntry?.prompt ?? '').includes(RAPID_DUO_RECIPE_MARK) &&
            !(latest.prompt ?? '').includes(RAPID_DUO_RECIPE_MARK) &&
            (latest.pose?.people === 1 ||
              /\b(?:Exactly one person in the still|SOLO SUBJECT|Image [23] has one skeleton)\b/i.test(
                parentEntry?.prompt || latest.prompt || ''
              ));
          const adultDuo =
            [latest.prompt, parentEntry?.prompt].some(text =>
              (text ?? '').includes(RAPID_DUO_RECIPE_MARK)
            ) ||
            (adultStory &&
              !stillSaysSolo &&
              Boolean(intimateLayout) &&
              intimateLayout !== 'solo' &&
              intimateLayout !== 'undress' &&
              intimateLayout !== 'afterglow');
          const speaking = Boolean(spokenLine) && queueClipMode === 'i2v' && !adultDuo;
          // The engine the clip renders on, before its prompt is written: the writer's model follows
          // it (#588, storyClipWriterModel).
          const clipVideo = loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE);
          const clipModel = storyClipEngineFor({
            clipMode: queueClipMode,
            adultDuo,
            speaking,
            stillPrompts: [latest.prompt, parentEntry?.prompt],
            sharedModel: shared.model,
            video: clipVideo,
          });
          const writerModel = storyClipWriterModel({
            clipModel,
            sharedModel: shared.model,
            video: clipVideo,
          });
          const stillIsNude = clipFromNudeStill(
            parentEntry?.prompt || latest.prompt || '',
            adultStory
          );
          let prompt = '';
          if (adultStory && (intimateLayout || adultDuo)) {
            prompt = buildIntimateClipPrompt(clipBeat, 4, {
              ageLine: stillAgeLine,
              nude: stillIsNude,
              ...(stillSaysSolo ? { solo: true } : {}),
            });
          } else {
            const rawMotion = (stripStillPromptForClip(latest.prompt) || latest.blurb || '').trim();
            prompt = stillIsNude ? stripClipWardrobeMentions(rawMotion) || rawMotion : rawMotion;
            try {
              const response = await fetch('/api/video-prompt', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  subject: latest.title,
                  motion: prompt,
                  model: writerModel,
                  durationSec: 4,
                  fromStill: hasInit,
                }),
              });
              const data = (await response.json()) as { prompt?: string };
              if (data.prompt?.trim()) {
                prompt = stillIsNude
                  ? stripClipWardrobeMentions(data.prompt.trim()) || data.prompt.trim()
                  : data.prompt.trim();
              }
            } catch {
              /* use beat prompt */
            }
            // A clip from an adult still names the same ages as the still (adult-age-safeguard.ts).
            if (stillAgeLine) {
              prompt = withAdultAgeLine(neutralizeYouthWords(prompt), stillAgeLine);
            }
            if (stillIsNude && !/\bcompletely nude\b/i.test(prompt)) {
              prompt = `${prompt} Stays completely nude as in the first frame.`;
            }
          }

          // A reply on a two-person still: a one-shot conversation.
          const replyLine = normalizeSpokenLine(latest.replyLine);
          const stillText = parentEntry?.prompt ?? latest.prompt;
          const conversation = speaking && Boolean(replyLine) && stillPromptPeople(stillText) >= 2;
          if (speaking) {
            // Talking: she stays put facing the camera; an adult still's age sentence stays.
            const lead = leadIsMan() ? 'man' : 'woman';
            prompt = conversation
              ? conversationClipPrompt({
                  line: pronounceForCast(spokenLine, castRef.current.activeCharacterId),
                  reply:
                    replyLine && pronounceForCast(replyLine, castRef.current.activeCharacterId),
                  tone: latest.lineTone,
                  lead,
                  partner: conversationPartnerNoun(stillText, lead),
                })
              : talkingClipPrompt({
                  line: pronounceForCast(spokenLine, castRef.current.activeCharacterId),
                  speaker: leadIsMan() ? 'He' : 'She',
                  tone: latest.lineTone,
                });
            // The Cast's accent (Cast → Voice).
            prompt = withAccent(
              prompt,
              castAccent(castRef.current.activeCharacterId),
              conversation ? (lead === 'man' ? 'The man' : 'The woman') : leadIsMan() ? 'He' : 'She'
            );
            if (stillAgeLine) prompt = withAdultAgeLine(prompt, stillAgeLine);
          }
          // An adult clip on LTX-2.5 — two-person (Video ltxAdultDuo) or a nude solo still: a calm
          // tempo line, a firmer hold on the still and 1024 (comfyui-config); two-person clips also
          // say the anatomy outright.
          const fastPace =
            !speaking &&
            isLtx25Model(clipModel) &&
            (adultDuo || isAdultContentPrompt(parentEntry?.prompt ?? latest.prompt));
          if (fastPace) prompt = withAdultLtxLines(prompt, adultDuo);
          // A clothed one-person clip on LTX also holds the still harder at 1024 (closer face).
          const holdStill =
            fastPace ||
            (!speaking &&
              isLtx25Model(clipModel) &&
              stillPromptPeople(parentEntry?.prompt ?? latest.prompt) === 1 &&
              !isAdultContentPrompt(parentEntry?.prompt ?? latest.prompt));

          // The whole still, for its pose (the crop below replaces the URL with the crop).
          const stillPoseUrl = hasInit && !inputImage ? inputImageUrl : undefined;
          // A talking clip starts chest-up when her face is small in the still (talking-clip-framing).
          let talkingCropped = false;
          if (
            speaking &&
            !conversation &&
            hasInit &&
            !inputImage &&
            inputImageUrl &&
            !latest.lineFullFrame
          ) {
            const framed = await framedTalkingStill(inputImageUrl);
            if (framed) {
              inputImage = framed;
              inputImageUrl = undefined;
              talkingCropped = true;
            }
          }
          // Kept whole and not already close: wording that holds the framing, or LTX punches in to
          // her face (talking-clip-framing.ts).
          const framing =
            speaking && !conversation && !talkingCropped && hasInit && !inputImage && inputImageUrl
              ? await talkingStillFraming(inputImageUrl)
              : 'close';
          // The still's pose: seated or lying (else its words) — only then the seated hold — and the
          // limbs it caught mid-action, which the clip relaxes instead of freezing. Read from the
          // whole still, before any chest-up crop.
          if (speaking && !conversation && stillPoseUrl) {
            const stillBody = await talkingStillBody(stillPoseUrl, stillText);
            const seated =
              framing !== 'close' &&
              (stillBody?.posture ?? (stillWordsSeated(stillText) ? 'seated' : null)) === 'seated';
            prompt = talkingClipPrompt({
              line: pronounceForCast(spokenLine, castRef.current.activeCharacterId),
              speaker: leadIsMan() ? 'He' : 'She',
              tone: latest.lineTone,
              framing,
              seated,
              inMotion: stillInMotion(stillText),
              heldGesture: stillHeldGesture(stillText),
              ...(stillBody ? { limbs: stillBody.limbs } : {}),
            });
            prompt = withAccent(
              prompt,
              castAccent(castRef.current.activeCharacterId),
              leadIsMan() ? 'He' : 'She'
            );
            if (stillAgeLine) prompt = withAdultAgeLine(prompt, stillAgeLine);
          }

          let promptId: string | undefined;
          try {
            assertStorySend(send);
            if (speaking && !conversation) {
              await ensureCastVoiceClip(loadSettingsCache().shared.activeCharacterId).catch(
                () => null
              );
            }
            promptId = await actions.sendComfyUi(prompt, undefined, undefined, {
              queueTool: 'video',
              queueModel: clipModel,
              inputImage: hasInit ? inputImage : undefined,
              inputImageUrl: hasInit ? inputImageUrl : undefined,
              parentGalleryEntryId: parentEntry?.id,
              // It goes by the Story's rating. A first clip from a still of the Gallery goes by that still.
              ...(parentEntry && fromStill && !retry ? {} : { rating: content }),
              derivedKind: retry
                ? 'variation'
                : source?.fromClip
                  ? 'extend'
                  : hasInit
                    ? nextRoleplayMotionKind(parentEntry)
                    : 't2v',
              clipMode: queueClipMode,
              videoUrl: useNativeExtend ? extendUrl : undefined,
              qualityProfile: 'final',
              ...roleplayCharacterQueueFields(
                send,
                undefined,
                speaking
                  ? {
                      // ~5 s: room for a line of about 14 words; ~6 s for a conversation.
                      videoFrames: conversation ? 96 : 80,
                      videoFps: 16,
                      videoSpeech: 'on',
                      // A kept voice would pull both speakers toward hers — not in a conversation.
                      ...(conversation
                        ? {}
                        : castVoiceSampleFor(loadSettingsCache().shared.activeCharacterId)),
                      // Not cropped chest-up: render larger so the small face holds.
                      ...(talkingCropped
                        ? {}
                        : { videoLongSide: LTX25_TALKING_FULL_FRAME_LONG_SIDE }),
                      // The Story's setting as room sound under the voice (ROOM_SOUND_UNDER_TALKING).
                      ...(ROOM_SOUND_UNDER_TALKING &&
                      toolSettings.setting?.trim() &&
                      loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE).talkAmbience !== false
                        ? { videoAmbience: toolSettings.setting.trim() }
                        : {}),
                    }
                  : {
                      videoFrames: 64,
                      videoFps: 16,
                      ...(holdStill ? { videoStillHold: 'on' as const } : {}),
                      ...(isLtx25Model(clipModel) &&
                      loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE).ltxRefine === true
                        ? { videoRefine: 'on' as const }
                        : {}),
                    }
              ),
            });
          } catch (err) {
            if (err instanceof StoryNotSentError) {
              notSent();
              return;
            }
            setError(err instanceof Error ? err.message : 'Could not queue that clip.');
          }
          // Tried, but not taken (ComfyUI is away), and another Cast is open by now.
          if (!promptId && auto && !mayStorySend(send)) {
            notSent();
            return;
          }

          if (promptId && !retry && continuePath === 'stitch' && parentClipUrl) {
            registerContinueStitch({ childPromptId: promptId, parentUrl: parentClipUrl });
          }

          if (promptId && !pathNote && source?.fromClip && !retry) {
            setError(continueClipPathRanMessage(continuePath));
          }

          const continues = !retry && source?.fromClip ? latest.clipPromptId?.trim() : undefined;
          if (isElsewhere(latest)) {
            const state = promptId ? 'sent' : 'failed';
            landResult(latest, {}, { what: 'clip', state, promptId, continues });
            return;
          }
          sayIfSceneGone(storyRef, latest);
          const after = storyRef.current.find(
            entry => entry.id === latest.id && entry.at === latest.at
          ) ?? {
            ...latest,
            ...startPatch,
          };
          const patch = roleplayClipQueueResultPatch(after, promptId, continues);
          if (Object.keys(patch).length === 0) {
            if (promptId) saySentNotAdded(after.title, 'clip');
            return;
          }
          updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, latest, patch) });
        } finally {
          clipWriteEnded(latest);
        }
      });
    },
    [
      actions,
      content,
      playAs,
      referenceImageUrl,
      roleplayCharacterQueueFields,
      isElsewhere,
      landResult,
      sayNotStarted,
      setError,
      shared.model,
      storyRef,
      toolSettings.activeSessionId,
      toolSettings.content,
      toolSettings.setting,
      updateToolSettings,
      castRef,
    ]
  );

  useEffect(() => {
    queueBeatMotionRef.current = queueBeatMotion;
  }, [queueBeatMotion]);

  // Auto-clips wait while ComfyUI is down (they would only fail on page open) and run once it
  // is back — nothing is marked queued meanwhile.
  const renderOffline = useRenderBackend().state === 'offline';
  useEffect(() => {
    if (beatOutput !== 'clip' || !autoQueue || renderOffline) {
      return;
    }
    for (const beat of toolSettings.story ?? []) {
      const key = `${beat.id}:${beat.at}:${beat.imageUrl ?? ''}`;
      if (autoClipQueuedRef.current.has(key) || !shouldAutoQueueRoleplayClip(beat)) {
        continue;
      }
      void queueBeatMotion(beat, { auto: true });
    }
    // The active Cast too: a clip not started for another one starts once its own is active.
  }, [
    autoQueue,
    beatOutput,
    queueBeatMotion,
    renderOffline,
    shared.activeCharacterId,
    toolSettings.story,
  ]);

  return {
    queueBeatMotion,
    queueBeatMotionRef,
  };
}
