'use client';

import { ShortSceneSwitchesAsk } from './ShortSceneSwitchesAsk';
import ShortMomentScene, {
  ShortClipFailedBadge,
  ShortStaleTakeBadge,
  ShortTwoVersionsBadge,
} from '@/components/day-planner/ShortMomentScene';
import { DayShortPanel } from '@/components/day-planner/DayShort';
import DayDubControl from '@/components/day-planner/DayDubControl';
import DayContinuityLocks from '@/components/day-planner/DayContinuityLocks';
import DaySetAsideBanner from '@/components/day-planner/DaySetAsideBanner';
import DayPlanUndo from '@/components/day-planner/DayPlanUndo';
import { dayContinuityLocks } from '@/lib/day/continuity-locks';
import CutReadinessNotes from '@/components/CutReadinessNotes';
import ClipEngineNote from '@/components/ClipEngineNote';
import DayIdeaRow from '@/components/day-planner/DayIdeaRow';
import { activeDayEvent } from '@/lib/day/event';
import { ToolActionRow, ToolSection } from '@/components/ui/ToolPageShell';
import {
  Choice,
  MainButton,
  NavLink,
  StepButton,
  StepOrMain,
  Tabs,
} from '@/components/ui/clickables';
import { animateAllReason, quickStillsReason } from '@/lib/day/short-action-reasons';
import {
  isDayAdultMood,
  normalizeDayIntimateMix,
  shortTimeOf,
  slotsAtTime,
} from '@/lib/day/planner';
import TaskRequirementsCard from '@/components/TaskRequirementsCardLazy';
import DayAdvancedDrawer, {
  DayQualityStatusLines,
} from '@/components/day-planner/DayAdvancedDrawer';
import DayPartnerRow from '@/components/day-planner/DayPartnerRow';
import ShortFollowNote from '@/components/day-planner/ShortFollowNote';
import DayPlanBar, { DayMoodHints } from '@/components/day-planner/DayPlanBar';
import DaySlotBoard from '@/components/day-planner/DaySlotBoard';
import DayOutfitRow from '@/components/day-planner/DayOutfitRow';
import ShortShotList from './ShortShotList';
import ShortSetupLine from './ShortSetupLine';
import { CUT_TIME_CHECKS } from '@/lib/film/delivery-check';

import type { DayPlannerSectionsState } from '@/components/day-planner/useDayPlannerSectionsState';
import { useLocations } from '@/components/location/useLocations';
/**
 * Short's board: the idea, the plan, the moment cards and the short's panel (split out of
 * DayPlannerToolSections.tsx; no behaviour change).
 */
export function DayBoardSection({ s }: { s: DayPlannerSectionsState }) {
  // Her own home or workplace among the Locations is read first (Cast item 4).
  const locations = useLocations();
  const {
    activeSlotId,
    addSoundToSilentClips,
    addVoiceToSlot,
    advancedId,
    advancedOpen,
    afterChecksStatus,
    allowCompanions,
    animateAllClips,
    animateAllDraft,
    animateAllOffersDraft,
    animateFilesMissing,
    applyDayOutfitEverywhere,
    applyHandoffOutfitEverywhere,
    assemblingFilm,
    autoReviewStills,
    batchPlan,
    bestEnginePerPose,
    bestOfTwoHardPoses,
    bestOfTwoStatus,
    boardView,
    bringBackSetAsideDay,
    busy,
    canAnimateAll,
    mainAction,
    canRedoPlan,
    canUndoPlan,
    character,
    checkMarks,
    chooseDayLook,
    clipChecks,
    clothingPicker,
    clothingView,
    completedClipCount,
    completedShotCount,
    cutHref,
    cutReadiness,
    dayLength,
    dayMood,
    dayWeather,
    differingSlotIds,
    dismissHandoffNotice,
    dismissSetAsideDay,
    dubDay,
    extendRequestFor,
    extendResult,
    extendSlotClip,
    extending,
    faceFinish,
    faceFinishStatus,
    firstCutCelebrate,
    fixAreaTargetForSlot,
    flaggedRetryCount,
    handoffKeptSlotIds,
    hasCustomGarment,
    hasPlate,
    identityBoost,
    intimateEnabled,
    intimateMix,
    shortFollow,
    answerShortFollow,
    dismissShortFollow,
    keepPartnerAsCast,
    leadNoun,
    leaveDayEvent,
    looksWrongSlot,
    newPartnerStandIn,
    openProgressLightbox,
    openSlotSheet,
    partnerCharacterId,
    partnerOptions,
    partnerOutfit,
    partnerSentFaceUrl,
    partnerStandInUrl,
    partnerTwoWomen,
    people,
    pickTwoTake,
    showWaitedTake,
    poseMissRedo,
    posePriority,
    poseRedoMarks,
    poseRedoStatus,
    quality,
    qualityLedger,
    qualityStatus,
    queueAll,
    queueBlocked,
    queueSlot,
    redoPlan,
    redoPlanLabel,
    redoPoseMisses,
    renderOffline,
    rerollActiveSlotScene,
    retryFlagged,
    seedDemoStills,
    setActiveSlotId,
    setAdvancedOpen,
    setAnimateAllDraft,
    setAnimateTarget,
    setAsideDay,
    setAutoReviewStills,
    setBestEnginePerPose,
    setBestOfTwoHardPoses,
    setCheckMarks,
    setDayLength,
    setDayMood,
    setDayWeather,
    setFaceFinish,
    setFixAreaTarget,
    setIdentityBoost,
    setIntimatePlayful,
    setPartnerCharacterId,
    setPeople,
    setPoseMissRedo,
    setPosePriority,
    setRedoPoseMisses,
    setTwoTakesIntimate,
    setWideStills,
    setWidescreenFilm,
    shared,
    short,
    shortDialogue,
    shortMoments,
    shotRows,
    showCutCoach,
    showDemoEscape,
    shownQueueBlockReason,
    silentClipSlotIds,
    slotMedia,
    slotTotal,
    slots,
    stills,
    suggestDayScenes,
    toolSettings,
    twoTakesIntimate,
    twoTakesOrderStatus,
    undoPlan,
    undoPlanLabel,
    updateSwitchesByHand,
    updateToolSettings,
    voicingSlotId,
    wideStills,
    widescreenFilm,
    writeDayFromIdea,
  } = s;
  // The moments come first (2026-12-11): with moments, the setup folds into one line, kept beside
  // the phase strip above (DayPlannerToolSections) — here only when the strip makes way for the
  // first-cut card.
  const { setup, setupParts } = s;
  const animateAllWhyNot = animateAllReason({
    stills: completedShotCount,
    clips: completedClipCount,
    firstCut: firstCutCelebrate,
    assembling: assemblingFilm,
    renderOffline,
  });
  return (
    <>
      {/* No heading: the page title already says Day. */}
      <ToolSection data-testid="day-slot-board">
        {/* The few files this Day needs, one Download all (hidden when installed). */}
        <TaskRequirementsCard
          task="This short"
          testId="day-task-requirements"
          input={{
            model: shared.model,
            adult: isDayAdultMood(dayMood) && intimateEnabled,
            faceFinish,
            autoReview: autoReviewStills,
          }}
        />
        {firstCutCelebrate ? <ShortSetupLine disclosure={setup} parts={setupParts} /> : null}
        <div {...setup.regionProps('plan')}>
          {/* Where a Day starts: an idea (or a script) — first, as the page is read. */}
          <DayIdeaRow
            className="mb-3"
            dayMood={dayMood}
            busy={busy}
            slotCount={slots.length}
            onWrite={writeDayFromIdea}
            event={activeDayEvent(toolSettings.dayEvent, slots)}
            // One event is no longer offered for a new short (2026-11-22): a script scene does it (one
            // room a scene, continuous takes). A saved one keeps its banner and Back to a whole short.
            onLeaveEvent={leaveDayEvent}
            onSwitchToWholeDay={() => void suggestDayScenes()}
            castId={character?.id}
            dialogue={shortDialogue}
          />
          {character?.id ? (
            // One script path (2026-11-06): a script is imported on Script, where every scene and line is
            // kept — not squeezed onto a Day's eight cards.
            <p className="type-caption -mt-1 mb-3">
              <NavLink
                href={`/script?character=${encodeURIComponent(character.id)}&script=import`}
                testId="day-script-open"
              >
                Import a script… (on Script)
              </NavLink>
            </p>
          ) : null}
          {/* The plan decides the board — chosen once, so it sits above the cards. */}
          <DayPlanBar
            className="mb-2"
            busy={busy}
            dayLength={dayLength}
            onDayLengthChange={setDayLength}
            fromScript={shortMoments.moments.length > 0}
            shortTime={shortTimeOf(slots)}
            onShortTimeChange={part => updateToolSettings({ slots: slotsAtTime(slots, part) })}
            dayMood={dayMood}
            onDayMoodChange={setDayMood}
            onIntimatePlayfulChange={setIntimatePlayful}
            intimateEnabled={intimateEnabled}
            people={people}
            onPeopleChange={setPeople}
            leadNoun={leadNoun}
            dayWeather={dayWeather}
            onDayWeatherChange={setDayWeather}
            qualityPreset={quality.preset}
            onQualityPresetChange={quality.setPreset}
            qualitySummary={quality.summary}
            advancedOpen={advancedOpen}
            onAdvancedToggle={() => setAdvancedOpen(open => !open)}
            advancedId={advancedId}
          />
        </div>
        {/* Hidden when nothing in it shows (the setup folded, no notices): no empty gap above the cards. */}
        <div className="mb-3 space-y-1.5 [&:not(:has(>:not([hidden])))]:hidden">
          <DayPlanUndo
            canUndo={canUndoPlan}
            canRedo={canRedoPlan}
            undoLabel={undoPlanLabel}
            redoLabel={redoPlanLabel}
            onUndo={undoPlan}
            onRedo={redoPlan}
          />
          <DaySetAsideBanner
            aside={setAsideDay}
            castId={character?.id}
            onBringBack={bringBackSetAsideDay}
            onDismiss={dismissSetAsideDay}
          />
          <div {...setup.regionProps('held', 'space-y-1.5')}>
            <DayContinuityLocks
              locks={dayContinuityLocks({
                eventPlace: activeDayEvent(toolSettings.dayEvent, slots)?.place,
                cast: character,
                locations,
                hasPlate,
                faceFinish,
                clothing: {
                  summary: clothingView.day.summary,
                  set: Boolean(shared.lockedWardrobeId?.trim() || hasCustomGarment),
                },
                differingSlots: differingSlotIds.length,
                slots,
                weather: dayWeather,
                fromScript: shortMoments.moments.length > 0,
              })}
            />
            <DayOutfitRow
              character={character}
              slots={slots}
              busy={busy}
              clothingSummary={clothingView.day.summary}
              clothingThumbs={clothingView.day.thumbs}
              differingSlotIds={differingSlotIds}
              handoffKeptSlotIds={handoffKeptSlotIds}
              onChooseLook={chooseDayLook}
              onUseForEverySlot={applyDayOutfitEverywhere}
              onUseHandoffEverywhere={applyHandoffOutfitEverywhere}
              onDismissHandoff={dismissHandoffNotice}
              renderClothingPicker={() => clothingPicker('day')}
            />
          </div>
          <DayMoodHints
            dayMood={dayMood}
            intimateMix={intimateMix}
            intimateEnabled={intimateEnabled}
            short
          />
          <ShortFollowNote
            follow={shortFollow}
            onAnswer={answerShortFollow}
            onDismiss={dismissShortFollow}
          />
          <DayPartnerRow
            busy={busy}
            dayMood={dayMood}
            people={people}
            partnerId={partnerCharacterId}
            partnerOptions={partnerOptions}
            onPartnerChange={setPartnerCharacterId}
            partnerTwoWomen={partnerTwoWomen}
            leadNoun={leadNoun}
            partnerStandInUrl={partnerStandInUrl}
            partnerSentFaceUrl={partnerSentFaceUrl}
            partnerOutfit={partnerOutfit}
            onNewPartnerStandIn={newPartnerStandIn}
            onKeepPartnerAsCast={keepPartnerAsCast}
            forFilm={short.link ? 'short' : undefined}
          />
          <DayQualityStatusLines
            faceFinish={faceFinish}
            autoReviewStills={autoReviewStills}
            redoPoseMisses={redoPoseMisses}
            bestOfTwoHardPoses={bestOfTwoHardPoses}
            faceFinishStatus={faceFinishStatus}
            afterChecksStatus={afterChecksStatus}
            qualityStatus={qualityStatus}
            poseRedoStatus={poseRedoStatus}
            bestOfTwoStatus={bestOfTwoStatus}
            twoTakesIntimate={twoTakesIntimate}
            twoTakesOrderStatus={twoTakesOrderStatus}
          />
        </div>
        <ShortSceneSwitchesAsk
          asks={s.vm.shortSwitches.asks}
          day={s.vm.shortSwitches.day}
          scene={s.vm.shortSwitches.scene}
          busy={busy}
          onPick={s.vm.shortSwitches.pick}
        />
        <div {...setup.regionProps('advanced')}>
          {advancedOpen ? (
            <DayAdvancedDrawer
              id={advancedId}
              className="mb-3"
              busy={busy}
              renderQuality={quality.renderQuality}
              onRenderQualityChange={quality.setRenderQuality}
              posePriority={posePriority}
              onPosePriorityChange={setPosePriority}
              identityBoost={identityBoost}
              onIdentityBoostChange={setIdentityBoost}
              faceFinish={faceFinish}
              onFaceFinishChange={setFaceFinish}
              checkMarks={checkMarks}
              onCheckMarksChange={setCheckMarks}
              widescreenFilm={widescreenFilm}
              onWidescreenFilmChange={setWidescreenFilm}
              wideStills={wideStills}
              onWideStillsChange={setWideStills}
              autoReviewStills={autoReviewStills}
              onAutoReviewStillsChange={setAutoReviewStills}
              redoPoseMisses={redoPoseMisses}
              onRedoPoseMissesChange={setRedoPoseMisses}
              poseMissRedo={poseMissRedo}
              onPoseMissRedoChange={setPoseMissRedo}
              bestOfTwoHardPoses={bestOfTwoHardPoses}
              onBestOfTwoHardPosesChange={setBestOfTwoHardPoses}
              twoTakesIntimate={twoTakesIntimate}
              onTwoTakesIntimateChange={setTwoTakesIntimate}
              bestEnginePerPose={bestEnginePerPose}
              onBestEnginePerPoseChange={setBestEnginePerPose}
              slots={slots}
              dayMood={dayMood}
              intimateEnabled={intimateEnabled}
              intimateMix={intimateMix}
              allowCompanions={allowCompanions}
              model={shared.model}
              onSlotsChange={next => updateToolSettings({ slots: next })}
              notes={toolSettings.notes ?? ''}
              onNotesChange={next => updateSwitchesByHand({ notes: next })}
            />
          ) : null}
          {advancedOpen ? (
            <div className="mb-3">
              <ClipEngineNote
                day
                twoPersonAdultPossible={
                  isDayAdultMood(dayMood) && normalizeDayIntimateMix(intimateMix) !== 'solo'
                }
              />
            </div>
          ) : null}
        </div>
        {/* Beside the setup line above once the short has moments (ShortBoardView). */}
        {firstCutCelebrate || !setup.folds ? <ShortBoardView s={s} className="mb-2" /> : null}
        {shotRows.length && boardView === 'list' ? (
          <ShortShotList rows={shotRows} castId={short.castId} />
        ) : (
          <DaySlotBoard
            slotFooter={slotId => (
              <>
                <ShortTwoVersionsBadge moment={shortMoments.bySlot[slotId]} castId={short.castId} />
                <ShortStaleTakeBadge moment={shortMoments.bySlot[slotId]} castId={short.castId} />
                <ShortClipFailedBadge moment={shortMoments.bySlot[slotId]} castId={short.castId} />
                <ShortMomentScene
                  moment={shortMoments.bySlot[slotId]}
                  castId={short.castId}
                  leadSpeakers={shortMoments.leadSpeakers}
                  flagged={shortMoments.flagged}
                />
              </>
            )}
            castName={character?.name}
            castId={character?.id}
            leadNoun={leadNoun}
            slots={slots}
            stills={stills}
            activeSlotId={activeSlotId}
            busy={busy}
            queueBlocked={queueBlocked}
            onSelectSlot={setActiveSlotId}
            onEditSlot={openSlotSheet}
            onOpenStill={openProgressLightbox}
            onRetrySlot={slot => void queueSlot(slot, { byPlayer: true })}
            onAnimateSlot={slot => setAnimateTarget(slot)}
            onAddVoice={addVoiceToSlot}
            voicingSlotId={voicingSlotId}
            onExtendClip={extendSlotClip}
            extendRequestFor={extendRequestFor}
            extending={extending}
            extendResult={extendResult}
            onQueueSlot={slot => void queueSlot(slot, { byPlayer: true })}
            onRerollSlot={slot => {
              rerollActiveSlotScene({ slotId: slot.id });
            }}
            qualityLedger={qualityLedger}
            poseRedoMarks={poseRedoMarks}
            clipChecks={clipChecks}
            onPickTwoTake={pickTwoTake}
            onShowWaitedTake={showWaitedTake}
            onLooksWrong={slot => void looksWrongSlot(slot.id)}
            onFixArea={slot => setFixAreaTarget(fixAreaTargetForSlot(slot.id))}
            mediaTools={{
              busy: slotMedia.busy,
              finish: slotMedia.finishSlotClip,
              realism: slotMedia.realismSlotClip,
              restyle: slotMedia.restyleSlotClip,
              moves: slotMedia.copyMovesToSlot,
              continueMoves: slotMedia.continueSlotClip,
              dance: slotMedia.danceSlot,
              lipSync: slotMedia.lipSyncSlot,
              relight: slotMedia.relightSlot,
              upscale: slotMedia.upscaleSlot,
              sketch: slotMedia.applySketchToSlot,
            }}
          />
        )}
        <DayShortPanel
          short={short}
          busy={busy}
          solidRunStart={mainAction === 'run-start'}
          leadName={character?.name}
          hasPlate={hasPlate}
          outfit={{
            set: Boolean(shared.lockedWardrobeId?.trim() || hasCustomGarment),
            summary: clothingView.day.summary,
          }}
        />
        {/*
            One place for the next step (it was three: a Ready-to-cut box above the cards, buttons
            under them and the phase strip), kept in view while the cards are worked on.
          */}
        <div
          className="ui-sticky-surface sticky bottom-[calc(var(--bottom-dock-height,0px)+0.5rem)] z-20 mt-4 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] px-3 py-2 shadow-lg"
          data-sticky-bottom
          data-testid="day-action-bar"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1">
              {showCutCoach ? (
                <div data-testid="day-cut-coach" role="status">
                  <p className="type-body font-medium text-[var(--text-primary)]">
                    Ready to cut · {completedShotCount} of {slotTotal} stills
                    {completedShotCount < slotTotal ? (
                      <span className="type-caption font-normal text-[var(--text-muted)]">
                        {' '}
                        — cut with what you have, or queue the rest
                      </span>
                    ) : null}
                  </p>
                  {/* What's checked and what's left out: one click away, so the bar stays one line
                        over the cards. */}
                  <details className="group/details" data-testid="day-cut-details">
                    <summary className="type-caption cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                      Details
                    </summary>
                    <CutReadinessNotes
                      coverage={cutReadiness.coverage}
                      coverageTitle={`Checked when you cut: ${CUT_TIME_CHECKS}`}
                      notes={cutReadiness.notes}
                      testId="day-cut-readiness"
                    />
                  </details>
                  {silentClipSlotIds.length > 0 ? (
                    <StepButton
                      size="sm"
                      className="mt-1"
                      busy={assemblingFilm || Boolean(voicingSlotId)}
                      testId="day-cut-add-sound"
                      title="WAN clips have no sound — give each one LTX-2.5's room sound (and its line, if it has one), picture unchanged"
                      onClick={() => void addSoundToSilentClips()}
                    >
                      {voicingSlotId
                        ? 'Adding sound…'
                        : `Give the ${silentClipSlotIds.length} silent clip${silentClipSlotIds.length === 1 ? '' : 's'} sound`}
                    </StepButton>
                  ) : null}
                </div>
              ) : (
                <p
                  className="type-caption text-[var(--text-secondary)]"
                  data-testid="day-action-status"
                >
                  {slotTotal ? `${completedShotCount} of ${slotTotal} stills` : 'No moments yet'}
                  {completedClipCount
                    ? ` · ${completedClipCount} clip${completedClipCount === 1 ? '' : 's'}`
                    : ''}
                </p>
              )}
              {(batchPlan.queueLine && !queueBlocked) ||
              (batchPlan.animateLine && canAnimateAll) ? (
                <p
                  className={`type-caption text-[var(--text-muted)] ${showCutCoach ? 'max-md:hidden' : ''}`}
                  data-testid="day-batch-plan"
                >
                  {[
                    batchPlan.queueLine && !queueBlocked
                      ? `${completedShotCount > 0 ? 'Quick stills for the rest' : 'Quick stills'}: ${batchPlan.queueLine}`
                      : '',
                    batchPlan.animateLine && canAnimateAll
                      ? `Animate all: ${batchPlan.animateLine}${animateAllDraft && animateAllOffersDraft ? ' (timed from past clips; Draft makes H3 clips about twice as fast)' : ''}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' — ')}
                </p>
              ) : null}
              {animateFilesMissing && canAnimateAll && !renderOffline ? (
                <p
                  className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
                  data-testid="day-animate-files-missing"
                >
                  Animate needs a few ComfyUI files (listed in Reel). Cut film works without them.
                </p>
              ) : null}
            </div>
            <ToolActionRow className="w-full sm:w-auto sm:shrink-0">
              <StepButton
                size="sm"
                busy={busy}
                testId="day-suggest"
                title="Fill the setting and beat of every moment — edit them before rendering"
                onClick={() => suggestDayScenes()}
              >
                Suggest moments
              </StepButton>
              {/* Can't apply (offline, no Cast or plate, the short's own run here): greyed with
                  the reason on hover, focus or tap (clickable rule line 9). */}
              {
                <StepOrMain
                  main={mainAction === 'quick-stills'}
                  size="sm"
                  busy={busy}
                  disabledReason={quickStillsReason({
                    renderOffline,
                    queueBlockReason: shownQueueBlockReason,
                    runHere: short.runHere,
                  })}
                  testId="day-queue-all"
                  onClick={() => void queueAll()}
                >
                  {busy
                    ? 'Queueing…'
                    : completedShotCount > 0
                      ? 'Quick stills for the rest'
                      : 'Quick stills'}
                </StepOrMain>
              }
              {canAnimateAll && animateAllOffersDraft ? (
                <div
                  data-testid="day-animate-all-size"
                  title="MiniMax-H3 clips: Draft renders at 768, about twice as fast — Full (1024) for the clips you keep"
                >
                  <Choice
                    size="sm"
                    aria-label="Animate all size"
                    value={animateAllDraft ? 'draft' : 'full'}
                    onChange={value => setAnimateAllDraft(value === 'draft')}
                    options={[
                      { value: 'full', label: 'Full', testId: 'day-animate-all-size-full' },
                      {
                        value: 'draft',
                        label: 'Draft (768)',
                        testId: 'day-animate-all-size-draft',
                      },
                    ]}
                  />
                </div>
              ) : null}
              {/* Never hidden (line 9): with nothing to animate it says why. */}
              {
                <StepOrMain
                  main={mainAction === 'animate-all'}
                  size="sm"
                  busy={busy}
                  disabledReason={animateAllWhyNot}
                  testId="day-animate-all"
                  title={
                    animateAllWhyNot
                      ? undefined
                      : animateFilesMissing
                        ? 'ComfyUI is missing files clips need — see the note in Reel'
                        : 'Animate every finished still into a clip — clips preferred, Cut works from stills alone'
                  }
                  onClick={() => void animateAllClips()}
                >
                  Animate all
                </StepOrMain>
              }
              {slots.some(slot => slot.line?.trim()) ? (
                <DayDubControl
                  language={slots.find(slot => slot.lineLanguage)?.lineLanguage}
                  disabled={busy || renderOffline}
                  onDub={dubDay}
                />
              ) : null}
              {flaggedRetryCount > 0 ? (
                <StepButton
                  size="sm"
                  busy={busy}
                  disabledReason={
                    renderOffline
                      ? 'ComfyUI is offline. Retry waits until it’s back.'
                      : shownQueueBlockReason || null
                  }
                  testId="day-retry-flagged"
                  title="Requeue every still and clip Auto-review flagged"
                  onClick={() => void retryFlagged()}
                >
                  Retry {flaggedRetryCount} flagged
                </StepButton>
              ) : null}
              {showDemoEscape ? (
                <StepButton size="sm" busy={busy} testId="day-demo-stills" onClick={seedDemoStills}>
                  Demo stills
                </StepButton>
              ) : null}
              {completedShotCount > 0 && !firstCutCelebrate ? (
                mainAction === 'open-cut' ? (
                  <MainButton href={cutHref} size="sm" testId="day-cut-coach-cut">
                    Open Cut →
                  </MainButton>
                ) : (
                  <NavLink href={cutHref} className="self-center" testId="day-cut-coach-cut">
                    Open Cut
                  </NavLink>
                )
              ) : null}
            </ToolActionRow>
          </div>
        </div>
      </ToolSection>
    </>
  );
}

/** Cards or the script's shot list — a Short with a script only (2026-11-12). */
export function ShortBoardView({
  s,
  className = '',
}: {
  s: Pick<DayPlannerSectionsState, 'shotRows' | 'boardView' | 'setBoardView'>;
  className?: string;
}) {
  const { shotRows, boardView, setBoardView } = s;
  if (!shotRows.length) return null;
  return (
    <Tabs
      className={className}
      size="sm"
      aria-label="Board view"
      testId="short-board-view"
      value={boardView}
      onChange={setBoardView}
      options={[
        { value: 'cards', label: 'Cards', testId: 'short-board-view-cards' },
        { value: 'list', label: 'Shot list', testId: 'short-board-view-list' },
      ]}
    />
  );
}
