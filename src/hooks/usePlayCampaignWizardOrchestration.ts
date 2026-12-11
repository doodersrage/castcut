'use client';

import { saveCastMarks, type CastMark } from '@/lib/cast/marks';

import { loadLocalObservability } from '@/lib/server/local-observability';
import {
  loadPlayMetrics,
  PLAY_METRICS_UPDATED_EVENT,
  resolveNextPlayAction,
} from '@/lib/play/metrics';
import { SETTINGS_SYNCED_WITH_SERVER_EVENT } from '@/lib/settings/push-flush';
import { loadOnboardingState } from '@/lib/app/onboarding-store';
import { derivePlayJourney, derivePlayProgress } from '@/lib/play/step-machine';
import { FILM_SCRIPT_EVENTS, readFilmScript } from '@/lib/play/film-script-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCachedSettings } from '@/hooks/useCachedSettings';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  characterFromShared,
  createBlankCharacter,
  getCharacter,
  upsertCharacter,
} from '@/lib/character/os';
import { addCharacterLookPack, getCharacterLookPack, lookPacksOf } from '@/lib/play/cast';
import type {
  CharacterAppearanceDraft,
  CharacterAppearanceFormDraft,
} from '@/lib/character/appearance';
import {
  clearLookPack,
  clearLookPackShareHash,
  loadLookPack,
  buildPortableLookPackShareLink,
  readPortableLookPackFromHash,
  saveLookPack,
  type LookPack,
} from '@/lib/look/pack';
import { markOnboardingFirstPlayCampaign } from '@/lib/play/onboarding';
import {
  clearPlayCampaignState,
  loadActivePlayCampaign,
  loadPlayCampaignState,
  PLAY_CAMPAIGN_UPDATED_EVENT,
  PLAY_CAMPAIGN_STEPS,
  playCampaignHref,
  resolveCampaignLookPackId,
  savePlayCampaignState,
  stagePlayCampaignHandoff,
  type PlayCampaignStepId,
} from '@/lib/play/campaign';
import { CHARACTERS_UPDATED_EVENT } from '@/lib/character/os';
import { isMobileStudioPath, toMobileStudioHref } from '@/lib/app/mobile-studio';
import { loadSettingsCache, saveSharedSettings, saveToolSettings } from '@/lib/settings/cache';
import { DEFAULT_MOODBOARD_TOOL_CACHE, DEFAULT_ROLEPLAY_TOOL_CACHE } from '@/lib/play/settings';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';

export type PlayCampaignWizardProps = {
  initialCharacterId?: string;
};

export function usePlayCampaignWizardOrchestration({
  initialCharacterId,
}: PlayCampaignWizardProps = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { mounted, shared, updateShared } = useCachedSettings(
    'roleplay',
    DEFAULT_ROLEPLAY_TOOL_CACHE
  );
  const [status, setStatus] = useState<string | null>(null);
  const [shareCopyStatus, setShareCopyStatus] = useState<string | null>(null);
  const [stepOverride, setStepOverride] = useState<PlayCampaignStepId | null>(null);
  /** The Cast Film just created — its first plate and next steps show (CastFirstPlatePanel). */
  const [createdCastId, setCreatedCastId] = useState<string | null>(null);
  const lookPackFileRef = useRef<HTMLInputElement | null>(null);
  const [charactersRevision, setCharactersRevision] = useState(0);
  // The saved film can land after mount (server sync, another tab, a step finishing): re-read
  // it then. Read once on mount, this page highlighted Cast and named last week's lead while
  // the header and the step strip said Day (UI audit 2026-10-11).
  const [filmRevision, setFilmRevision] = useState(0);

  const mobileStudio = isMobileStudioPath(pathname);
  const mapHref = useCallback(
    (href: string) => (mobileStudio ? toMobileStudioHref(href) : href),
    [mobileStudio]
  );
  const pushPlay = useCallback(
    (href: string) => {
      router.push(mapHref(href));
    },
    [mapHref, router]
  );
  const replacePlay = useCallback(
    (href: string) => {
      router.replace(mapHref(href));
    },
    [mapHref, router]
  );

  useEffect(() => {
    const bump = () => setFilmRevision(revision => revision + 1);
    const events = [
      PLAY_CAMPAIGN_UPDATED_EVENT,
      PLAY_METRICS_UPDATED_EVENT,
      SETTINGS_SYNCED_WITH_SERVER_EVENT,
      // The film's script and its run (Film item 3): a script kept, the run moving, a Shot kept.
      ...FILM_SCRIPT_EVENTS,
      'focus',
    ];
    for (const name of events) window.addEventListener(name, bump);
    return () => {
      for (const name of events) window.removeEventListener(name, bump);
    };
  }, []);

  useEffect(() => {
    const onCharactersUpdated = () => setCharactersRevision(revision => revision + 1);
    window.addEventListener(CHARACTERS_UPDATED_EVENT, onCharactersUpdated);
    return () => window.removeEventListener(CHARACTERS_UPDATED_EVENT, onCharactersUpdated);
  }, []);

  const queryCharacterId = searchParams.get('character')?.trim() || '';
  const queryLookPackId = searchParams.get('lookPack')?.trim() || '';
  const characterId = (
    initialCharacterId ||
    queryCharacterId ||
    shared.activeCharacterId ||
    ''
  ).trim();
  const character = characterId ? getCharacter(characterId) : undefined;

  const durableCampaign = useMemo(() => {
    if (!mounted) {
      return null;
    }
    const saved = loadPlayCampaignState();
    if (!saved) {
      return null;
    }
    // The saved step is a cache that the film's artifacts can advance (a kept try-on, Day
    // stills) — the header and the step strip read it that way, and this page offered
    // "Start at Look" under a header that said "Film · 4 of 4 · Day".
    const stepIndex = Math.max(
      saved.stepIndex,
      derivePlayProgress({
        metrics: loadPlayMetrics(),
        funnel: loadLocalObservability(),
        campaign: saved,
        lookPack: loadLookPack(),
      }).effectiveStepIndex
    );
    if (stepIndex <= 0) {
      return null;
    }
    return stepIndex === saved.stepIndex ? saved : { ...saved, stepIndex };
    // filmRevision: re-read when the saved film changes or lands from the server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, filmRevision]);

  // The film's steps and next action — the same model the header, the step strip and the
  // header's Continue chip read (derivePlayJourney / resolveNextPlayAction).
  const { journey, nextAction } = useMemo(() => {
    if (!mounted) return { journey: null, nextAction: null };
    const artifacts = {
      metrics: loadPlayMetrics(),
      funnel: loadLocalObservability(),
      campaign: loadActivePlayCampaign(characterId),
      lookPack: loadLookPack(),
      activeCharacterId: characterId,
    };
    return {
      // With a script the row is the script's (Film item 3); the next action stays the Short's
      // until Film item 2's "What next".
      journey: derivePlayJourney({ ...artifacts, ...readFilmScript(characterId) }),
      nextAction: resolveNextPlayAction({
        ...artifacts,
        watchedFirstFilm: loadOnboardingState().some(
          step => step.id === 'watch-first-film' && step.done
        ),
      }),
    };
    // Re-read with durableCampaign above, and for the Cast picked now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, filmRevision, characterId]);

  const campaignCharacterMismatch = Boolean(
    durableCampaign && characterId && durableCampaign.characterId !== characterId
  );

  const savedCampaign =
    durableCampaign && characterId && durableCampaign.characterId === characterId
      ? durableCampaign
      : null;

  const effectiveLookPackId =
    resolveCampaignLookPackId({
      queryLookPackId,
      savedLookPackId: savedCampaign?.lookPackId ?? durableCampaign?.lookPackId,
    }) ?? '';

  const restoredStep = useMemo((): PlayCampaignStepId | null => {
    if (!mounted || !savedCampaign) {
      return null;
    }
    return PLAY_CAMPAIGN_STEPS[savedCampaign.stepIndex]?.id ?? 'character';
  }, [mounted, savedCampaign]);

  // With a Cast picked and no film in progress the next step is Day, not Cast again (a film
  // saved at the retired Look step reads as Day too).
  const restoredOrDay = restoredStep === 'moodboard' ? 'day' : restoredStep;
  const activeStep = stepOverride ?? restoredOrDay ?? (characterId ? 'day' : 'character');

  const resumeStep = savedCampaign ? (PLAY_CAMPAIGN_STEPS[savedCampaign.stepIndex] ?? null) : null;
  const campaignComplete = Boolean(savedCampaign?.completedAt);

  const savedLookPacks = useMemo(() => (character ? lookPacksOf(character) : []), [character]);

  const activeLookPack = useMemo((): LookPack | null => {
    if (effectiveLookPackId && character) {
      return getCharacterLookPack(character.id, effectiveLookPackId)?.pack ?? null;
    }
    return loadLookPack() ?? null;
  }, [character, effectiveLookPackId]);

  const portableShareLink = useMemo(() => {
    if (!activeLookPack) {
      return null;
    }
    return buildPortableLookPackShareLink({
      pack: activeLookPack,
      name: character?.name,
      id: effectiveLookPackId || undefined,
    });
  }, [activeLookPack, character?.name, effectiveLookPackId]);

  const persistCharacter = useCallback(
    (id: string) => {
      const record = getCharacter(id);
      if (!record) {
        return;
      }
      const saved = loadPlayCampaignState();
      if (saved && saved.characterId !== id) {
        // Switching Cast starts a fresh film for the new lead.
        clearPlayCampaignState();
        clearLookPack();
        setStepOverride(null);
        setStatus(`Switched to ${record.name} — starting a new film.`);
      }
      saveSharedSettings({
        ...loadSettingsCache().shared,
        ...applyCharacterRecord(record),
      });
      updateShared(applyCharacterRecord(record));
    },
    [updateShared]
  );

  const castEntrySynced = useRef(false);
  useEffect(() => {
    if (!mounted || !characterId || castEntrySynced.current) {
      return;
    }
    castEntrySynced.current = true;
    if (!queryCharacterId && shared.activeCharacterId?.trim() === characterId) {
      return;
    }
    scheduleAfterCommit(() => {
      persistCharacter(characterId);
    });
  }, [characterId, mounted, persistCharacter, queryCharacterId, shared.activeCharacterId]);

  useEffect(() => {
    if (!mounted) {
      return;
    }
    const portable = readPortableLookPackFromHash();
    if (!portable) {
      return;
    }
    clearLookPackShareHash();
    scheduleAfterCommit(() => {
      if (!character) {
        const defaultName =
          portable.name?.trim() || portable.pack.characterId?.trim() || 'Imported look';
        const name = defaultName;
        const createdList = upsertCharacter(
          characterFromShared(loadSettingsCache().shared, { name })
        );
        const record = createdList.at(-1) ?? getCharacter(createdList[0]?.id ?? '');
        if (!record) {
          saveLookPack(portable.pack);
          setStatus('Look pack staged — could not create a Cast character.');
          return;
        }
        const withPack = addCharacterLookPack(record.id, portable.name || 'Imported look', {
          ...portable.pack,
          characterId: record.id,
          source: 'saved',
        });
        const entry = withPack ? lookPacksOf(withPack)[0] : undefined;
        persistCharacter(record.id);
        saveLookPack({
          ...portable.pack,
          characterId: record.id,
          source: 'saved',
        });
        if (entry) {
          replacePlay(
            `/play?character=${encodeURIComponent(record.id)}&lookPack=${encodeURIComponent(entry.id)}`
          );
        } else {
          replacePlay(`/play?character=${encodeURIComponent(record.id)}`);
        }
        setStatus(`Created Cast "${record.name}" from share link.`);
        return;
      }
      const saved = addCharacterLookPack(character.id, portable.name || 'Shared look', {
        ...portable.pack,
        characterId: character.id,
        source: 'saved',
      });
      const entry = saved ? lookPacksOf(saved)[0] : undefined;
      saveLookPack({ ...portable.pack, characterId: character.id, source: 'saved' });
      if (entry) {
        replacePlay(
          `/play?character=${encodeURIComponent(character.id)}&lookPack=${encodeURIComponent(entry.id)}`
        );
      }
      setStatus(`Imported shared look pack onto ${character.name}.`);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted]);

  useEffect(() => {
    if (!mounted || !savedCampaign || !characterId) {
      return;
    }
    const packId = savedCampaign.lookPackId?.trim();
    if (!packId || queryLookPackId) {
      return;
    }
    const characterRecord = getCharacter(characterId);
    if (!characterRecord) {
      return;
    }
    const saved = getCharacterLookPack(characterRecord.id, packId);
    if (!saved) {
      // Drop stale lookPack id from the URL / durable campaign.
      savePlayCampaignState({
        ...savedCampaign,
        lookPackId: undefined,
        updatedAt: Date.now(),
      });
      router.replace(mapHref(playCampaignHref(characterId)));
      scheduleAfterCommit(() => {
        setStatus('Saved look was missing — continue without it.');
      });
      return;
    }
    router.replace(mapHref(playCampaignHref(characterId, packId)));
    saveLookPack({ ...saved.pack, characterId: characterRecord.id, source: 'saved' });
  }, [
    mounted,
    savedCampaign,
    characterId,
    queryLookPackId,
    router,
    mapHref,
    charactersRevision,
    savedLookPacks.length,
  ]);

  const goToStep = useCallback(
    (stepId: PlayCampaignStepId, pack?: LookPack | null) => {
      if (!characterId) {
        setStatus('Pick a Cast character first.');
        return;
      }
      persistCharacter(characterId);
      const stepIndex = PLAY_CAMPAIGN_STEPS.findIndex(entry => entry.id === stepId);
      savePlayCampaignState({
        version: 1,
        characterId,
        lookPackId: effectiveLookPackId || undefined,
        stepIndex: stepIndex >= 0 ? stepIndex : 0,
        updatedAt: Date.now(),
      });
      if (stepId !== 'character') {
        markOnboardingFirstPlayCampaign();
        void import('@/lib/server/local-observability').then(
          ({ noteCampaignStepMetric, noteCampaignMaxStepMetric }) => {
            noteCampaignStepMetric();
            noteCampaignMaxStepMetric(stepIndex >= 0 ? stepIndex : 0);
          }
        );
      }
      const handoff = pack ?? activeLookPack;
      if (handoff && stepId !== 'character' && stepId !== 'moodboard') {
        stagePlayCampaignHandoff({ ...handoff, characterId });
      }
      const step = PLAY_CAMPAIGN_STEPS.find(entry => entry.id === stepId);
      if (!step) {
        return;
      }
      pushPlay(step.href({ characterId, pack: handoff }));
    },
    [activeLookPack, characterId, effectiveLookPackId, persistCharacter, pushPlay]
  );

  const startNewCampaign = useCallback(() => {
    if (!characterId) {
      setStatus('Pick a Cast character first.');
      return;
    }
    clearPlayCampaignState();
    setStepOverride(null);
    goToStep('day', activeLookPack);
  }, [activeLookPack, characterId, goToStep]);

  const createCharacter = useCallback(
    async (input: {
      name: string;
      appearance?: CharacterAppearanceDraft | CharacterAppearanceFormDraft;
      personaId?: string;
      customPersona?: string;
      referenceFile?: File | null;
      /** Marks picked on the create form — saved before the first plate, so it shows them. */
      marks?: CastMark[];
    }) => {
      const name = input.name.trim() || 'Untitled character';
      const playAs = input.referenceFile ? ('photo' as const) : undefined;
      const record = createBlankCharacter(name, input.appearance, {
        personaId: input.personaId,
        customPersona: input.customPersona,
        playAs,
        fromPhoto: Boolean(input.referenceFile),
      });
      upsertCharacter(record);
      let saved = getCharacter(record.id) ?? record;
      if (input.referenceFile) {
        try {
          const { applyCastLookPlateFromSource } = await import('@/lib/look/outfit-plate');
          const plate = await applyCastLookPlateFromSource({
            characterId: saved.id,
            file: input.referenceFile,
            isolate: true,
          });
          saved = plate.character;
          upsertCharacter({ ...saved, playAs: 'photo' });
          saved = getCharacter(saved.id) ?? saved;
        } catch (err) {
          setStatus(
            err instanceof Error
              ? `Created "${saved.name}" but look plate failed: ${err.message}`
              : `Created "${saved.name}" but look plate failed.`
          );
        }
      }
      if (input.marks?.length) saved = saveCastMarks(saved.id, input.marks) ?? saved;
      // Drop the previous Cast's face lock / wardrobe / look pack / Moodboard tiles.
      clearLookPack();
      saveToolSettings('moodboard', { ...DEFAULT_MOODBOARD_TOOL_CACHE });
      const patch = applyCharacterRecordFresh(saved);
      saveSharedSettings({
        ...loadSettingsCache().shared,
        ...patch,
      });
      updateShared(patch);
      // A film is Cast → Day: the film is at Day next. The Cast's first plate renders here, on
      // Film (CastFirstPlatePanel, UltraReal), and the player picks Day, Outfit or Cast home —
      // Create used to jump straight to Day, which made the plate on arrival.
      const dayIndex = PLAY_CAMPAIGN_STEPS.findIndex(entry => entry.id === 'day');
      savePlayCampaignState({
        version: 1,
        characterId: saved.id,
        stepIndex: dayIndex >= 0 ? dayIndex : 0,
        updatedAt: Date.now(),
      });
      markOnboardingFirstPlayCampaign();
      void import('@/lib/server/local-observability').then(
        ({ noteCampaignStepMetric, noteCampaignMaxStepMetric }) => {
          noteCampaignStepMetric();
          noteCampaignMaxStepMetric(dayIndex >= 0 ? dayIndex : 0);
        }
      );
      setStepOverride('character');
      setCreatedCastId(saved.id);
      setStatus(
        input.referenceFile
          ? `Created "${saved.name}" from the photo.`
          : `Created "${saved.name}" — making the first plate.`
      );
      replacePlay(`/play?character=${encodeURIComponent(saved.id)}`);
    },
    [replacePlay, updateShared]
  );

  const applySavedLookPack = useCallback(
    (lookPackId: string) => {
      if (!character) {
        return;
      }
      const saved = getCharacterLookPack(character.id, lookPackId);
      if (!saved) {
        setStatus('That look pack is no longer on this character.');
        return;
      }
      saveLookPack(saved.pack);
      scheduleAfterCommit(() => setStatus(`Loaded "${saved.name}" — continue to Outfit or Short.`));
      replacePlay(
        `/play?character=${encodeURIComponent(character.id)}&lookPack=${encodeURIComponent(saved.id)}`
      );
    },
    [character, replacePlay]
  );

  return {
    mounted,
    shared,
    updateShared,
    status,
    setStatus,
    shareCopyStatus,
    setShareCopyStatus,
    stepOverride,
    setStepOverride,
    lookPackFileRef,
    characterId,
    character,
    durableCampaign,
    campaignCharacterMismatch,
    savedCampaign,
    effectiveLookPackId,
    activeStep,
    resumeStep,
    journey,
    nextAction,
    campaignComplete,
    savedLookPacks,
    activeLookPack,
    portableShareLink,
    persistCharacter,
    createCharacter,
    createdCastId,
    goToStep,
    startNewCampaign,
    applySavedLookPack,
    router,
    mobileStudio,
    mapHref,
    pushPlay,
    replacePlay,
  };
}
