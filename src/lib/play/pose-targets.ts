/**
 * Where a pose read from a gallery still can go: a Day slot or a Story beat (as its photo
 * pose), mirroring what "From a photo…" does in the pose preview. Pure list updates plus thin
 * settings wrappers.
 */

import { UI_LABELS } from '../app/ui-labels';
import type { PhotoPose } from '@/lib/pose/types';
import type { DaySlot } from '@/lib/day/planner';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { loadSettingsCache, saveToolSettings } from '@/lib/settings/cache';

/** Set a slot's pose to `pose` (drawn exactly; the picked layout / variant are cleared). */
export function withDaySlotPose(slots: DaySlot[], slotId: string, pose: PhotoPose): DaySlot[] {
  return slots.map(slot =>
    slot.id === slotId
      ? { ...slot, posePhoto: pose, poseLayout: undefined, poseVariant: undefined }
      : slot
  );
}

/** Beat key: id + at (beats with the same id across rolls are told apart by `at`). */
export function storyBeatKey(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): string {
  return `${beat.id}@${beat.at}`;
}

export function withStoryBeatPose(
  story: RoleplayStoryBeat[],
  beatKey: string,
  pose: PhotoPose
): RoleplayStoryBeat[] {
  return story.map(beat =>
    storyBeatKey(beat) === beatKey
      ? { ...beat, posePhoto: pose, poseLayout: undefined, poseVariant: undefined }
      : beat
  );
}

import type { PoseTargetGroup, PoseTargetOption } from '@/lib/pose/targets';
import { loadDayBoard } from '@/lib/day/day-board-client';

/** Day slots the pose can go to (label · beat). */
export function daySlotPoseTargets(): PoseTargetOption[] {
  const slots = (loadDayBoard().slots ?? []) as DaySlot[];
  return slots.map(slot => ({
    key: slot.id,
    label: slot.sceneHints?.trim()
      ? `${slot.label} · ${slot.sceneHints.trim().slice(0, 40)}`
      : slot.label,
  }));
}

/** Story beats the pose can go to (number · title). */
export function storyBeatPoseTargets(): PoseTargetOption[] {
  const story = (loadSettingsCache().tools.roleplay?.story ?? []) as RoleplayStoryBeat[];
  return story.map((beat, index) => ({
    key: storyBeatKey(beat),
    label: `${index + 1}. ${beat.title?.trim() || 'Scene'}`,
  }));
}

export function applyPoseToDaySlot(slotId: string, pose: PhotoPose): void {
  const slots = (loadDayBoard().slots ?? []) as DaySlot[];
  saveToolSettings('day', { slots: withDaySlotPose(slots, slotId, pose) });
}

export function applyPoseToStoryBeat(beatKey: string, pose: PhotoPose): void {
  const story = (loadSettingsCache().tools.roleplay?.story ?? []) as RoleplayStoryBeat[];
  saveToolSettings('roleplay', { story: withStoryBeatPose(story, beatKey, pose) });
}

/** Play's pose targets for the Gallery pose dialog (registered by play-features.ts). */
export const PLAY_POSE_TARGET_GROUPS: PoseTargetGroup[] = [
  {
    id: 'day',
    heading: 'Use for a moment in Short',
    pickerLabel: 'Moment in Short',
    options: daySlotPoseTargets,
    apply: applyPoseToDaySlot,
    doneText: 'The moment will draw this pose.',
    href: '/day',
  },
  {
    id: 'story',
    heading: `Use for a Story ${UI_LABELS.storyChoice}`,
    pickerLabel: `Story ${UI_LABELS.storyChoice}`,
    options: storyBeatPoseTargets,
    apply: applyPoseToStoryBeat,
    doneText: `The ${UI_LABELS.storyChoice}'s next queue or retry draws this pose.`,
    href: '/story',
  },
];
