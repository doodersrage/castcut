'use client';

import { useEffect, useRef, useState } from 'react';
import type { UseRoleplayBeatQueueOptions } from '@/hooks/roleplay/useRoleplayBeatQueueCore';
import {
  autoPickRoleplayStillTakePatch,
  patchRoleplayStoryBeat,
  withRoleplayTakeChecks,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { nextStoryPoseCheck, storyPoseMatchMissed } from '@/lib/story/roleplay-pose-check';
import { detectStillPose } from '@/lib/pose/detect-client';
import { groundSitRedoFor, judgeWordsOnlyRedo } from '@/lib/pose/ground-sit-redo';
import type { PoseMatchResult } from '@/lib/pose/score';
import { isOpenPoseStyle } from '@/lib/pose/guide-prompt';
import { bodyIsUsable, savePoseLibraryEntry, type NormalizedBody } from '@/lib/pose/library';
import {
  DEFAULT_MIN_POSE_MATCH,
  POSE_LIBRARY_MIN_SCORE,
  limbMissWords,
  posturePairWords,
  scorePoseMatch,
  isCustomPoseKey,
} from '@/lib/pose/score';
import { poseLayoutFromKey, recordFaceMatchScore, recordPoseMatchScore } from '@/lib/play/metrics';
import { comfyInputViewUrl, measureStillFaceMatch } from '@/lib/face/match-client';
import { STORY_MIN_FACE_MATCH } from '@/lib/face/match';
import { buildPoseMissView } from '@/lib/pose/coaching';
import { recordGalleryPlayChecks } from '@/lib/gallery/comfyui-gallery';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { uncheckedEntry, visionUncheckedEntries } from '@/lib/gallery/play-checks';
import { comfyViewUrlForStill } from '@/lib/comfyui/still-comfy-url';
import { loadSettingsCache } from '@/lib/settings/cache';

/**
 * Story pose check: when a still that was queued with an Image 3 guide lands, read its pose
 * back (ComfyUI DWPose), store the match on the beat, log it per guide style, and add
 * well-matched poses to the pose library. One check at a time; switches itself off for the
 * session when the DWPose node pack is missing. Never retries on its own — the beat card shows
 * the score and the player decides.
 */
export function useStoryPoseCheck(
  options: UseRoleplayBeatQueueOptions,
  /** A pass that runs first (the shot cut, useStoryShotReframe): its scenes wait for it. */
  before?: { holdsBeat: (beat: RoleplayStoryBeat) => boolean; tick: number }
): {
  poseCheckOff: string | null;
} {
  const { storyRef, toolSettings, updateToolSettings, referenceImageUrl, referenceImageFilename } =
    options;
  const faceOffRef = useRef<string | null>(null);
  const runningRef = useRef(false);
  const skippedRef = useRef(new Set<string>());
  const offRef = useRef<string | null>(null);
  const [poseCheckOff, setPoseCheckOff] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (runningRef.current || offRef.current) {
      return;
    }
    const story = toolSettings.story ?? [];
    const held = before ? story.filter(entry => before.holdsBeat(entry)) : [];
    const beat = nextStoryPoseCheck(
      story,
      held.length
        ? new Set([...skippedRef.current, ...held.map(entry => entry.imageUrl?.trim() ?? '')])
        : skippedRef.current
    );
    const expect = beat?.poseGuideExpect;
    const shownUrl = beat?.imageUrl?.trim();
    if (!beat || !expect || !shownUrl) {
      return;
    }
    // The checks run in ComfyUI: durable gallery copies map back to the output. Everything kept
    // on the beat (skip list, poseMatch, takes) is keyed by the shown URL, which is what
    // nextStoryPoseCheck compares — keyed by the ComfyUI URL, a gallery-stored still never
    // counted as checked and the check re-ran forever (thousands of /api/pose-detect calls a
    // minute on a failing check, a DWPose job per pass on a working one).
    const checkUrl = comfyViewUrlForStill(beat, loadComfyGallery()) ?? shownUrl;
    const imageUrl = shownUrl;
    runningRef.current = true;
    void (async () => {
      try {
        const detected = await detectStillPose(checkUrl);
        if (!detected.available) {
          offRef.current = detected.reason;
          setPoseCheckOff(detected.reason);
          // Unchecked on its take, with why (2026-12-06) — never read as the pose it was asked.
          recordGalleryPlayChecks(beat.promptId, {
            unchecked: [
              uncheckedEntry('pose', 'other', detected.reason || 'the pose check is unavailable'),
            ],
          });
          return;
        }
        // Posture unreadable from the keypoints against a clear guide (a standing still before a
        // kneeling guide often reads unsure): the vision model's yes/no settles it.
        const { checkStillPoseVision, checkStillRealismAndPlace } =
          await import('@/lib/pose/gesture-vision-client');
        // The realism question rides along (its own model call): Story stills were computer-made
        // far more often than Day's (story-photographable.ts), and nothing on the card said so.
        const vision = await checkStillPoseVision({
          imageUrl: shownUrl,
          lead: 'person',
          guide: expect.keypoints,
          guideAspect: expect.aspect,
          detected: detected.pose,
          match: wordsOnlyJudged(
            scorePoseMatch({
              guide: expect.keypoints,
              guideAspect: expect.aspect,
              detected: detected.pose,
              customPose: isCustomPoseKey(expect.poseKey) && !expect.wordsOnly,
            }),
            Boolean(expect.wordsOnly)
          ),
          gesture: false,
          realism: true,
          // Read at check time: the effect doesn't rerun on every settings change.
          shared: loadSettingsCache().shared,
        });
        const { match } = vision;
        // A pose miss skips the vision call; ask the realism rating on its own then.
        const alone = vision.realism
          ? null
          : await checkStillRealismAndPlace({
              imageUrl: shownUrl,
              shared: loadSettingsCache().shared,
            });
        const realismVerdict = vision.realism ?? alone?.realism ?? null;
        // What the vision calls couldn't answer (the LLM busy, off, no vision model): unchecked
        // on the take, with why — never read as a posture or a still that passed.
        const realismWhy = realismVerdict
          ? undefined
          : (alone?.unchecked?.realism ?? vision.unchecked?.realism);
        const visionUnchecked = visionUncheckedEntries({
          ...(vision.unchecked?.pose ? { pose: vision.unchecked.pose } : {}),
          ...(realismWhy ? { realism: realismWhy } : {}),
        });
        const miss = storyPoseMatchMissed(match, DEFAULT_MIN_POSE_MATCH);
        // Sat on the ground for a crouch / off-balance guide: its Retry drops the pose map.
        const groundSit =
          miss &&
          groundSitRedoFor(match, { body: expect.keypoints[0], aspect: expect.aspect }) !== null;
        recordPoseMatchScore(expect.style, match.score, miss, poseLayoutFromKey(expect.poseKey), {
          cued: expect.cued === true,
        });
        const ordered = match.assignment.map(index => detected.pose.people[index]);
        const { width, height } = detected.pose.canvas;
        const missView = miss
          ? buildPoseMissView({
              imageUrl,
              score: match.score,
              guide: expect.keypoints,
              guideAspect: expect.aspect,
              still: ordered,
              stillAspect: width > 0 && height > 0 ? width / height : expect.aspect,
              posture: posturePairWords(match),
              limbs: limbMissWords(match),
            })
          : null;
        if (
          !expect.poseKey.startsWith('photo:') &&
          isOpenPoseStyle(expect.style) &&
          match.score >= POSE_LIBRARY_MIN_SCORE &&
          ordered.every(body => body && bodyIsUsable(body))
        ) {
          savePoseLibraryEntry({
            id: `${expect.poseKey}-${Date.now().toString(36)}`,
            key: expect.poseKey,
            aspect: width > 0 && height > 0 ? width / height : expect.aspect,
            people: ordered as NormalizedBody[],
            score: match.score,
            createdAt: Date.now(),
          });
        }
        // Solo beats: also measure whether the face is still the Cast (reference photo).
        let faceMatch: { imageUrl: string; similarity: number } | undefined;
        const faceReference =
          expect.keypoints.length === 1 && !faceOffRef.current
            ? referenceImageUrl?.includes('/api/comfyui/view?')
              ? referenceImageUrl
              : comfyInputViewUrl(referenceImageFilename)
            : null;
        if (faceReference) {
          try {
            const measured = await measureStillFaceMatch({
              referenceUrl: faceReference,
              imageUrl: checkUrl,
            });
            if (measured?.available) {
              faceMatch = { imageUrl, similarity: measured.similarity };
              recordFaceMatchScore(
                options.shared.model,
                measured.similarity,
                measured.similarity < STORY_MIN_FACE_MATCH
              );
            } else if (measured && !measured.available) {
              faceOffRef.current = measured.reason;
            }
          } catch (error) {
            console.warn('Story face check skipped:', error);
          }
        }
        const latest =
          storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
        recordGalleryPlayChecks(beat.promptId, {
          pose: match.score,
          poseMiss: miss,
          ...(visionUnchecked.length ? { unchecked: visionUnchecked } : {}),
          ...(faceMatch
            ? {
                face: faceMatch.similarity,
                faceMiss: faceMatch.similarity < STORY_MIN_FACE_MATCH,
              }
            : {}),
        });
        const checks = {
          poseMatch: {
            imageUrl,
            score: match.score,
            expectedPeople: match.expectedPeople,
            detectedPeople: match.detectedPeople,
            ...(match.extraPeople > 0 ? { extraPeople: match.extraPeople } : {}),
            ...(missView ? { missView } : {}),
            ...(groundSit ? { groundSit: true } : {}),
          },
          ...(faceMatch ? { faceMatch } : {}),
          ...(realismVerdict ? { realism: { imageUrl, rating: realismVerdict.rating } } : {}),
        };
        // Keep the scores on the take too, then show a clearly better earlier take
        // (take-scoring.ts) unless the player picked this one.
        const checked = {
          ...latest,
          ...checks,
          stillTakes: withRoleplayTakeChecks(latest, imageUrl, checks),
        };
        const autoPick = autoPickRoleplayStillTakePatch(checked, {
          minPose: DEFAULT_MIN_POSE_MATCH,
          minFace: STORY_MIN_FACE_MATCH,
        });
        updateToolSettings({
          story: patchRoleplayStoryBeat(storyRef.current, latest, {
            ...checks,
            stillTakes: checked.stillTakes,
            ...(autoPick ?? {}),
          }),
        });
      } catch (error) {
        // One bad still (timeout, missing file) shouldn't stop the others.
        skippedRef.current.add(imageUrl);
        console.warn('Story pose check skipped:', error);
      } finally {
        runningRef.current = false;
        setTick(value => value + 1);
      }
    })();
  }, [
    before,
    options.shared.model,
    referenceImageFilename,
    referenceImageUrl,
    storyRef,
    tick,
    toolSettings.story,
    updateToolSettings,
  ]);

  return { poseCheckOff };
}

/** A words-only ground-sit redo is judged on her feet first, its limbs on a looser bar. */
function wordsOnlyJudged(match: PoseMatchResult, wordsOnly: boolean): PoseMatchResult {
  return wordsOnly ? judgeWordsOnlyRedo(match) : match;
}
