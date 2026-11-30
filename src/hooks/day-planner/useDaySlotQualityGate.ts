'use client';

import { isRestoredTake } from '@/lib/day/planner';
import { loadLocations, withLocation } from '@/lib/location/records';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DayPlannerToolOrchestrationCore } from '@/hooks/day-planner/useDayPlannerToolOrchestrationCore';
import {
  isDayAdultMood,
  normalizeDayIntimateMix,
  normalizeDayMood,
  upsertDaySlotStill,
} from '@/lib/day/planner';
import {
  recordFaceMatchScore,
  poseLayoutFromKey,
  recordPoseMatchScore,
  recordSlotReviewOutcome,
} from '@/lib/play/metrics';
import { comfyInputViewUrl, measureStillFaceMatch } from '@/lib/face/match-client';
import { groundSitLineFor, groundSitRedoFor, judgeWordsOnlyRedo } from '@/lib/pose/ground-sit-redo';
import { detectStillPose } from '@/lib/pose/detect-client';
import { bodyIsUsable, savePoseLibraryEntry, type NormalizedBody } from '@/lib/pose/library';
import {
  DEFAULT_MIN_POSE_MATCH,
  describePoseMatch,
  POSE_LIBRARY_MIN_SCORE,
  POSE_MISMATCH_NUDGE,
  POSE_MISS_MAY_ACT,
  limbMissWords,
  posturePairWords,
  guidePostureContradictsWords,
  poseAllowsEitherSeat,
  scorePoseMatch,
  type PoseMatchResult,
  isCustomPoseKey,
} from '@/lib/pose/score';
import { isOpenPoseStyle } from '@/lib/pose/guide-prompt';
import {
  DEFAULT_SLOT_QUALITY_POLICY,
  decideSlotQuality,
  FACE_MISMATCH_NUDGE,
  flaggedSlotIds,
  recordSlotDecision,
  reviewOutfitLabel,
  slotRerollNudge,
  slotRerollsUsed,
  slotReviewChecks,
  type SlotQualityDecision,
  type SlotQualityLedger,
} from '@/lib/play/slot-quality';
import { buildFaceComparePair } from '@/lib/play/face-compare';
import { loadComfyGallery, recordGalleryPlayChecks } from '@/lib/gallery/comfyui-gallery';
import { isIntimateDuoStillPrompt } from '@/lib/still/clip-prompt';
import { comfyViewUrlForStill } from '@/lib/comfyui/still-comfy-url';
import { dayTwoTakesJudged, dayTwoTakesPending } from '@/lib/day/two-takes';
import {
  buildPoseMissView,
  gestureMissWords,
  poseLimbFixNudge,
  promptGivesHandsAJob,
  type PoseMissView,
} from '@/lib/pose/coaching';
import { actionText, gestureFixNudge } from '@/lib/pose/gesture';
import { betterTakeIndex, type TakeScores } from '@/lib/queue/take-scoring';
import { STILL_MIN_FACE_MATCH, describeFaceMatch } from '@/lib/face/match';
import { REALISM_MISS_REASON, REALISM_REDO_MARK, REALISM_REDOING_MARK } from '@/lib/still/realism';

type DaySlotAttempt = {
  imageUrl: string;
  promptId?: string;
  scores: TakeScores;
  decision: SlotQualityDecision;
  missView?: PoseMissView;
};
import { reviewDaySlotStill } from '@/lib/play/slot-review-client';
import { activeDayEvent } from '@/lib/day/event';

/**
 * Opt-in Day quality gate: when a still lands, vision-review it and requeue the slot (bounded
 * rerolls) if the face, hands, or outfit are broken. Reviews run one at a time and only while
 * the Day queue is idle so rerolls never overlap a Queue-all submit.
 *
 * When the slot had an Image 3 guide and ComfyUI has DWPose, the still's pose is also read back
 * and scored against the guide: a still that ignored its guide is rerolled, every score is logged
 * per guide style (the OpenPose-vs-legacy record), and well-matched stills feed the pose library.
 *
 * A vision call of its own rates how real the still looks (still-realism.ts): a still that looks drawn or
 * computer-made is redone once on a new seed ("Redone — looked computer-made" on the
 * card); a second computer-made take only warns.
 */
/** A failed review pauses the checks this long, doubling each time, at most the max. */
const REVIEW_RETRY_MS = 60_000;
const REVIEW_RETRY_MAX_MS = 15 * 60_000;

export function useDaySlotQualityGate(
  ctx: DayPlannerToolOrchestrationCore,
  faceFinish?: {
    /** Face finish will replace this still — review the finished one instead. */
    holdsStill: (still: { imageUrl?: string; promptId?: string }) => boolean;
    /** Bumps when Face finish handles a still, so held reviews get another look. */
    tick: number;
  }
) {
  const { autoReviewStills, busy, mounted, queueSlot, rerollNudgeRef, shared, slots, stills } = ctx;
  const { poseGuideExpectRef, poseVariantRef, wordsOnlyRedoRef } = ctx;
  const { plate, toolSettings, wardrobeLabelFor, stillsRef, updateToolSettings } = ctx;
  const { leadNoun, poseMissRedo } = ctx;

  const [qualityStatus, setQualityStatus] = useState<string | null>(null);
  const [qualityLedger, setQualityLedger] = useState<SlotQualityLedger>({});
  /** Last pose miss per slot: guide vs still skeleton and the limbs that differ. */
  const [poseMissViews, setPoseMissViews] = useState<Record<string, PoseMissView>>({});
  const [tick, setTick] = useState(0);
  const stillsEmpty = stills.length === 0;
  const [wasStillsEmpty, setWasStillsEmpty] = useState(stillsEmpty);
  // A new Day clears the stills — reset the visible ledger/status when that happens.
  if (stillsEmpty !== wasStillsEmpty) {
    setWasStillsEmpty(stillsEmpty);
    if (stillsEmpty) {
      setQualityLedger({});
      setQualityStatus(null);
      setPoseMissViews({});
    }
  }
  const ledgerRef = useRef<SlotQualityLedger>({});
  /** Every reviewed attempt per slot this Day, so a give-up can restore the best one. */
  const attemptsRef = useRef<Record<string, DaySlotAttempt[]>>({});
  const reviewedRef = useRef<Record<string, string>>({});
  const baselinedRef = useRef(false);
  const runningRef = useRef(false);
  /** The still being reviewed right now (its image URL), for Scene runs to wait on. */
  const reviewingUrlRef = useRef<string | null>(null);
  /**
   * Paused after a failed review, until this time (ms; 0: not paused). It was for the session
   * (a missing vision model shouldn't error on every still), which on a 2026-11-11 overnight run
   * left a scene's later shots unchecked and counted clean: now it tries again after a minute,
   * then two, four… up to a quarter-hour, and a review that works clears it.
   */
  const pausedRef = useRef(0);
  const failuresRef = useRef(0);
  /** Why the review is paused, for a Scene run to say so; null when it isn't. */
  const [checksPaused, setChecksPaused] = useState<string | null>(null);
  /** Set once the detector reports it is not installed — skip pose checks for the session. */
  const poseCheckOffRef = useRef<string | null>(null);
  const [poseCheckOff, setPoseCheckOff] = useState<string | null>(null);
  const faceCheckOffRef = useRef<string | null>(null);
  const [faceCheckOff, setFaceCheckOff] = useState<string | null>(null);

  useEffect(() => {
    if (!mounted) {
      return;
    }
    // A new Day clears the stills — start the review marks and ledger fresh.
    if (stills.length === 0) {
      baselinedRef.current = true;
      reviewedRef.current = {};
      attemptsRef.current = {};
      ledgerRef.current = {};
      // New Day, new layouts: rerolled variants start from the stable drawing again.
      poseVariantRef.current = {};
      // A new Day is a fresh chance for a gate that paused on a vision error.
      pausedRef.current = 0;
      failuresRef.current = 0;
      return;
    }
    // Stills already finished when Day mounted belong to an earlier film — never re-review them.
    if (!baselinedRef.current) {
      baselinedRef.current = true;
      for (const still of stills) {
        if (still.status === 'completed' && still.imageUrl) {
          reviewedRef.current[still.slotId] = still.imageUrl;
        }
      }
    }
  }, [mounted, poseVariantRef, stills]);

  useEffect(() => {
    if (!autoReviewStills) {
      pausedRef.current = 0;
      return;
    }
    if (
      !mounted ||
      busy ||
      runningRef.current ||
      Date.now() < pausedRef.current ||
      !baselinedRef.current
    ) {
      return;
    }
    const target = slots.find(slot => {
      const still = stills.find(entry => entry.slotId === slot.id);
      return (
        // The empty place (placeOnly): nobody to review.
        !slot.placeOnly &&
        still?.status === 'completed' &&
        Boolean(still.imageUrl) &&
        // A take put back from a saved scene had its passes when it landed.
        !isRestoredTake(still) &&
        reviewedRef.current[slot.id] !== still.imageUrl &&
        !faceFinish?.holdsStill(still) &&
        // Two takes: the player picks (and has judged the pick) — no automatic reroll.
        !dayTwoTakesPending(still) &&
        !dayTwoTakesJudged(still)
      );
    });
    const targetStill = target ? stills.find(entry => entry.slotId === target.id) : undefined;
    if (!target || !targetStill?.imageUrl) {
      return;
    }
    const imageUrl = targetStill.imageUrl;
    // The pose / face checks run in ComfyUI: durable gallery copies map back to the output.
    const checkUrl = comfyViewUrlForStill(targetStill, loadComfyGallery()) ?? imageUrl;
    reviewedRef.current[target.id] = imageUrl;
    runningRef.current = true;
    reviewingUrlRef.current = imageUrl;

    const mood = normalizeDayMood(toolSettings.dayMood);
    const companionsPossible =
      toolSettings.allowCompanions === true ||
      (isDayAdultMood(mood) && normalizeDayIntimateMix(toolSettings.intimateMix) !== 'solo');
    // Heat moods swap the Keep outfit for their own kit, so only check outfit on everyday days.
    const outfit =
      mood === 'everyday'
        ? reviewOutfitLabel({
            customDescription: toolSettings.customGarmentDescription,
            wardrobeId: target.wardrobeId,
            wardrobeLabel: wardrobeLabelFor(target.wardrobeId),
          })
        : undefined;

    // Compare against the plate that queued as Image 1 — if the still drifted off it, identity
    // lock failed. Solo only: with a companion in frame the reviewer cannot say which face to match.
    const referenceUrl = companionsPossible ? '' : plate?.imageUrl?.trim() || '';

    void (async () => {
      try {
        setQualityStatus(`Reviewing ${target.label}…`);
        const pair = referenceUrl
          ? await buildFaceComparePair({ referenceUrl, stillUrl: imageUrl })
          : null;
        // Pose check first (ComfyUI DWPose). Never blocks the vision review: a missing node
        // pack turns it off for the session; any other error just skips it for this still.
        const expectation = poseGuideExpectRef.current[target.id];
        let poseMatch: PoseMatchResult | null = null;
        let poseNote = '';
        let detectedPeople: NormalizedBody[] = [];
        let detectedAspect = 1;
        // Two-person intimate stills: no pose check (see useDayPoseMissRedo — it can't judge them
        // and only caused false rerolls); the face and vision review still run.
        const stillPrompt =
          loadComfyGallery().find(entry => entry.promptId === targetStill.promptId)?.prompt ?? '';
        const intimateDuo = isIntimateDuoStillPrompt(stillPrompt);
        if (expectation && !poseCheckOffRef.current && !intimateDuo) {
          setQualityStatus(`Checking ${target.label} pose…`);
          try {
            const detected = await detectStillPose(checkUrl);
            if (detected.available) {
              poseMatch = scorePoseMatch({
                guide: expectation.keypoints,
                guideAspect: expectation.aspect,
                detected: detected.pose,
                customPose: isCustomPoseKey(expectation.poseKey) && !expectation.wordsOnly,
                plannedPosture: expectation.plannedPosture,
                eitherSeat: poseAllowsEitherSeat(
                  expectation.poseKey,
                  expectation.beat ?? target.sceneHints
                ),
              });
              // A words-only ground-sit redo: on her feet first, its limbs on a looser bar.
              if (expectation.wordsOnly) poseMatch = judgeWordsOnlyRedo(poseMatch);
              // Keypoints can't read the posture against a clear guide, or the beat has a
              // visible action (the cup at the mouth, the phone up): one vision call asks both.
              if (poseMatch.score >= DEFAULT_MIN_POSE_MATCH) {
                setQualityStatus(`Checking ${target.label} gesture…`);
                const { checkStillPoseVision } = await import('@/lib/pose/gesture-vision-client');
                ({ match: poseMatch } = await checkStillPoseVision({
                  imageUrl,
                  beat: expectation.beat ?? target.sceneHints,
                  poseKey: expectation.poseKey,
                  lead: leadNoun,
                  guide: expectation.keypoints,
                  guideAspect: expectation.aspect,
                  detected: detected.pose,
                  match: poseMatch,
                  shared,
                }));
              }
              detectedPeople = detected.pose.people;
              const { width, height } = detected.pose.canvas;
              detectedAspect = width > 0 && height > 0 ? width / height : expectation.aspect;
              poseNote = describePoseMatch(poseMatch);
            } else {
              poseCheckOffRef.current = detected.reason;
              setPoseCheckOff(detected.reason);
            }
          } catch (error) {
            poseNote = `pose check skipped (${error instanceof Error ? error.message : 'error'})`;
          }
          // The map's posture against the scene's own words (a standing map, "she sits"): the
          // words drew the still, so the map cannot judge it.
          if (
            poseMatch &&
            guidePostureContradictsWords(poseMatch, expectation.beat ?? target.sceneHints)
          ) {
            poseNote = 'pose not judged — the pose drawing disagrees with the scene words';
            poseMatch = null;
          }
        }
        // Face check (ComfyUI FaceAnalysis): solo stills only — with a companion in frame the
        // detector can't know which face should be the Cast.
        let faceMatch: number | null = null;
        const faceReferenceUrl = referenceUrl
          ? referenceUrl.includes('/api/comfyui/view?')
            ? referenceUrl
            : comfyInputViewUrl(plate?.filename)
          : null;
        if (faceReferenceUrl && !faceCheckOffRef.current) {
          setQualityStatus(`Checking ${target.label} face…`);
          try {
            const measured = await measureStillFaceMatch({
              referenceUrl: faceReferenceUrl,
              imageUrl: checkUrl,
            });
            if (measured?.available) {
              faceMatch = measured.similarity;
            } else if (measured && !measured.available) {
              faceCheckOffRef.current = measured.reason;
              setFaceCheckOff(measured.reason);
            }
          } catch (error) {
            console.warn('Day face check skipped:', error);
          }
        }
        setQualityStatus(`Reviewing ${target.label}…`);
        // How real it looks: its own vision call (in the review prompt it never fired).
        // And where it is: the place check rides the same upload (still-place.ts).
        const { checkStillRealismAndPlace } = await import('@/lib/pose/gesture-vision-client');
        // A shot set in a location record (M8 T4) is checked against that place: its name and look.
        const location = target.locationId
          ? loadLocations().find(entry => entry.id === target.locationId)
          : undefined;
        const looked = await checkStillRealismAndPlace({
          imageUrl: checkUrl,
          place: location ? withLocation(target.location, location) : target.location,
          // What happens there: a café being repainted is still the café (still/place.ts).
          ...(target.sceneHints?.trim() ? { moment: actionText(target.sceneHints) } : {}),
          shared,
        }).catch(() => ({ realism: null, place: null }));
        const realism = looked.realism;
        const report = await reviewDaySlotStill({
          imageUrl: pair ?? imageUrl,
          ...(pair ? { outfitImageUrl: imageUrl } : {}),
          context: {
            beat: target.sceneHints,
            setting: target.location,
            outfit,
            expectedPeople: companionsPossible ? 'any' : 1,
            referencePair: Boolean(pair),
          },
          shared,
        });
        let poseLimbNudge = '';
        let currentMissView: PoseMissView | undefined;
        const decision = decideSlotQuality(
          report,
          slotRerollsUsed(ledgerRef.current, target.id),
          // A pose miss is advisory unless the player opted into redoing it.
          { ...DEFAULT_SLOT_QUALITY_POLICY, poseRerolls: poseMissRedo },
          {
            poseMatch: poseMatch?.score ?? null,
            faceMatch,
            // A third body in a duo, or a stranger beside a solo. Skipped on clothed days with
            // companions on and a one-person guide — a friend in frame is allowed there.
            extraPeople:
              poseMatch &&
              !(companionsPossible && !isDayAdultMood(mood) && poseMatch.expectedPeople < 2)
                ? { extra: poseMatch.extraPeople, expected: poseMatch.expectedPeople }
                : null,
            photoLook: realism?.rating ?? null,
            realismRedone: ledgerRef.current[target.id]?.realismRedone === true,
            place: looked.place,
          }
        );
        if (faceMatch !== null) {
          recordFaceMatchScore(shared.model, faceMatch, Boolean(decision.faceMiss));
        }
        if (poseMatch && expectation) {
          recordPoseMatchScore(
            expectation.style,
            poseMatch.score,
            Boolean(decision.poseMiss),
            poseLayoutFromKey(expectation.poseKey),
            { cued: expectation.cued === true }
          );
          // A kept still that followed its guide closely is a real body in that layout:
          // save the detected skeletons (lead first) so later guides can reuse them.
          const ordered = poseMatch.assignment.map(index => detectedPeople[index]);
          const missView = decision.poseMiss
            ? buildPoseMissView({
                imageUrl,
                score: poseMatch.score,
                guide: expectation.keypoints,
                guideAspect: expectation.aspect,
                still: ordered,
                stillAspect: detectedAspect,
                posture: posturePairWords(poseMatch),
                limbs: limbMissWords(poseMatch),
                gesture: gestureMissWords(poseMatch),
              })
            : null;
          poseLimbNudge = [
            missView
              ? poseLimbFixNudge(missView.misses, 3, {
                  handsInWords: promptGivesHandsAJob(stillPrompt),
                })
              : '',
            decision.poseMiss
              ? gestureFixNudge(gestureMissWords(poseMatch), expectation.poseKey, leadNoun)
              : '',
          ]
            .filter(Boolean)
            .join(' ');
          currentMissView = missView ?? undefined;
          setPoseMissViews(previous => {
            if (!missView && !previous[target.id]) return previous;
            const next = { ...previous };
            if (missView) next[target.id] = missView;
            else delete next[target.id];
            return next;
          });
          if (
            decision.action === 'keep' &&
            !expectation.poseKey.startsWith('photo:') &&
            isOpenPoseStyle(expectation.style) &&
            poseMatch.score >= POSE_LIBRARY_MIN_SCORE &&
            ordered.every(body => body && bodyIsUsable(body))
          ) {
            savePoseLibraryEntry({
              id: `${expectation.poseKey}-${Date.now().toString(36)}`,
              key: expectation.poseKey,
              aspect: detectedAspect,
              people: ordered as NormalizedBody[],
              score: poseMatch.score,
              createdAt: Date.now(),
            });
          }
        }
        const poseSuffix = [poseNote, faceMatch !== null ? describeFaceMatch(faceMatch) : '']
          .filter(Boolean)
          .map(note => ` · ${note}`)
          .join('');
        // The scores follow the still into the Gallery (badge, "missed" filter, best-match sort).
        // A review that works ends any back-off.
        failuresRef.current = 0;
        recordGalleryPlayChecks(targetStill.promptId, {
          ...(poseMatch ? { pose: poseMatch.score, poseMiss: Boolean(decision.poseMiss) } : {}),
          ...(faceMatch !== null ? { face: faceMatch, faceMiss: Boolean(decision.faceMiss) } : {}),
          // And the vision verdicts, so they become findings like the rest (M7 T2).
          ...slotReviewChecks({
            report,
            outfit,
            place: looked.place,
            gesture: poseMatch ? { missed: gestureMissWords(poseMatch) } : null,
          }),
        });
        const attempts = [
          ...(attemptsRef.current[target.id] ?? []),
          {
            imageUrl,
            promptId: targetStill.promptId,
            scores: {
              pose: poseMatch?.score ?? null,
              face: faceMatch,
              overall: decision.overall ?? null,
            },
            decision,
            missView: currentMissView,
          },
        ].slice(-6);
        attemptsRef.current[target.id] = attempts;
        // Out of rerolls: if an earlier attempt was clearly better (take-scoring.ts: fewer misses
        // that count, and no worse a review), put it back instead of the last one.
        const restoreIndex =
          decision.action === 'flag'
            ? betterTakeIndex(
                attempts.map(attempt => attempt.scores),
                attempts.length - 1,
                { minPose: DEFAULT_MIN_POSE_MATCH, minFace: STILL_MIN_FACE_MATCH }
              )
            : null;
        const restored = restoreIndex !== null ? attempts[restoreIndex] : undefined;
        if (restored) {
          reviewedRef.current[target.id] = restored.imageUrl;
          updateToolSettings({
            stills: upsertDaySlotStill(stillsRef.current, {
              slotId: target.id,
              imageUrl: restored.imageUrl,
              promptId: restored.promptId,
              status: 'completed',
            }),
          });
          setPoseMissViews(previous => {
            const next = { ...previous };
            if (restored.missView) next[target.id] = restored.missView;
            else delete next[target.id];
            return next;
          });
        }
        const shownDecision = restored
          ? restored.decision.action === 'keep'
            ? restored.decision
            : { ...restored.decision, action: 'flag' as const }
          : decision;
        ledgerRef.current = recordSlotDecision(ledgerRef.current, target.id, shownDecision);
        setQualityLedger(ledgerRef.current);
        recordSlotReviewOutcome(decision.action);

        if (decision.action === 'keep') {
          setQualityStatus(
            decision.warnings.length > 0
              ? `${target.label} passed (${decision.overall}/5${poseSuffix}) — ${decision.warnings.join(', ')}.`
              : `${target.label} passed review (${decision.overall}/5${poseSuffix}).`
          );
        } else if (decision.action === 'flag' && restored) {
          const pct = (value: number | null | undefined) =>
            value == null ? '—' : `${Math.round(value * 100)}%`;
          const [check, was, now] = POSE_MISS_MAY_ACT
            ? ['pose', restored.scores.pose, poseMatch?.score]
            : ['face', restored.scores.face, faceMatch];
          setQualityStatus(
            `${target.label}: kept an earlier take — ${check} match ${pct(was)} vs ${pct(
              now
            )} on the last try.${
              shownDecision.action === 'flag'
                ? ` Still worth a look: ${shownDecision.reasons.join(', ')}.`
                : ''
            }`
          );
        } else if (decision.action === 'flag') {
          setQualityStatus(
            `${target.label} needs a look: ${decision.reasons.join(', ')}. Retry or reroll it.`
          );
        } else if (activeDayEvent(toolSettings.dayEvent, slots)) {
          // One event: the moments after this one were made from it, so a silent redo would
          // break the chain (and wiped a clip mid-Animate, live 2026-10-12) — flag it instead.
          setQualityStatus(
            `${target.label} needs a look: ${decision.reasons.join(', ')}. Redo it by hand — then redo the moments after it too.`
          );
        } else {
          // She sat on the ground for a crouch / off-balance guide: the reroll goes out without
          // the map, in crouch words (ground-sit-redo.ts) — and a words-only take rerolled for
          // anything else stays words-only (the map would sit her down again).
          // Rerolled for the pose itself (the opt-in), not for something else on an advisory miss.
          const poseReroll = Boolean(decision.poseMiss) && poseMissRedo;
          const groundSit =
            poseReroll && poseMatch && expectation
              ? groundSitRedoFor(poseMatch, {
                  body: expectation.keypoints[0],
                  aspect: expectation.aspect,
                })
              : null;
          const wordsOnly = groundSit?.words ?? expectation?.wordsOnly;
          if (wordsOnly && expectation) {
            wordsOnlyRedoRef.current[target.id] = { words: wordsOnly, expectation };
          }
          const nudge = [
            slotRerollNudge(report.flags),
            poseReroll && !groundSit ? POSE_MISMATCH_NUDGE : '',
            poseReroll && !groundSit ? poseLimbNudge : '',
            decision.faceMiss ? FACE_MISMATCH_NUDGE : '',
          ]
            .filter(Boolean)
            .join(' ');
          if (nudge) {
            rerollNudgeRef.current[target.id] = nudge;
          }
          // Broken bodies (extra people, merged limbs…) often come from the layout itself —
          // try a different arrangement. A pure pose miss keeps the guide and retries the render.
          const onlyPoseMiss = poseReroll && decision.reasons.length === 1;
          if (!onlyPoseMiss) {
            poseVariantRef.current[target.id] = (poseVariantRef.current[target.id] ?? 0) + 1;
          }
          setQualityStatus(
            groundSit
              ? groundSitLineFor(
                  `Requeueing ${target.label} without the pose map — she sat on the ground (${decision.reasons.join(', ')}).`,
                  leadNoun
                )
              : `Requeueing ${target.label}: ${decision.reasons.join(', ')}.`
          );
          await queueSlot(target);
        }
      } catch (error) {
        // Stop for a while so a missing vision model doesn't error on every slot; then try again.
        failuresRef.current += 1;
        const waitMs = Math.min(
          REVIEW_RETRY_MAX_MS,
          REVIEW_RETRY_MS * 2 ** (failuresRef.current - 1)
        );
        pausedRef.current = Date.now() + waitMs;
        const message = error instanceof Error ? error.message : 'Review failed.';
        console.warn('Auto-review paused:', error);
        setQualityStatus(`Auto-review paused: ${message}`);
        setChecksPaused(message);
        setTimeout(() => {
          setChecksPaused(null);
          setTick(value => value + 1);
        }, waitMs + 100);
      } finally {
        runningRef.current = false;
        reviewingUrlRef.current = null;
        setTick(value => value + 1);
      }
    })();
  }, [
    autoReviewStills,
    busy,
    faceFinish,
    leadNoun,
    poseMissRedo,
    mounted,
    plate,
    poseGuideExpectRef,
    poseVariantRef,
    wordsOnlyRedoRef,
    queueSlot,
    rerollNudgeRef,
    shared,
    slots,
    stills,
    stillsRef,
    tick,
    toolSettings.allowCompanions,
    toolSettings.dayEvent,
    toolSettings.customGarmentDescription,
    toolSettings.dayMood,
    toolSettings.intimateMix,
    updateToolSettings,
    wardrobeLabelFor,
  ]);

  /**
   * A finished still Auto-review will look at and hasn't yet, or is looking at now — the same
   * stills the review above picks up. A Scene run waits on it as on the after-checks (D24).
   */
  const autoReviewPending = useCallback(
    (still: {
      slotId?: string;
      imageUrl?: string;
      promptId?: string;
      status?: string;
      restoredFor?: string;
    }) => {
      if (!autoReviewStills || Date.now() < pausedRef.current || !still.slotId) return false;
      if (still.status !== 'completed' || !still.imageUrl || isRestoredTake(still)) return false;
      if (!slots.some(slot => slot.id === still.slotId && !slot.placeOnly)) return false;
      const full = stills.find(
        entry => entry.slotId === still.slotId && entry.imageUrl === still.imageUrl
      );
      if (
        full &&
        (faceFinish?.holdsStill(full) || dayTwoTakesPending(full) || dayTwoTakesJudged(full))
      ) {
        return false;
      }
      return (
        reviewedRef.current[still.slotId] !== still.imageUrl ||
        reviewingUrlRef.current === still.imageUrl
      );
    },
    [autoReviewStills, faceFinish, slots, stills]
  );

  // Card marks for a slot redone because a take looked computer-made.
  const realismMarks: Record<string, string> = {};
  if (autoReviewStills) {
    for (const [slotId, entry] of Object.entries(qualityLedger)) {
      if (!entry.realismRedone) continue;
      realismMarks[slotId] =
        entry.lastDecision === 'reroll' && entry.lastReasons?.includes(REALISM_MISS_REASON)
          ? REALISM_REDOING_MARK
          : REALISM_REDO_MARK;
    }
  }

  return {
    autoReviewPending,
    /** Whether the stills are checked when they land (Auto-review). */
    autoReviewOn: autoReviewStills,
    checksPaused: autoReviewStills ? checksPaused : null,
    realismMarks,
    qualityStatus: autoReviewStills
      ? qualityStatus
        ? [
            qualityStatus,
            poseCheckOff ? `(Pose check off: ${poseCheckOff})` : '',
            faceCheckOff ? `(Face check off: ${faceCheckOff})` : '',
          ]
            .filter(Boolean)
            .join(' ')
        : qualityStatus
      : null,
    qualityLedger,
    poseMissViews,
    flaggedSlotIds: flaggedSlotIds(qualityLedger),
  };
}
