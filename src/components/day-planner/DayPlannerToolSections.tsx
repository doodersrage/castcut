'use client';

import {
  useDayPlannerSectionsState,
  type Props,
} from '@/components/day-planner/useDayPlannerSectionsState';
import { DayBoardSection, ShortBoardView } from '@/components/day-planner/DayBoardSection';
import ShortSetupLine from '@/components/day-planner/ShortSetupLine';
import { DayReelSection } from '@/components/day-planner/DayReelSection';

import DayTemplatesMenu from '@/components/day-planner/DayTemplatesMenu';
import { applyDayTemplate } from '@/lib/day/day-templates';
import { CastMoodBoardMenu } from '@/components/character/CastMoodBoard';
import DayAnimateSheet from '@/components/day-planner/DayAnimateSheet';
import { dayAnimateOptions, dayAnimateSettingsPatch } from '@/lib/day/clip-length';
import CutProblemsDialog from '@/components/CutProblemsDialog';
import ToolSetupBanner from '@/components/ToolSetupBanner';
import ScenePromptResultPanel from '@/components/scene-tool/ScenePromptResultPanel';
import DaySheetsMenu from '@/components/day-planner/DaySheetsMenu';
import { dayMoodFlavor } from '@/lib/day/mood-flavor';
import { dayThemeOf } from '@/lib/day/themes';
import { Button, ButtonLink } from '@/components/ui/Button';
import { FieldError } from '@/components/ui/Field';
import { CollapsibleSection, ToolActionRow, ToolLayout } from '@/components/ui/ToolPageShell';
import { TOOL_SETUP_LABELS } from '@/lib/app/tool-page-chrome';
import { resolveQueueFailureGuideLabel } from '@/lib/queue/failure-playbook';
import dynamic from 'next/dynamic';
import DayPlayPhaseStrip from '@/components/day-planner/DayPlayPhaseStrip';
import DayRemixMenu from '@/components/day-planner/DayRemixMenu';
import DaySetupChip from '@/components/day-planner/DaySetupChip';
import DaySlotSheet from '@/components/day-planner/DaySlotSheet';
import DaySetupSheet from '@/components/day-planner/DaySetupSheet';
import DayStatusStrip from '@/components/day-planner/DayStatusStrip';
import PlaySoftAdvanceBanner from '@/components/PlaySoftAdvanceBanner';
import PlayFilmFunnelChrome from '@/components/PlayFilmFunnelChrome';
import PlayGetStartedCard from '@/components/play/PlayGetStartedCard';

const FixAreaDialog = dynamic(() => import('@/components/fix-area/FixAreaDialog'), {
  ssr: false,
  loading: () => null,
});

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), {
  ssr: false,
  loading: () => null,
});

const ACCENT = 'teal' as const;

export default function DayPlannerToolSections(props: Props) {
  const s = useDayPlannerSectionsState(props);
  const {
    description,
    actions,
    activeSlot,
    addCloseUps,
    allowCompanions,
    animateSlot,
    animateTarget,
    applyDayOutfitToSlot,
    assemblingFilm,
    busy,
    cancelSoftAdvance,
    character,
    clothingPicker,
    clothingView,
    completedClipCount,
    completedShotCount,
    copied,
    cutProblems,
    dayMood,
    dayPhase,
    dayStatusLine,
    dressPlatePreviewUrl,
    dressPlateStatus,
    dropPreviousTake,
    endPoseControl,
    engineControls,
    error,
    filmGuideHref,
    filmNeedsCast,
    firstCutCelebrate,
    fittingWardrobe,
    fixAreaTarget,
    galleryFilmHref,
    goRoleplay,
    hasPlate,
    intimateEnabled,
    intimateMix,
    keepPreviousTake,
    keeperStandIn,
    leanChrome,
    locations,
    mainAction,
    makeStandingPicture,
    openAsScene,
    output,
    partnerCharacterId,
    partnerOptions,
    pickTwoTake,
    plate,
    platePreviewUrl,
    poseGuideLine,
    poseGuidePreviews,
    poseMissViews,
    posterBusy,
    previewSlotClip,
    progressLightbox,
    progressLightboxSlideChrome,
    progressLightboxSlotIds,
    queueAll,
    queueBlockReason,
    queueBlocked,
    queueSlot,
    redoDressPlate,
    redoSlotSameSeed,
    remixNewOutfitDay,
    remixSameLookDay,
    remixThemeDay,
    resolveCutProblems,
    saveFilmPoster,
    saveFilmToCast,
    seedDemoStills,
    selectedModel,
    setActiveSlotId,
    setAnimateTarget,
    setCopied,
    setFixAreaTarget,
    setOutput,
    setProgressLightbox,
    setProgressLightboxSlotIds,
    setSampleWatch,
    setSetupOpen,
    setSlotSheetOpen,
    setupOpen,
    setupVm,
    shareLastCut,
    shared,
    short,
    slotDiffers,
    slotSheetOpen,
    slotTotal,
    slots,
    softAdvance,
    startTomorrow,
    stills,
    toolSettings,
    updateSlot,
    updateToolSettings,
    watchCastHref,
    writingTomorrow,
  } = s;
  return (
    <>
      <DayAnimateSheet
        key={animateTarget?.id ?? 'none'}
        slot={animateTarget}
        preview={previewSlotClip}
        initialExtraSeconds={toolSettings.dayClipExtraSeconds}
        initialTalkTotalSeconds={toolSettings.dayTalkTotalSeconds}
        busy={busy}
        onClose={() => setAnimateTarget(null)}
        onAnimate={(slot, choice) => {
          setAnimateTarget(null);
          const remember = dayAnimateSettingsPatch(choice, toolSettings);
          if (remember) updateToolSettings(remember);
          void animateSlot(slot, dayAnimateOptions(choice));
        }}
      />
      <CutProblemsDialog
        problems={cutProblems}
        // Day's own cut never offers "Use the still" (offerUseStill is Cut's).
        onResolve={action =>
          void resolveCutProblems(action === 'use-still' ? 'cut-anyway' : action)
        }
      />
      <ToolLayout
        width="full"
        accent={ACCENT}
        title="Short"
        description={description}
        headerActions={
          <div className="flex flex-wrap items-center gap-2">
            <DaySetupChip
              character={character}
              hasPlate={hasPlate}
              onClick={() => setSetupOpen(true)}
            />
            <CastMoodBoardMenu character={character} testId="day-mood-board" />
            <DayTemplatesMenu
              slots={slots}
              dayMood={toolSettings.dayMood}
              moodLabel={dayThemeOf(dayMoodFlavor(toolSettings))?.label}
              disabled={busy}
              onUse={template =>
                updateToolSettings({
                  slots: applyDayTemplate(slots, template),
                  ...(template.dayMood
                    ? { dayMood: template.dayMood as typeof toolSettings.dayMood }
                    : {}),
                })
              }
            />
            <DaySheetsMenu
              character={character}
              slots={slots}
              stills={stills}
              moodLabel={dayThemeOf(dayMoodFlavor(toolSettings))?.label}
            />
          </div>
        }
        sidebarPersistKey="day"
        sidebar={engineControls}
        sidebarTitle={leanChrome ? false : undefined}
      >
        <ToolSetupBanner toolLabel={TOOL_SETUP_LABELS.day} />
        <PlayFilmFunnelChrome />
        <PlaySoftAdvanceBanner
          key={softAdvance?.nonce ?? 'idle'}
          target={softAdvance}
          onCancel={cancelSoftAdvance}
        />
        {!firstCutCelebrate ? (
          <div className="mb-3 space-y-2">
            {/* The moments come first (2026-12-11): once there are moments, the folded setup's line
                and the board's view sit on the phase strip's row, so the cards start high. */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <DayPlayPhaseStrip
                activePhase={dayPhase ?? 'queue'}
                completedStills={completedShotCount}
                completedClips={completedClipCount}
                slotTotal={slotTotal}
                shots={short.progress ? { done: short.progress.done, of: short.progress.of } : null}
              />
              {s.setup.folds ? (
                <>
                  <ShortSetupLine
                    className="min-w-[16rem] flex-1 basis-0"
                    disclosure={s.setup}
                    parts={s.setupParts}
                  />
                  <ShortBoardView s={s} />
                </>
              ) : null}
            </div>
            <PlayGetStartedCard
              hasCharacter={Boolean(character)}
              hasPlate={hasPlate}
              characterId={character?.id}
              onOpenSetup={() => setSetupOpen(true)}
            />
            <DayStatusStrip
              statusLine={dayStatusLine}
              // The get-started card already says what's missing.
              queueBlockReason={character && hasPlate ? queueBlockReason : null}
              poseGuideLine={poseGuideLine}
              dressPlateStatus={dressPlateStatus}
              dressPlatePreviewUrl={dressPlatePreviewUrl}
              onRedoDressPlate={redoDressPlate}
              keeperStandIn={keeperStandIn}
              onMakeStandingPicture={makeStandingPicture}
              onOpenDressPlate={url =>
                setProgressLightbox({ images: [url], index: 0, title: 'Dressed plate' })
              }
              poseGuidePreviews={poseGuidePreviews}
            />
          </div>
        ) : null}
        {firstCutCelebrate ? (
          <div
            className="rounded-[var(--radius-lg)] border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-4 py-3"
            data-testid="day-first-cut-celebrate"
          >
            <p className="type-overline text-[var(--tint-success-text)]">First film</p>
            <p className="type-heading mt-1 text-[var(--text-primary)]">You cut your first reel</p>
            <p className="type-caption mt-1 text-[var(--text-muted)]">
              {filmNeedsCast
                ? 'Save the cut to Cast first — then Watch or open Gallery.'
                : 'Watch on Cast, browse Gallery, or extend this character’s film with Story.'}
            </p>
            <ToolActionRow className="mt-3">
              {filmNeedsCast ? (
                <Button
                  size="sm"
                  variant={mainAction === 'first-cut' ? 'primary' : 'secondary'}
                  disabled={busy || assemblingFilm}
                  onClick={saveFilmToCast}
                  data-testid="day-save-film-cast"
                >
                  Save film to Cast
                </Button>
              ) : null}
              {filmNeedsCast && !character ? (
                <ButtonLink
                  href="/characters"
                  size="sm"
                  variant="secondary"
                  data-testid="day-pick-cast"
                >
                  Pick Cast character
                </ButtonLink>
              ) : null}
              {character && !filmNeedsCast ? (
                <ButtonLink
                  href={watchCastHref}
                  size="sm"
                  variant={mainAction === 'first-cut' ? 'primary' : 'secondary'}
                  data-testid="day-first-cut-watch"
                >
                  Watch on Cast
                </ButtonLink>
              ) : null}
              {character && !filmNeedsCast ? (
                <ButtonLink
                  href={galleryFilmHref}
                  size="sm"
                  variant="secondary"
                  data-testid="day-first-cut-gallery"
                >
                  Open in Gallery
                </ButtonLink>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                data-testid="day-first-cut-share"
                onClick={() => void shareLastCut()}
              >
                Share cut
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={posterBusy}
                loadingLabel="Saving"
                data-testid="day-first-cut-poster"
                title="Save a poster frame from a finished still"
                onClick={() => void saveFilmPoster()}
              >
                Save poster
              </Button>
              {character ? (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="day-first-cut-remix"
                  onClick={remixSameLookDay}
                >
                  Same look, new short
                </Button>
              ) : null}
              {character ? (
                <DayRemixMenu
                  testIdPrefix="day-first-cut"
                  onTomorrow={() => void startTomorrow()}
                  tomorrowBusy={writingTomorrow}
                  onNewOutfit={remixNewOutfitDay}
                  onTheme={remixThemeDay}
                />
              ) : null}
              {character ? (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="day-first-cut-story"
                  onClick={() => {
                    cancelSoftAdvance();
                    goRoleplay();
                  }}
                >
                  Story unlocked
                </Button>
              ) : null}
            </ToolActionRow>
            {character ? (
              <p
                className="type-caption mt-2 text-[var(--text-muted)]"
                data-testid="day-story-unlock-hint"
              >
                Story is unlocked — optional beats that continue this character’s film.
              </p>
            ) : null}
          </div>
        ) : null}

        <DayBoardSection s={s} />

        <DayReelSection s={s} />

        {!firstCutCelebrate ? (
          leanChrome ? (
            <CollapsibleSection
              title="More"
              summary="Outfit, Look, Story"
              defaultOpen={false}
              persistKey="day-more-links"
            >
              <ToolActionRow>
                {character ? (
                  <>
                    <ButtonLink
                      href={`/fitting?character=${encodeURIComponent(character.id)}${
                        fittingWardrobe ? `&wardrobe=${encodeURIComponent(fittingWardrobe)}` : ''
                      }`}
                      size="sm"
                      variant="ghost"
                    >
                      Open Outfit
                    </ButtonLink>
                  </>
                ) : null}
                <Button size="sm" variant="ghost" disabled={busy} onClick={goRoleplay}>
                  Optional: Story
                </Button>
              </ToolActionRow>
            </CollapsibleSection>
          ) : (
            <ToolActionRow>
              {character ? (
                <>
                  <ButtonLink
                    href={`/fitting?character=${encodeURIComponent(character.id)}${
                      fittingWardrobe ? `&wardrobe=${encodeURIComponent(fittingWardrobe)}` : ''
                    }`}
                    size="sm"
                    variant="ghost"
                  >
                    Open Outfit
                  </ButtonLink>
                </>
              ) : null}
              <Button size="sm" variant="ghost" disabled={busy} onClick={goRoleplay}>
                Optional: Story
              </Button>
            </ToolActionRow>
          )
        ) : null}
        {error ? (
          <div className="space-y-2">
            <FieldError>{error}</FieldError>
            <ToolActionRow>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                data-testid="day-error-demo-stills"
                onClick={seedDemoStills}
              >
                Use demo stills
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="day-error-watch-sample"
                onClick={() => setSampleWatch(true)}
              >
                Watch sample cut
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                data-testid="day-error-retry-queue"
                onClick={() => void queueAll()}
              >
                Retry queue
              </Button>
              {filmGuideHref ? (
                <ButtonLink
                  href={filmGuideHref}
                  size="sm"
                  variant="ghost"
                  data-testid="film-failure-playbook-link"
                >
                  {resolveQueueFailureGuideLabel(filmGuideHref)}
                </ButtonLink>
              ) : null}
            </ToolActionRow>
          </div>
        ) : null}

        {!leanChrome ? (
          <ScenePromptResultPanel
            output={output}
            onOutputChange={setOutput}
            result={null}
            copied={copied}
            onCopy={() => {
              if (!output) {
                return;
              }
              void navigator.clipboard.writeText(output).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              });
            }}
            actions={actions}
            shared={shared}
            selectedComfyNode={selectedModel?.comfyNode ?? 'model'}
            hints={toolSettings.notes}
            queueLabel="Queue moment"
            onSendComfyUi={() => void queueSlot(activeSlot, { byPlayer: true })}
          />
        ) : null}
      </ToolLayout>
      <DaySlotSheet
        locations={locations}
        open={slotSheetOpen}
        onClose={() => setSlotSheetOpen(false)}
        slot={activeSlot}
        slots={slots}
        stills={stills}
        onSelectSlot={setActiveSlotId}
        character={character}
        busy={busy}
        queueBlocked={queueBlocked}
        dayMood={dayMood}
        intimateEnabled={intimateEnabled}
        intimateMix={intimateMix}
        allowCompanions={allowCompanions}
        model={shared.model}
        poseMiss={poseMissViews[activeSlot.id]}
        plateUrl={platePreviewUrl || plate?.imageUrl}
        updateSlot={updateSlot}
        clothingSummary={clothingView.slot.summary}
        clothingThumbs={clothingView.slot.thumbs}
        differsFromDay={slotDiffers(activeSlot)}
        onUseDayOutfit={() => applyDayOutfitToSlot(activeSlot.id)}
        renderClothingPicker={() => clothingPicker('slot')}
        onRedoSameSeed={() => void redoSlotSameSeed(activeSlot.id)}
        onKeepOldTake={() => keepPreviousTake(activeSlot.id)}
        onKeepNewTake={() => dropPreviousTake(activeSlot.id)}
        onPickTwoTake={keep => pickTwoTake(activeSlot.id, keep)}
        endPose={endPoseControl}
        onQueueSlot={() => void queueSlot(activeSlot, { byPlayer: true })}
        onAnimateSlot={() => setAnimateTarget(activeSlot)}
        groupOptions={partnerOptions.filter(option => option.id !== partnerCharacterId)}
        onAddCloseUps={() => void addCloseUps(activeSlot.id)}
        onOpenAsScene={openAsScene ? () => openAsScene(activeSlot.id) : undefined}
      />
      <DaySetupSheet vm={setupVm} open={setupOpen} onClose={() => setSetupOpen(false)} />
      <ImageLightbox
        state={progressLightbox}
        onClose={() => {
          setProgressLightbox(null);
          setProgressLightboxSlotIds([]);
        }}
        onIndexChange={index => {
          const slotId = progressLightboxSlotIds[index];
          if (slotId) {
            setActiveSlotId(slotId);
          }
          setProgressLightbox(previous =>
            previous
              ? {
                  ...previous,
                  index,
                  title: previous.titles?.[index] ?? previous.title,
                }
              : previous
          );
        }}
        slideChrome={progressLightboxSlideChrome}
      />
      {fixAreaTarget ? (
        <FixAreaDialog target={fixAreaTarget} onClose={() => setFixAreaTarget(null)} />
      ) : null}
    </>
  );
}
