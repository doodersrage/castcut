'use client';

import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import {
  getCharacter,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
} from '@/lib/character/os';
import { roleplayLookPlateFieldsFromCharacter } from '@/lib/fitting/room';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { savedStoryHasLatePhoto } from '@/lib/story/late-photo';

type StoryCastPhotoOptions = {
  mounted: boolean;
  activeCharacterId: string | undefined;
  /**
   * The Cast a link has just replaced (useRoleplayLookPackDeepLink): the page still has it as the
   * active one, and its picture went into the linked Cast's story (#643).
   */
  replacedCastRef: RefObject<string | null>;
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
};

/**
 * Desk Story. After Cast switch, Play scrub clears Story refs — reseed From-photo from the new
 * Cast. A photo of another Cast is re-seeded too: one Cast's Story kept another's cutout (UI
 * review 2026-10-08) because only an empty photo was filled.
 */
export function useDeskStoryCastPhoto({
  mounted,
  activeCharacterId,
  replacedCastRef,
  toolSettings,
  updateToolSettings,
}: StoryCastPhotoOptions): void {
  const seededCastRef = useRef<string | null>(null);
  useEffect(() => {
    if (!mounted) {
      return;
    }
    const characterId = activeCharacterId?.trim();
    if (!characterId || characterId === replacedCastRef.current) {
      return;
    }
    const previousCast = seededCastRef.current;
    seededCastRef.current = characterId;
    if (previousCast !== characterId && savedStoryHasLatePhoto(characterId)) {
      updateToolSettings({ referenceCharacterId: characterId });
      return;
    }
    const hasPhoto = Boolean(
      toolSettings.referenceImageUrl?.trim() || toolSettings.referenceImageFilename?.trim()
    );
    const owner = toolSettings.referenceCharacterId?.trim();
    const otherCast =
      (Boolean(owner) && owner !== characterId) ||
      (Boolean(previousCast) && previousCast !== characterId);
    if (hasPhoto && !otherCast) {
      return;
    }
    const fields = roleplayLookPlateFieldsFromCharacter(getCharacter(characterId));
    if (!fields) {
      return;
    }
    updateToolSettings(fields);
  }, [
    mounted,
    activeCharacterId,
    replacedCastRef,
    toolSettings.referenceCharacterId,
    toolSettings.referenceImageFilename,
    toolSettings.referenceImageUrl,
    updateToolSettings,
  ]);
}

/**
 * Phone Story. Take the active Cast's look plate when Story has none (as desk Story does). Without
 * this the phone page said "no plate" and blocked rolling until desk Story had been opened once in
 * the same browser. Re-runs when the Cast roster arrives (it can hydrate after this page mounts).
 */
export function usePhoneStoryCastPhoto({
  mounted,
  activeCharacterId,
  replacedCastRef,
  toolSettings,
  updateToolSettings,
}: StoryCastPhotoOptions): void {
  const hasReferenceImage = Boolean(
    toolSettings.referenceImageUrl?.trim() || toolSettings.referenceImageFilename?.trim()
  );
  const castRoster = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  useEffect(() => {
    if (!mounted || hasReferenceImage) {
      return;
    }
    const characterId = activeCharacterId?.trim();
    if (!characterId || characterId === replacedCastRef.current) {
      return;
    }
    if (savedStoryHasLatePhoto(characterId)) {
      return;
    }
    const fields = roleplayLookPlateFieldsFromCharacter(getCharacter(characterId));
    if (fields) {
      updateToolSettings(fields);
    }
  }, [
    castRoster,
    hasReferenceImage,
    mounted,
    activeCharacterId,
    replacedCastRef,
    updateToolSettings,
  ]);
}
