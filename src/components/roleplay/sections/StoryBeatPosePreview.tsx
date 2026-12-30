'use client';

import { plateUrl, shownPlateUrl } from '@/lib/gallery/shared-plate';
import { storyCompanionRating, storyPoseForcePeople } from '@/lib/story/scene-people';
import { composedPoseForScene } from '@/lib/pose/compose';
import { useMemo } from 'react';
import PosePreview, { type PosePicks } from '@/components/pose/PosePreview';
import { useWeakPoseLayouts } from '@/hooks/useWeakPoseLayouts';
import {
  photoPoseForStill,
  sceneTextFromStoryPoseInput,
  type PoseGuideBuildOptions,
} from '@/lib/day/pose-guide';
import { applySeatedOralFallback, mergePickedPose, pickedStillCamera } from '@/lib/day/slot-pose';
import { mergeAvoidedPoseLayouts, modelPlainPostureBase } from '@/lib/pose/guide-prompt';
import {
  isRoleplayAdultContent,
  resolveRoleplayToneAndContent,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { loadSettingsCache } from '@/lib/settings/cache';

/** Whether a beat has any pose choice set (keeps its Pose section open). */
export function storyBeatHasPosePicks(beat: RoleplayStoryBeat): boolean {
  return Boolean(
    beat.poseLayout || beat.posePhoto || beat.poseCamera || beat.poseLead || beat.poseLook
  );
}

/**
 * Pose preview on a Story beat card — the stance the next queue / retry draws for Image 3.
 * Collapsed so the reel stays scannable.
 */
export default function StoryBeatPosePreview({
  beat,
  index,
  busy,
  onPoseChange,
}: {
  beat: RoleplayStoryBeat;
  index: number;
  busy: boolean;
  onPoseChange: (beat: RoleplayStoryBeat, patch: PosePicks) => void;
}) {
  const playWeakLayouts = useWeakPoseLayouts();
  // Same routing the queue applies (FLUX.2 Klein draws hug as a plain side-by-side pair).
  const model = loadSettingsCache().shared.model;
  const weakLayouts = useMemo(
    () => mergeAvoidedPoseLayouts(playWeakLayouts, model),
    [model, playWeakLayouts]
  );
  // The other beats' titles, as the queue passes them: a blurb that quotes one ("…the fallout
  // of milk pitcher duel") does not take its pose from the quote.
  const quotedTitles = ((loadSettingsCache().tools.roleplay?.story ?? []) as RoleplayStoryBeat[])
    .filter(entry => !(entry.id === beat.id && entry.at === beat.at))
    .map(entry => entry.title)
    .join('\n');
  // The rating decides whether a sex layout may be drawn, as in the queue. Without it a clean
  // story's "leans against a brick wall" previewed as the two-person wall layout while the
  // still (and the scene card's figure) drew a lean.
  const roleplayCache = loadSettingsCache().tools.roleplay;
  const content = resolveRoleplayToneAndContent(
    roleplayCache?.tone,
    roleplayCache?.content
  ).content;
  const adult = isRoleplayAdultContent(content);
  // Clean and PG-13: "him" or a group draws a second figure, as the queue does.
  const companions = storyCompanionRating(content);
  // People → Solo on an adult story draws one figure, as the queue does.
  const soloStory = adult && roleplayCache?.intimateMix === 'solo';
  // Her picture behind the figure in the editor: the story's reference image.
  const backdropUrl =
    shownPlateUrl(
      plateUrl(roleplayCache?.referenceImageUrl, roleplayCache?.referenceImageFilename)
    ) || undefined;
  const rawSceneText = useMemo(
    () =>
      sceneTextFromStoryPoseInput({
        title: beat.title,
        blurb: beat.blurb,
        prompt: beat.prompt,
        quotedTitles: quotedTitles ? quotedTitles.split('\n') : [],
        allowIntimate: adult,
      }),
    [adult, beat.blurb, beat.prompt, beat.title, quotedTitles]
  );
  const playerPosed = Boolean(beat.poseLayout || beat.posePhoto);
  const oralFallback = useMemo(() => {
    const written = mergePickedPose(beat.poseLayout, beat.pose, beat.blurb);
    if (playerPosed) {
      return { applied: false, guideText: rawSceneText, pose: written };
    }
    return applySeatedOralFallback({
      adult,
      model,
      beatText: beat.blurb,
      guideText: rawSceneText,
      pose: written,
    });
  }, [adult, beat.blurb, beat.pose, beat.poseLayout, model, playerPosed, rawSceneText]);
  const sceneText = oralFallback.guideText;
  // Same options the queue passes to buildStoryPoseGuide.
  const options = useMemo((): PoseGuideBuildOptions => {
    const pose = oralFallback.pose;
    const composed = composedPoseForScene({
      pose,
      sceneText: beat.blurb,
      playerPosed,
    });
    return {
      ...(pose ? { pose } : {}),
      variant: beat.poseVariant ?? 0,
      // A two-figure custom pose is a duo; People → Solo draws its lead only.
      ...(beat.posePhoto
        ? { photoPose: photoPoseForStill(beat.posePhoto, soloStory ? 1 : undefined) }
        : composed
          ? { photoPose: composed }
          : {}),
      // A custom 3D pose's own camera, else the beat's Camera row.
      ...(pickedStillCamera(beat) ? { camera: pickedStillCamera(beat)!.choice } : {}),
      ...(beat.poseLead ? { leadSide: beat.poseLead } : {}),
      ...(beat.poseLook ? { look: beat.poseLook } : {}),
      ...(modelPlainPostureBase(model) ? { plainPostureBase: modelPlainPostureBase(model) } : {}),
      allowIntimate: adult,
      ...(() => {
        const people = storyPoseForcePeople({
          text: beat.blurb,
          adult,
          solo: soloStory,
          playerPosed: Boolean(beat.poseLayout || beat.posePhoto),
          companions,
          cardPeople: pose?.people,
        });
        return people ? { forcePeople: people } : {};
      })(),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the beat's pose fields only; the beat object changes on every reel save
  }, [
    adult,
    companions,
    soloStory,
    model,
    beat.blurb,
    beat.pose,
    beat.poseCamera,
    beat.poseLayout,
    beat.poseLead,
    beat.poseLook,
    beat.posePhoto,
    beat.poseVariant,
    oralFallback.pose,
    playerPosed,
  ]);
  // "From a photo": how many people this scene draws, read from the scene as if nothing were
  // picked (a solo story is one; a scene naming a second person is two; else the photo decides).
  const photoPeople = storyPoseForcePeople({
    text: beat.blurb,
    adult,
    solo: soloStory,
    playerPosed: false,
    companions,
    cardPeople: beat.pose?.people,
  });
  const picked = storyBeatHasPosePicks(beat);
  return (
    <details
      className="type-caption text-[var(--text-muted)]"
      data-testid="story-beat-pose"
      open={picked || undefined}
    >
      <summary className="cursor-pointer">Pose{picked ? ' · picked' : ''}</summary>
      <div className="mt-1.5">
        <PosePreview
          sceneText={sceneText || undefined}
          options={options}
          fallbackIndex={index}
          picks={beat}
          weakLayouts={weakLayouts}
          disabled={busy}
          compact
          testIdPrefix="story-beat-pose-preview"
          backdropUrl={backdropUrl}
          backdropLabel="the story's picture"
          photoPeople={photoPeople}
          onChange={patch => onPoseChange(beat, patch)}
        />
      </div>
    </details>
  );
}
