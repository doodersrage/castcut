'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { UI_LABELS } from '@/lib/app/ui-labels';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import type { CastBibleSectionId } from '@/lib/cast/bible-summary';
import CastExpressionSheetButton from '@/components/character/CastExpressionSheetButton';
import { storyboardHtml } from '@/lib/print/print-sheets';
import { openPrintSheet } from '@/lib/print/print-sheets-client';
import { lookPlateDrifted } from '@/lib/character/look-plate-guard';
import CastBibleTab from '@/components/character/CastBibleTab';
import CastLikenessSection from '@/components/character/CastLikenessSection';
import CastReferenceSheetSection from '@/components/character/CastReferenceSheetSection';
import { castCharacterSheetNotes } from '@/lib/cast/character-profile';
import CastWardrobeSection from '@/components/character/CastWardrobeSection';
import CharacterFilmStudio from '@/components/CharacterFilmStudio';
import CharacterLoraFlywheel from '@/components/CharacterLoraFlywheel';
import PlaySoftAdvanceBanner from '@/components/PlaySoftAdvanceBanner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { FieldError } from '@/components/ui/Field';
import { ToolLayout } from '@/components/ui/ToolPageShell';
import { Tabs } from '@/components/ui/clickables';
import { ToolPageSkeleton } from '@/components/ui/ViewState';
import CastChecklist from '@/components/character/CastChecklist';
import CastProfileHeader from '@/components/character/CastProfileHeader';
import CastFilmsShowcase from '@/components/character/CastFilmsShowcase';
import { castPlateThumbUrl } from '@/lib/character/plate-thumb';
import { castAccent } from '@/lib/cast/speech';
import type { CharacterRecord } from '@/lib/character/os';
import CastStatusStrip from '@/components/character/CastStatusStrip';
import CharacterHomeActionRow from '@/components/character/CharacterHomeActionRow';
import CharacterLookPacksSection from '@/components/character/CharacterLookPacksSection';
import CharacterLookPlateSection from '@/components/character/CharacterLookPlateSection';
import { activeLook, looksOf } from '@/lib/character/os';
import CastSeasonsSection from '@/components/character/CastSeasonsSection';
import CharacterMediaSection from '@/components/character/CharacterMediaSection';
import type { useCharacterHomeOrchestration } from '@/hooks/useCharacterHomeOrchestration';

type CharacterHomeViewModel = ReturnType<typeof useCharacterHomeOrchestration>;

export default function CharacterHomeSections(props: CharacterHomeViewModel) {
  const { character } = props;

  const [bibleOpenSignals, setBibleOpenSignals] = useState<
    Partial<Record<CastBibleSectionId, number>>
  >({});
  const previousTabRef = useRef(props.homeTab);

  useEffect(() => {
    const prev = previousTabRef.current;
    previousTabRef.current = props.homeTab;
    if (prev === 'bible' && props.homeTab !== 'bible') {
      scheduleAfterCommit(() => setBibleOpenSignals({}));
    }
  }, [props.homeTab]);

  const openBibleSection = useCallback((id: CastBibleSectionId) => {
    setBibleOpenSignals(previous => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }));
  }, []);

  // Their voice, in the header: open the Character bible tab at the Voice section.
  const openVoice = () => {
    props.setHomeTab('bible');
    openBibleSection('cast-bible-voice');
    window.setTimeout(() => {
      document
        .getElementById('cast-bible-voice')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  };

  if (!props.hydrated) {
    return <ToolPageSkeleton label="Loading character" />;
  }

  if (!character) {
    return (
      <ToolLayout
        accent="sky"
        title="Character not found"
        description="That record is not in this browser’s Character OS store."
      >
        <ButtonLink href="/characters" size="sm" variant="secondary">
          Back to cast
        </ButtonLink>
      </ToolLayout>
    );
  }

  return (
    <ToolLayout
      accent="sky"
      width="full"
      title={character.name}
      description={
        character.descriptor?.trim() ||
        'Looks, stills, clips, the film cut, and the LoRA flywheel for this character.'
      }
    >
      {/* Who they are, their looks, voice, what's next and where to take them — one header. The
          facts line and the missing plate are said there (the frame is Add a plate). */}
      <CastProfileHeader
        name={character.name}
        plateUrl={props.lookPlate?.imageUrl ? castPlateThumbUrl(character) : null}
        facts={props.castStatus.statusLine}
        looks={props.plateTiles}
        activeLookId={character.activeLookId}
        onSelectLook={props.selectPlate}
        voice={castVoiceLine(character)}
        onVoice={openVoice}
        onAddPlate={file => {
          void props.applyLookPlate({ file });
        }}
        busy={props.plateUploading}
        checklist={
          props.checklist ? (
            <CastChecklist
              compact
              checklist={props.checklist}
              onTab={props.setHomeTab}
              go={props.go}
            />
          ) : null
        }
        actions={
          <>
            <CharacterHomeActionRow
              character={character}
              go={props.go}
              playCampaignHref={props.playCampaignHref}
              removeFromCast={props.removeFromCast}
              continueRoleplay={props.continueRoleplay}
            />
            <Button
              size="sm"
              variant="ghost"
              data-testid="cast-character-sheet"
              title="Every look's plate and outfit, the voice and the description on one page — print or save as PDF"
              onClick={() =>
                openPrintSheet(
                  storyboardHtml({
                    title: `${character.name} — character sheet`,
                    subtitle: [
                      props.castStatus.statusLine,
                      castVoiceLine(character) ?? 'no voice yet',
                    ]
                      .filter(Boolean)
                      .join(' · '),
                    shape: 'vertical',
                    origin: window.location.origin,
                    frames: [
                      ...props.plateTiles.map((tile, index) => {
                        const look = looksOf(character).find(entry => entry.id === tile.id);
                        return {
                          number: String(index + 1),
                          image: tile.thumb,
                          heading: tile.label,
                          notes: [
                            ['Wearing', tile.outfit],
                            ['Looks like', look?.descriptor ?? character.descriptor],
                          ] as Array<[string, string | undefined]>,
                        };
                      }),
                      // Her things (Cast props): how each looks, the same every time.
                      ...(character.props ?? []).map((prop, index) => ({
                        number: `P${index + 1}`,
                        heading: prop.name,
                        notes: [['Hers looks like', prop.looks]] as Array<
                          [string, string | undefined]
                        >,
                      })),
                    ],
                    // Who they are (Cast → Bible → Character), as plain text.
                    textSection: {
                      heading: 'Who they are',
                      notes: castCharacterSheetNotes(character),
                    },
                  })
                )
              }
            >
              Character sheet
            </Button>
            <CastExpressionSheetButton character={character} />
          </>
        }
      />
      <CastStatusStrip plateStatus={props.plateStatus} plateError={props.castStatus.plateError} />
      <PlaySoftAdvanceBanner
        key={props.softAdvance?.nonce ?? 'idle'}
        target={props.softAdvance}
        onCancel={props.cancelSoftAdvance}
      />
      {props.continueError ? <FieldError>{props.continueError}</FieldError> : null}
      {/* Kept in reach under the app header on a long tab. */}
      <div className="cast-tabs ui-sticky-surface sticky top-16 z-10 w-fit max-w-full rounded-[var(--radius-md)]">
        <Tabs
          aria-label="Character sections"
          value={props.homeTab}
          onChange={props.setHomeTab}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'bible', label: UI_LABELS.castBibleTab },
            {
              value: 'film',
              label:
                props.filmEntries.length > 0
                  ? `Film & media · ${props.filmEntries.length}`
                  : 'Film & media',
            },
            { value: 'more', label: 'Packs & LoRA' },
          ]}
        />
      </div>
      {props.homeTab === 'overview' ? (
        <CharacterLookPlateSection
          characterId={character.id}
          plate={props.lookPlate}
          uploading={props.plateUploading}
          status={props.plateStatus}
          error={props.plateError}
          onClear={props.clearLookPlate}
          onUpload={file => {
            void props.applyLookPlate({ file });
          }}
          onPreparePlate={(sendComfyUi, options) => {
            void props.prepareLookPlate(sendComfyUi, options);
          }}
          canUndoPrepare={props.canUndoPlatePrepare}
          onUndoPrepare={() => {
            void props.undoLookPlatePrepare();
          }}
          stance={props.plateStance}
          noun={props.plateSubjectNoun}
          faceDrift={props.plateFaceDrift}
          hasMarks={Boolean(character.marks?.length)}
          plates={props.plateTiles}
          activePlateId={character.activeLookId}
          onSelectPlate={props.selectPlate}
          onNewLook={() => {
            void props.newLookFromCurrent();
          }}
          onRemovePlate={props.removeActivePlate}
          onRenamePlate={props.renameActivePlate}
          plateHistory={activeLook(character).plateHistory}
          plateDrift={
            lookPlateDrifted(activeLook(character)) && activeLook(character).plateCheck
              ? {
                  face: activeLook(character).plateCheck!.face ?? 0,
                  against: activeLook(character).plateCheck!.against,
                  noFace: activeLook(character).plateCheck!.noFace,
                }
              : null
          }
          onRestorePlate={props.restoreActivePlate}
          onDeprecatePlate={props.deprecateActivePlate}
        />
      ) : null}
      {props.homeTab === 'overview' ? (
        <CastReferenceSheetSection
          character={character}
          noun={props.plateSubjectNoun}
          onUpdated={props.persistApply}
        />
      ) : null}
      {props.homeTab === 'overview' ? (
        <CastWardrobeSection
          character={character}
          entries={props.entries}
          onUpdated={props.persistApply}
        />
      ) : null}
      {props.homeTab === 'overview' ? (
        <CastLikenessSection
          character={character}
          entries={props.entries}
          onRemakePlate={lookId => {
            props.selectPlate(lookId);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      ) : null}
      {props.homeTab === 'bible' ? (
        <CastBibleTab
          character={character}
          voiceLine={castVoiceLine(character)}
          onUpdated={props.persistApply}
          openSignals={bibleOpenSignals}
          onJumpSection={openBibleSection}
        />
      ) : null}
      {props.homeTab === 'film' ? (
        <>
          <CastFilmsShowcase films={props.filmEntries} />
          <CharacterFilmStudio
            characterId={character.id}
            characterName={character.name}
            lookId={character.activeLookId}
            filmCut={character.filmCut}
            entries={props.entries}
          />
          <CastSeasonsSection characterId={character.id} />
          <CharacterMediaSection
            character={character}
            mediaTab={props.mediaTab}
            setMediaTab={props.setMediaTab}
            entries={props.entries}
            stillEntries={props.stillEntries}
            clipEntries={props.clipEntries}
            filmEntries={props.filmEntries}
            keepers={props.keepers}
            visible={props.visible}
            lastClip={props.lastClip}
            currentLook={props.currentLook}
            continueError={props.continueError}
            go={props.go}
            extendReel={props.extendReel}
            continueRoleplay={props.continueRoleplay}
            animateStill={props.animateStill}
            toggleKeeper={props.toggleKeeper}
            preferKeeper={props.preferKeeper}
            removeFromCharacter={props.removeFromCharacter}
            continueClipActionLabel={props.continueClipActionLabel}
            loadEngineSettings={props.loadEngineSettings}
            galleryEntryPrimaryViewUrl={props.galleryEntryPrimaryViewUrl}
          />
        </>
      ) : null}
      {props.homeTab === 'more' ? (
        <>
          <CharacterLookPacksSection
            character={character}
            savedLookPacks={props.savedLookPacks}
            lookPackFileRef={props.lookPackFileRef}
            lookPackStatus={props.lookPackStatus}
            importLookPack={props.importLookPack}
            playCampaignHref={props.playCampaignHref}
            go={props.go}
            saveLookPack={props.saveLookPack}
            lookPackFittingHref={props.lookPackFittingHref}
            lookPackDayHref={props.lookPackDayHref}
            downloadLookPackFile={props.downloadLookPackFile}
            removeCharacterLookPack={props.removeCharacterLookPack}
          />
          {props.currentLook ? (
            <CharacterLoraFlywheel
              character={character}
              look={props.currentLook}
              keepers={props.keepers}
              onApplied={props.persistApply}
            />
          ) : null}
        </>
      ) : null}
    </ToolLayout>
  );
}

/** "Voice set · Scottish accent", or what there is of it; null with neither. */
function castVoiceLine(character: CharacterRecord): string | null {
  const accent = castAccent(character.id);
  if (character.voice?.sample) return accent ? `Voice set · ${accent} accent` : 'Voice set';
  return accent ? `${accent} accent · no voice sample yet` : null;
}
