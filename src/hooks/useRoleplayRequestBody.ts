'use client';

import { storyBioPlayedForSession } from '@/lib/play/cast';
import { storyHintsWithLook } from '@/lib/story/cast-lines';
import { withCastPlace } from '@/lib/cast/places';
import { leadIsMan } from '@/hooks/roleplay/useRoleplayBeatQueueCore';
import { useCallback, type MutableRefObject } from 'react';
import { getCharacter } from '@/lib/character/os';
import { getCachedClothingLabel } from '@/lib/wardrobe/clothing-catalog-client';
import {
  buildRoleplayRequestBody,
  resolveRoleplayWardrobeFields,
} from '@/lib/story/roleplay-play-core';
import {
  mergeRoleplayRejectedScenes,
  type RoleplayBio,
  type RoleplayContentId,
  type RoleplayPlayAs,
  type RoleplayScene,
  type RoleplayTone,
} from '@/lib/story/roleplay';
import type { SharedToolSettings } from '@/lib/settings/cache';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { loadLocations } from '@/lib/location/records';

type UseRoleplayRequestBodyOptions = {
  shared: SharedToolSettings;
  personaId: string;
  toolSettings: RoleplayToolCache;
  tone: RoleplayTone;
  content: RoleplayContentId;
  playAsResolved: RoleplayPlayAs;
  hasReferenceImage: boolean;
  bio: RoleplayBio | undefined;
  rejectedScenesMemory: RoleplayScene[];
  scenesRef: MutableRefObject<RoleplayScene[]>;
};

export function useRoleplayRequestBody({
  shared,
  personaId,
  toolSettings,
  tone,
  content,
  playAsResolved,
  hasReferenceImage,
  bio,
  rejectedScenesMemory,
  scenesRef,
}: UseRoleplayRequestBodyOptions) {
  return useCallback(
    (
      action: 'bio' | 'scenes' | 'prompt',
      situation?: Parameters<typeof buildRoleplayRequestBody>[0]['situation']
    ) => {
      const wardrobe = resolveRoleplayWardrobeFields({
        wardrobeId: toolSettings.wardrobeId,
        lockedWardrobeId: shared.lockedWardrobeId,
        wardrobeLabel: toolSettings.wardrobeId
          ? getCachedClothingLabel(toolSettings.wardrobeId) || undefined
          : undefined,
        customGarmentUrl: toolSettings.customGarmentImageUrl,
        customGarmentFilename: toolSettings.customGarmentImageFilename,
        customGarmentDescription: toolSettings.customGarmentDescription,
      });
      return buildRoleplayRequestBody({
        action,
        situation,
        shared,
        personaId,
        customPersona: toolSettings.customPersona,
        characterName: toolSettings.characterName,
        // With the active look's Look notes (switching looks switches them).
        extraHints: storyHintsWithLook(
          toolSettings.extraHints,
          getCharacter(shared.activeCharacterId)
        ),
        // Her home / office look the same in every scene set there (cast-places.ts).
        setting:
          withCastPlace(
            toolSettings.setting,
            getCharacter(shared.activeCharacterId),
            leadIsMan() ? 'man' : 'woman',
            loadLocations()
          ) ?? toolSettings.setting,
        tone,
        content,
        allowGore: toolSettings.allowGore,
        hasReferenceImage: playAsResolved === 'photo' && hasReferenceImage,
        isolatedSubject:
          playAsResolved === 'photo' &&
          hasReferenceImage &&
          toolSettings.referenceIsolated === true,
        // The Cast's personality, when a sync kept it over Story's older copy (one home).
        bio: storyBioPlayedForSession(toolSettings.activeSessionId, bio),
        story: toolSettings.story,
        rejectedScenes: mergeRoleplayRejectedScenes(rejectedScenesMemory, scenesRef.current),
        wardrobeLabel: wardrobe.wardrobeLabel,
        garmentDescription: wardrobe.garmentDescription,
        hasGarmentReference: wardrobe.hasGarmentReference,
        intimateMix: toolSettings.intimateMix,
        lead: getCharacter(shared.activeCharacterId),
        storyFacts: toolSettings.storyFacts,
      });
    },
    [
      bio,
      content,
      toolSettings.activeSessionId,
      hasReferenceImage,
      personaId,
      playAsResolved,
      rejectedScenesMemory,
      scenesRef,
      shared,
      tone,
      toolSettings.allowGore,
      toolSettings.storyFacts,
      toolSettings.characterName,
      toolSettings.customGarmentDescription,
      toolSettings.customGarmentImageFilename,
      toolSettings.customGarmentImageUrl,
      toolSettings.customPersona,
      toolSettings.extraHints,
      toolSettings.intimateMix,
      toolSettings.referenceIsolated,
      toolSettings.setting,
      toolSettings.story,
      toolSettings.wardrobeId,
    ]
  );
}
