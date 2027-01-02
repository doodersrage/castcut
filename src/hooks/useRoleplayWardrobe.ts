'use client';

import { useFootwearPhoto } from '@/hooks/useFootwearPhoto';
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { parseCharacterHints } from '@/lib/character/hints';
import { getCharacter, roleplaySessionIdForCast } from '@/lib/character/os';
import { subjectGenderToClothingGender } from '@/lib/wardrobe/clothing-gender';
import { fetchClothingSelectOptions } from '@/lib/wardrobe/clothing-catalog-client';
import { applyCustomGarmentUpload } from '@/lib/fitting/custom-garment-apply';
import {
  removeSavedFittingGarment,
  saveFittingGarment,
  loadSavedFittingGarments,
  updateSavedFittingGarmentDescription,
} from '@/lib/fitting/saved-garments';
import { collectIsolateSourceUrls } from '@/lib/edit/isolate-subject';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { resolveStillFileForVisionScan } from '@/lib/vision/scan-still';
import { watchStoryClothes } from '@/lib/story/late-photo';
import { activeStoryCastId } from '@/lib/story/late-send';
import { noteStoryKitFilled } from '@/lib/story/roleplay-library';
import { scanStillWithVision } from '@/lib/vision/still-scan-client';
import {
  countWardrobeOptionsForFilter,
  filterWardrobeSelectOptions,
  normalizeWardrobeCategoryFilter,
} from '@/lib/wardrobe/catalog-ui';
import type { SharedToolSettings } from '@/lib/settings/cache';
import type { RoleplayToolCache } from '@/lib/play/settings';
import type { usePromptResultActions } from '@/hooks/usePromptResultActions';

type PromptActions = ReturnType<typeof usePromptResultActions>;
type ClothingOption = { value: string; label: string; group?: string };

type UseRoleplayWardrobeOptions = {
  shared: SharedToolSettings;
  toolSettings: RoleplayToolCache;
  updateShared: (partial: Partial<SharedToolSettings>) => void;
  updateToolSettings: (partial: Partial<RoleplayToolCache>) => void;
  actions: PromptActions;
  setError: (message: string | null) => void;
  /** The Cast a link has just replaced (useRoleplayLookPackDeepLink): the page still has their kit. */
  replacedCastRef: RefObject<string | null>;
  /** The session Story is on now (useStorySessionGuard), ahead of the page's settings. */
  sessionRef: RefObject<string | undefined>;
};

export function useRoleplayWardrobe({
  shared,
  toolSettings,
  updateShared,
  updateToolSettings,
  actions,
  setError,
  replacedCastRef,
  sessionRef,
}: UseRoleplayWardrobeOptions) {
  const character = useMemo(() => {
    const id = shared.activeCharacterId?.trim();
    return id ? getCharacter(id) : undefined;
  }, [shared.activeCharacterId]);

  const clothingGender = useMemo(
    () =>
      subjectGenderToClothingGender(
        parseCharacterHints(character?.hints || character?.descriptor).gender
      ),
    [character?.descriptor, character?.hints]
  );

  const [wardrobeOptions, setWardrobeOptions] = useState<ClothingOption[]>([
    { value: '', label: 'Default kit…' },
  ]);
  const [wardrobeLoadedKey, setWardrobeLoadedKey] = useState<string | null>(null);
  const [garmentUploading, setGarmentUploading] = useState(false);
  const [garmentScanStatus, setGarmentScanStatus] = useState<string | null>(null);

  const wardrobeOptionsKey = `wardrobeCatalog:${clothingGender}`;
  const wardrobeReady = wardrobeLoadedKey === wardrobeOptionsKey;
  const wardrobeCategoryFilter = normalizeWardrobeCategoryFilter(
    toolSettings.wardrobeCategoryFilter
  );
  const selectedWardrobeId =
    toolSettings.wardrobeId?.trim() || shared.lockedWardrobeId?.trim() || '';
  const hasCustomGarment = Boolean(
    toolSettings.customGarmentImageUrl?.trim() || toolSettings.customGarmentImageFilename?.trim()
  );

  const filteredWardrobeOptions = useMemo(
    () => filterWardrobeSelectOptions(wardrobeOptions, wardrobeCategoryFilter, selectedWardrobeId),
    [selectedWardrobeId, wardrobeCategoryFilter, wardrobeOptions]
  );
  const wardrobeKitCount = useMemo(
    () => countWardrobeOptionsForFilter(wardrobeOptions, wardrobeCategoryFilter),
    [wardrobeCategoryFilter, wardrobeOptions]
  );

  useEffect(() => {
    let cancelled = false;
    void fetchClothingSelectOptions('wardrobeCatalog', clothingGender).then(next => {
      if (cancelled) {
        return;
      }
      setWardrobeOptions(next);
      setWardrobeLoadedKey(wardrobeOptionsKey);
    });
    return () => {
      cancelled = true;
    };
  }, [clothingGender, wardrobeOptionsKey]);

  // Seed Story kit from shared Look/Day lock when unset. Only once the page has the open Cast's own
  // story: the lock is theirs, and it went onto the story just opened, over its photo (#1123).
  useEffect(() => {
    const castId = shared.activeCharacterId?.trim();
    if (
      castId &&
      (castId === replacedCastRef.current ||
        toolSettings.activeSessionId !== roleplaySessionIdForCast(castId))
    ) {
      return;
    }
    const locked = shared.lockedWardrobeId?.trim();
    if (!toolSettings.wardrobeId?.trim() && locked && !hasCustomGarment) {
      noteStoryKitFilled(toolSettings.activeSessionId, locked);
      updateToolSettings({ wardrobeId: locked });
    }
  }, [
    hasCustomGarment,
    replacedCastRef,
    shared.activeCharacterId,
    shared.lockedWardrobeId,
    toolSettings.activeSessionId,
    toolSettings.wardrobeId,
    updateToolSettings,
  ]);

  const scanCustomGarmentDescription = useCallback(
    async (image: File) => {
      setGarmentScanStatus('Scanning clothing with vision…');
      try {
        return await scanStillWithVision({
          image,
          purpose: 'fitting-garment',
          model: shared.model,
          detail: shared.detail,
          shared,
        });
      } finally {
        setGarmentScanStatus(null);
      }
    },
    [shared]
  );

  const applyFootwearPhoto = useFootwearPhoto({
    shared,
    lookId: character?.activeLookId,
    currentFootwear: toolSettings.footwear,
    currentImageUrl: toolSettings.footwearImageUrl,
    currentImageFilename: toolSettings.footwearImageFilename,
    sendComfyUi: (prompt, _a, _b, options) =>
      actions.sendComfyUi(prompt, undefined, undefined, options),
    onPatch: updateToolSettings,
    onError: setError,
  });

  const ownLookId = character?.activeLookId;
  const applyCustomGarment = useCallback(
    async (input: {
      file?: File | null;
      imageUrl?: string;
      filename?: string;
      asPackshot?: boolean;
    }) => {
      setGarmentUploading(true);
      setGarmentScanStatus(null);
      setError(null);
      const name = input.filename?.trim() || input.file?.name || 'the one you picked';
      const isLate = watchStoryClothes(sessionRef, toolSettings, name);
      try {
        const result = await applyCustomGarmentUpload(input, {
          model: shared.model,
          characterId: shared.activeCharacterId,
          lookId: shared.activeLookId ?? ownLookId,
          // Once it is late, nothing more is made or read for it.
          sendComfyUi: async (prompt, _a, _b, options) =>
            isLate() ? undefined : actions.sendComfyUi(prompt, undefined, undefined, options),
          scanDescription: async image => (isLate() ? null : scanCustomGarmentDescription(image)),
          onStatus: setGarmentScanStatus,
          onSoftError: message => {
            if (!isLate()) setError(message);
          },
        });
        if (isLate()) return;
        updateToolSettings({
          customGarmentImageFilename: result.filename,
          customGarmentImageUrl: result.previewUrl,
          customGarmentDescription: result.description,
          wardrobeId: undefined,
        });
        // With Story left, another Cast can be the open one: that lock is theirs.
        if (activeStoryCastId() === (shared.activeCharacterId?.trim() || undefined)) {
          updateShared({ lockedWardrobeId: undefined });
        }
      } catch (error) {
        if (!isLate()) throw error;
      } finally {
        setGarmentUploading(false);
        setGarmentScanStatus(null);
      }
    },
    [
      actions,
      ownLookId,
      scanCustomGarmentDescription,
      sessionRef,
      setError,
      shared.activeCharacterId,
      shared.activeLookId,
      shared.model,
      toolSettings,
      updateShared,
      updateToolSettings,
    ]
  );

  const clearCustomGarment = useCallback(() => {
    const previousUrl = toolSettings.customGarmentImageUrl?.trim();
    if (previousUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(previousUrl);
    }
    updateToolSettings({
      customGarmentImageUrl: undefined,
      customGarmentImageFilename: undefined,
      customGarmentDescription: undefined,
    });
    setGarmentScanStatus(null);
  }, [toolSettings.customGarmentImageUrl, updateToolSettings]);

  const rescanCustomGarment = useCallback(async () => {
    const preview = toolSettings.customGarmentImageUrl?.trim();
    const filename = toolSettings.customGarmentImageFilename?.trim();
    if (!preview && !filename) {
      throw new Error('Upload a clothing photo first.');
    }
    setGarmentUploading(true);
    setGarmentScanStatus('Loading clothing photo…');
    setError(null);
    const isLate = watchStoryClothes(sessionRef, toolSettings);
    try {
      const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
      const urls = collectIsolateSourceUrls({
        imageUrl: preview,
        filename,
        comfyUrl,
      });
      const file = await resolveStillFileForVisionScan({
        urls,
        fallbackName: filename || 'story-garment.png',
      });
      if (isLate()) return;
      const description = await scanCustomGarmentDescription(file);
      if (isLate()) return;
      if (!description?.trim()) {
        throw new Error('Vision returned an empty garment description. Try Rescan again.');
      }
      updateToolSettings({ customGarmentDescription: description.trim() });
      updateSavedFittingGarmentDescription(filename, description);
    } catch (error) {
      if (!isLate()) throw error;
    } finally {
      setGarmentUploading(false);
      setGarmentScanStatus(null);
    }
  }, [scanCustomGarmentDescription, sessionRef, setError, toolSettings, updateToolSettings]);

  const saveCurrentCustomGarment = useCallback(() => {
    const filename = toolSettings.customGarmentImageFilename?.trim();
    if (!filename) {
      throw new Error('Upload a clothing photo first.');
    }
    return saveFittingGarment({
      imageFilename: filename,
      imageUrl: toolSettings.customGarmentImageUrl,
      description: toolSettings.customGarmentDescription,
    });
  }, [
    toolSettings.customGarmentDescription,
    toolSettings.customGarmentImageFilename,
    toolSettings.customGarmentImageUrl,
  ]);

  const applySavedCustomGarment = useCallback(
    (garmentId: string) => {
      const id = garmentId.trim();
      const entry = loadSavedFittingGarments().find(item => item.id === id);
      if (!entry) {
        throw new Error('That saved clothing photo is gone.');
      }
      const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
      const previewUrl =
        entry.imageUrl?.trim() ||
        collectIsolateSourceUrls({
          filename: entry.imageFilename,
          comfyUrl,
        }).find(url => url.includes('/api/comfyui/view?')) ||
        '';
      if (!previewUrl) {
        throw new Error('Could not resolve that saved clothing photo — re-upload it.');
      }
      updateToolSettings({
        customGarmentImageFilename: entry.imageFilename,
        customGarmentImageUrl: previewUrl,
        customGarmentDescription: entry.description,
        wardrobeId: undefined,
      });
      updateShared({ lockedWardrobeId: undefined });
    },
    [updateShared, updateToolSettings]
  );

  const removeSavedCustomGarment = useCallback((garmentId: string) => {
    removeSavedFittingGarment(garmentId);
  }, []);

  const selectWardrobe = useCallback(
    (wardrobeId: string | undefined) => {
      const id = wardrobeId?.trim() || undefined;
      if (id) {
        const previousUrl = toolSettings.customGarmentImageUrl?.trim();
        if (previousUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(previousUrl);
        }
        updateToolSettings({
          wardrobeId: id,
          customGarmentImageUrl: undefined,
          customGarmentImageFilename: undefined,
          customGarmentDescription: undefined,
        });
        updateShared({ lockedWardrobeId: id });
        return;
      }
      updateToolSettings({ wardrobeId: undefined });
      updateShared({ lockedWardrobeId: undefined });
    },
    [toolSettings.customGarmentImageUrl, updateShared, updateToolSettings]
  );

  return {
    wardrobeReady,
    wardrobeCategoryFilter,
    filteredWardrobeOptions,
    wardrobeKitCount,
    selectedWardrobeId,
    hasCustomGarment,
    garmentUploading,
    garmentScanStatus,
    applyCustomGarment,
    applyFootwearPhoto,
    clearCustomGarment,
    rescanCustomGarment,
    saveCurrentCustomGarment,
    applySavedCustomGarment,
    removeSavedCustomGarment,
    selectWardrobe,
  };
}
