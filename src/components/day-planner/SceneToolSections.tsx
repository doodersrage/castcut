'use client';

import { useAdvancedChecksLink } from '@/components/day-planner/useAdvancedChecksLink';
import { DangerAction, StepOrMain } from '@/components/ui/clickables';
import { shotDeletePromptText } from '@/lib/day/shot-loss';
import { bestEngineSwitchPath } from '@/lib/app/ui-labels';
import ShotNeighboursStrip from '@/components/day-planner/ShotNeighboursStrip';
import { nextShotOf, shotNeighbours, shotScriptOrder } from '@/lib/day/shot-neighbours';
import { shotClipRendering, shotMainAction, shotShouldMove } from '@/lib/day/shot-main-action';
import { CastMoodBoardMenu } from '@/components/character/CastMoodBoard';
import { useLocations } from '@/components/location/useLocations';
import { ShotRunPart } from '@/components/day-planner/SceneScriptAndRun';
import type { useSceneRun } from '@/hooks/day-planner/useSceneRun';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import TaskRequirementsCard from '@/components/TaskRequirementsCardLazy';
import DayAdvancedDrawer, {
  DayQualityStatusLines,
} from '@/components/day-planner/DayAdvancedDrawer';
import DayPartnerRow from '@/components/day-planner/DayPartnerRow';
import DayPlanBar, { DayMoodHints } from '@/components/day-planner/DayPlanBar';
import DaySetupChip from '@/components/day-planner/DaySetupChip';
import DaySlotEditor from '@/components/day-planner/DaySlotEditor';
import DayStatusStrip from '@/components/day-planner/DayStatusStrip';
import {
  SceneKeptPreview,
  SceneTakeCard,
  SceneTakeList,
} from '@/components/day-planner/SceneTakes';
import { SCENE_ACCENT, useSceneToolViews } from '@/components/day-planner/useSceneToolViews';
import PlayGetStartedCard from '@/components/play/PlayGetStartedCard';
import SceneList from '@/components/day-planner/SceneList';
import { useSceneScripts } from '@/hooks/day-planner/useSceneScripts';
import type { ScriptsCache } from '@/lib/day/scene-scripts';
import { parseScript } from '@/lib/script/parse';
import { Button, ButtonLink } from '@/components/ui/Button';
import { FieldError, FieldLabel, SelectInput, TextInput } from '@/components/ui/Field';
import { ToolActionRow, ToolLayout, ToolSection } from '@/components/ui/ToolPageShell';
import type { useScenePage } from '@/hooks/day-planner/useScenePage';
import SceneVersionChoice from '@/components/day-planner/SceneVersionChoice';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import { DAY_PARTS, slotDayPart } from '@/lib/day/parts';
import { isDayAdultMood, type DaySlotId } from '@/lib/day/planner';
import { sceneSummary, sceneThumbUrl } from '@/lib/day/scenes';
import { useHeldGalleryPromptIds } from '@/hooks/gallery/useHeldGalleryPromptIds';
import { chainIsStale, previousShotOf } from '@/lib/day/continuous-take';

const ACCENT = SCENE_ACCENT;
const PART_LABELS: Record<(typeof DAY_PARTS)[number], string> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening',
  night: 'Night',
};

type Props = {
  vm: ReturnType<typeof useDayPlannerToolOrchestration>;
  page: ReturnType<typeof useScenePage>;
  /** The run's runner (M5 W4). */
  runner: ReturnType<typeof useSceneRun>;
};

/**
 * Scene — one shot, exactly as you want it. The Cast's saved scenes; the open one's shot (the
 * Day slot editor: setting, beat, pose with the 3D editor and Camera row, look, engine, clothing,
 * people), its takes (render several, keep the best), and Make it move from the kept take
 * (Animate, Copy moves, the Director). Day's engine renders it, so it is Day's still pipeline.
 */
export default function SceneToolSections({ vm, page, runner }: Props) {
  const views = useSceneToolViews(vm, page);
  // Takes the adult check holds (a legacy 'unchecked' one too) never show on a tile.
  const heldTakes = useHeldGalleryPromptIds();
  const {
    shared,
    toolSettings,
    updateToolSettings,
    error,
    busy,
    character,
    hasPlate,
    stills,
    slots,
    dayMood,
    setDayMood,
    setIntimatePlayful,
    intimateEnabled,
    intimateMix,
    people,
    setPeople,
    leadNoun,
    dayWeather,
    setDayWeather,
    allowCompanions,
    partnerCharacterId,
    partnerOptions,
    queueBlockReason,
    updateSlot,
    queueSlot,
    faceFinish,
    autoReviewStills,
  } = vm;
  const {
    castScenes,
    active,
    slot,
    inFlight,
    rendering,
    kept,
    note,
    newScene,
    openScene,
    renameScene,
    deleteScene,
    setTimeOfDay,
    daySlots,
    refreshDaySlots,
    sendToDay,
  } = page;
  const { renderOffline, queueBlocked, quality, mediaBusy, engineControls } = views;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // A note's Checks link (NoteText, ?advanced=checks): the drawer opens at Checks.
  const checksLink = useAdvancedChecksLink(
    useCallback(() => setAdvancedOpen(true), []),
    // The drawer is the open shot's: with none open, the link waits for one (and says so).
    { ready: Boolean(active), waitWhenNotReady: true }
  );
  const locations = useLocations();
  // The list groups a script's Scenes by its scenes (SceneList): the Cast's scripts, read.
  const { scripts } = useSceneScripts({
    mounted: vm.mounted,
    toolSettings: toolSettings as ScriptsCache,
    updateToolSettings: updateToolSettings as (patch: ScriptsCache) => void,
  });
  const castId = character?.id;
  const listScripts = useMemo(
    () =>
      scripts
        .filter(script => script.castId === castId)
        .map(script => ({
          id: script.id,
          name: script.name,
          scenes: parseScript(script.source).scenes.map(({ id, heading, place }) => ({
            id,
            heading,
            place,
          })),
        })),
    [castId, scripts]
  );
  const runFlagged = page.run?.flagged;
  const flaggedScenes = useMemo(() => new Set(Object.keys(runFlagged ?? {})), [runFlagged]);
  const advancedId = useId();
  const [sendSlotId, setSendSlotId] = useState<DaySlotId | ''>('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const takeCount = active?.takes.length ?? 0;
  // A continuous take (continuous-take.ts): offered when there's a shot before it in its scene.
  const chainBefore = active ? previousShotOf(active, castScenes) : undefined;
  const chainStale = active ? chainIsStale(active, castScenes) : false;
  // A moment's chosen time (from Short) shows until it's changed here.
  const timeOfDay = slotDayPart(slot);
  const scenesInOrder = [...castScenes].sort((a, b) => a.createdAt - b.createdAt);
  // A shot of a script or a short: the shots either side, in the script's order (Cut's); [ and ]
  // step through that order. A loose shot steps through the Cast's in the order they were made.
  const neighbours = useMemo(
    () => shotNeighbours(active ?? undefined, castScenes, scripts),
    [active, castScenes, scripts]
  );
  const stepOrder = useMemo(
    () => shotScriptOrder(active ?? undefined, castScenes, scripts) ?? scenesInOrder,
    [active, castScenes, scripts, scenesInOrder]
  );
  // The one solid button (owner's item 4): by the shot's state, as on Short (shot-main-action.ts).
  const nextShot = useMemo(
    () => nextShotOf(active ?? undefined, castScenes, scripts),
    [active, castScenes, scripts]
  );
  const mainAction = shotMainAction({
    hasShot: Boolean(active),
    busy: busy || inFlight || page.continuing || mediaBusy || shotClipRendering(page.still),
    kept: Boolean(kept),
    clipDone: Boolean(kept?.clipUrl?.trim()),
    shouldMove: shotShouldMove(active?.slot),
    hasNextShot: Boolean(nextShot),
  });
  const solid = (action: typeof mainAction) => (mainAction === action ? 'primary' : 'secondary');
  // Keys (not while typing, nor over a dialog): ← → the take before / after onto the card, K keeps
  // it, X rejects it, N another take, [ ] the scene before / after.
  const { showTake, keepTake, reviewTake, noteTake, still: cardStill } = page;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target &&
          (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      if (event.key === '[' || event.key === ']') {
        const at = stepOrder.findIndex(entry => entry.id === active?.id);
        const next = stepOrder[at + (event.key === '[' ? -1 : 1)];
        if (next) {
          event.preventDefault();
          openScene(next.id);
        }
        return;
      }
      if (!active) return;
      const takes = active.takes.filter(take => take.review !== 'rejected');
      const onCard = takes.findIndex(
        take => take.promptId && take.promptId === cardStill?.promptId
      );
      const take = takes[onCard];
      const key = event.key.toLowerCase();
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const next =
          takes[
            Math.max(
              0,
              Math.min(
                takes.length - 1,
                (onCard < 0 ? 0 : onCard) + (event.key === 'ArrowLeft' ? -1 : 1)
              )
            )
          ];
        if (next && next !== take) {
          event.preventDefault();
          showTake(next);
        }
      } else if (key === 'k' && take) {
        event.preventDefault();
        if (take.id !== active.keptTakeId) keepTake(take.id);
      } else if (key === 'x' && take && take.id !== active.keptTakeId) {
        event.preventDefault();
        reviewTake(take.id, 'rejected');
      } else if (/^[1-5]$/.test(key) && take) {
        // 1–5 rates the take on the card (the same number again clears it).
        event.preventDefault();
        const value = Number(key);
        noteTake(take.id, { stars: take.stars === value ? null : value });
      } else if (key === 'n' && !busy && !queueBlocked && !inFlight) {
        event.preventDefault();
        void queueSlot(slot, { byPlayer: true });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    active,
    busy,
    cardStill?.promptId,
    inFlight,
    keepTake,
    noteTake,
    openScene,
    queueBlocked,
    queueSlot,
    reviewTake,
    stepOrder,
    showTake,
    slot,
  ]);

  return (
    <>
      <ToolLayout
        width="full"
        accent={ACCENT}
        title="Shot"
        description="One shot, exactly as you want it — render takes, keep the best, make it move."
        headerActions={
          <div className="flex flex-wrap items-center gap-2">
            <DaySetupChip
              character={character}
              hasPlate={hasPlate}
              onClick={() => views.setSetupOpen(true)}
            />
            <CastMoodBoardMenu character={character} testId="scene-mood-board" />
          </div>
        }
        sidebarPersistKey="scene"
        sidebar={engineControls}
      >
        <PlayGetStartedCard
          scene
          hasCharacter={Boolean(character)}
          hasPlate={hasPlate}
          characterId={character?.id}
          onOpenSetup={() => views.setSetupOpen(true)}
        />
        {/* A strip of scene tiles: a toolbar's padding, not a full section's. */}
        <ToolSection data-testid="scene-list" className="!py-3 sm:!py-3">
          <div className="flex flex-wrap items-center gap-2">
            {scenesInOrder.length > 0 ? (
              <SceneList
                scenes={scenesInOrder}
                scripts={listScripts}
                flagged={flaggedScenes}
                activeId={active?.id ?? ''}
                onOpen={openScene}
                tileOf={scene => ({
                  id: scene.id,
                  label: scene.name,
                  title: sceneSummary(scene) || scene.name,
                  thumb: sceneThumbUrl(scene, heldTakes),
                  glyph: '—',
                  status: scene.keptTakeId ? ('done' as const) : ('todo' as const),
                  caption: scene.keptTakeId
                    ? 'Take kept'
                    : scene.takes.length
                      ? `${scene.takes.length} take${scene.takes.length === 1 ? '' : 's'}`
                      : 'No takes yet',
                })}
              />
            ) : null}
            <StepOrMain
              main={solid('new-shot') === 'primary'}
              size="sm"
              disabledReason={
                !character
                  ? 'Pick a Cast lead first.'
                  : rendering
                    ? 'Wait for the current render to finish.'
                    : null
              }
              testId="scene-new"
              onClick={newScene}
            >
              New shot
            </StepOrMain>
          </div>
          {!active ? (
            <p className="type-caption mt-2 text-[var(--text-muted)]" data-testid="scene-empty">
              {character
                ? `No shot open for ${character.name}. New shot starts one — or open a Short moment as a shot (its sheet → Open as Shot).`
                : 'Pick a Cast lead (Setup) — shots are kept per Cast.'}
            </p>
          ) : null}
        </ToolSection>

        {/* A shot changed in two places: both versions, to choose (it blocks nothing here). */}
        <SceneVersionChoice
          scenes={page.twoVersions}
          activeId={active?.id}
          onChoose={page.chooseVersion}
          onOpen={openScene}
        />
        {active ? (
          <>
            {/* The shot beside its takes (they were one long column: edit at the top, scroll down
                to see what came out). The takes column stays in view while the form scrolls. */}
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:items-start">
              <div className="min-w-0">
                <ToolSection data-testid="scene-shot" title="The shot">
                  <div className="mb-3 flex flex-wrap items-end gap-3">
                    <label className="space-y-1">
                      <FieldLabel>Name</FieldLabel>
                      <TextInput
                        key={active.id}
                        defaultValue={active.name}
                        maxLength={60}
                        data-testid="scene-name"
                        className="!w-48"
                        onBlur={event => renameScene(active.id, event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        }}
                      />
                    </label>
                    <div
                      className="flex min-w-0 max-w-full flex-wrap items-center gap-2"
                      role="radiogroup"
                      aria-label="Time of day"
                      data-testid="scene-time"
                    >
                      <span className="type-caption text-[var(--text-muted)]">Time</span>
                      <div className="ui-segmented" data-wrap="true">
                        {DAY_PARTS.map(part => (
                          <button
                            key={part}
                            type="button"
                            role="radio"
                            className="ui-segmented-item"
                            aria-checked={timeOfDay === part}
                            data-active={timeOfDay === part ? 'true' : 'false'}
                            disabled={busy || inFlight}
                            title={
                              busy || inFlight
                                ? 'Wait for the current render to finish.'
                                : undefined
                            }
                            data-testid={`scene-time-${part}`}
                            onClick={() => setTimeOfDay(part)}
                          >
                            {PART_LABELS[part]}
                          </button>
                        ))}
                      </div>
                    </div>
                    {confirmDelete ? (
                      <span className="flex items-center gap-2" data-testid="scene-delete-confirm">
                        <span className="type-caption">
                          {shotDeletePromptText({
                            name: active.name,
                            takeCount: active.takes.length,
                            hasKeptTake: Boolean(active.keptTakeId),
                          })}
                          {page.cutNoteFor(active) ? (
                            <span data-testid="scene-delete-cut-note">
                              {' '}
                              {page.cutNoteFor(active)}
                            </span>
                          ) : null}
                        </span>
                        <DangerAction
                          // Second step of the inline two-step confirmation above.
                          confirm={null}
                          testId="scene-delete-yes"
                          onClick={() => {
                            setConfirmDelete(false);
                            deleteScene(active.id);
                          }}
                        >
                          Delete
                        </DangerAction>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                          Keep
                        </Button>
                      </span>
                    ) : (
                      <DangerAction
                        // Opens the inline counted confirmation with cut note (scene-delete-confirm).
                        confirm={null}
                        busy={inFlight}
                        testId="scene-delete"
                        title="Delete this shot (ordinary takes stay in the Gallery; cuts from a scene’s master stay in ComfyUI’s output folder)"
                        onClick={() => setConfirmDelete(true)}
                      >
                        Delete shot
                      </DangerAction>
                    )}
                  </div>
                  <TaskRequirementsCard
                    task="This shot"
                    testId="scene-task-requirements"
                    input={{
                      model: shared.model,
                      adult: isDayAdultMood(dayMood) && intimateEnabled,
                      faceFinish,
                      autoReview: autoReviewStills,
                    }}
                  />
                  {/* Day's plan bar without its length: mood (Intimate · Playful as Day gates it),
                      people, weather, quality. */}
                  <DayPlanBar
                    className="mb-2"
                    testId="scene-plan-bar"
                    showLength={false}
                    busy={busy}
                    onDayLengthChange={() => undefined}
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
                  {/* Hidden when every hint is off (it kept its margin, empty). */}
                  <div className="mb-3 space-y-1.5 empty:hidden">
                    <DayMoodHints
                      dayMood={dayMood}
                      intimateMix={intimateMix}
                      intimateEnabled={intimateEnabled}
                    />
                    <DayPartnerRow
                      busy={busy}
                      dayMood={dayMood}
                      people={people}
                      partnerId={partnerCharacterId}
                      partnerOptions={partnerOptions}
                      onPartnerChange={vm.setPartnerCharacterId}
                      partnerTwoWomen={vm.partnerTwoWomen}
                      leadNoun={leadNoun}
                      partnerStandInUrl={vm.partnerStandInUrl}
                      partnerSentFaceUrl={vm.partnerSentFaceUrl}
                      partnerOutfit={vm.partnerOutfit}
                      onNewPartnerStandIn={vm.newPartnerStandIn}
                      onKeepPartnerAsCast={vm.keepPartnerAsCast}
                      forFilm={active?.fromScript ? 'scene' : undefined}
                    />
                    <DayQualityStatusLines
                      faceFinish={faceFinish}
                      autoReviewStills={autoReviewStills}
                      redoPoseMisses={vm.redoPoseMisses}
                      bestOfTwoHardPoses={vm.bestOfTwoHardPoses}
                      faceFinishStatus={vm.faceFinishStatus}
                      afterChecksStatus={vm.afterChecksStatus}
                      qualityStatus={vm.qualityStatus}
                      poseRedoStatus={vm.poseRedoStatus}
                      bestOfTwoStatus={vm.bestOfTwoStatus}
                      twoTakesIntimate={vm.twoTakesIntimate}
                      twoTakesOrderStatus={vm.twoTakesOrderStatus}
                    />
                  </div>
                  {advancedOpen ? (
                    <DayAdvancedDrawer
                      id={advancedId}
                      className="mb-3"
                      busy={busy}
                      renderQuality={quality.renderQuality}
                      onRenderQualityChange={quality.setRenderQuality}
                      posePriority={vm.posePriority}
                      onPosePriorityChange={vm.setPosePriority}
                      identityBoost={vm.identityBoost}
                      onIdentityBoostChange={vm.setIdentityBoost}
                      faceFinish={faceFinish}
                      onFaceFinishChange={vm.setFaceFinish}
                      checkMarks={vm.checkMarks}
                      onCheckMarksChange={vm.setCheckMarks}
                      widescreenFilm={vm.widescreenFilm}
                      onWidescreenFilmChange={vm.setWidescreenFilm}
                      wideStills={vm.wideStills}
                      onWideStillsChange={vm.setWideStills}
                      autoReviewStills={autoReviewStills}
                      onAutoReviewStillsChange={vm.setAutoReviewStills}
                      redoPoseMisses={vm.redoPoseMisses}
                      onRedoPoseMissesChange={vm.setRedoPoseMisses}
                      poseMissRedo={vm.poseMissRedo}
                      onPoseMissRedoChange={vm.setPoseMissRedo}
                      bestOfTwoHardPoses={vm.bestOfTwoHardPoses}
                      onBestOfTwoHardPosesChange={vm.setBestOfTwoHardPoses}
                      twoTakesIntimate={vm.twoTakesIntimate}
                      onTwoTakesIntimateChange={vm.setTwoTakesIntimate}
                      bestEnginePerPose={vm.bestEnginePerPose}
                      onBestEnginePerPoseChange={vm.setBestEnginePerPose}
                      slots={slots}
                      dayMood={dayMood}
                      intimateEnabled={intimateEnabled}
                      intimateMix={intimateMix}
                      allowCompanions={allowCompanions}
                      model={shared.model}
                      onSlotsChange={next => updateToolSettings({ slots: next })}
                      notes={toolSettings.notes ?? ''}
                      onNotesChange={next => updateToolSettings({ notes: next })}
                    />
                  ) : null}
                  {/* The clip engine is set once — with the other advanced settings (as on Day). */}
                  {advancedOpen && views.clipEngine ? (
                    <div className="mb-3">{views.clipEngine}</div>
                  ) : null}
                  {/* The Day slot's own editor — every fix to Day's slot controls reaches Scene. */}
                  <div ref={editorRef} data-testid="scene-editor">
                    <DaySlotEditor
                      shotId={active.id}
                      slot={slot}
                      slots={slots}
                      stills={stills}
                      character={character}
                      busy={busy}
                      queueBlocked={queueBlocked}
                      dayMood={dayMood}
                      intimateEnabled={intimateEnabled}
                      intimateMix={intimateMix}
                      allowCompanions={allowCompanions}
                      model={shared.model}
                      poseMiss={vm.poseMissViews[slot.id]}
                      plateUrl={vm.platePreviewUrl || vm.plate?.imageUrl}
                      updateSlot={updateSlot}
                      clothingSummary={views.clothingView.slot.summary}
                      clothingThumbs={views.clothingView.slot.thumbs}
                      renderClothingPicker={views.renderClothingPicker}
                      clothingTitle={`Clothing · ${active.name}`}
                      onRedoSameSeed={() => void vm.redoSlotSameSeed(slot.id)}
                      onKeepOldTake={() => vm.keepPreviousTake(slot.id)}
                      onKeepNewTake={() => vm.dropPreviousTake(slot.id)}
                      onPickTwoTake={keep => vm.pickTwoTake(slot.id, keep)}
                      groupOptions={partnerOptions.filter(
                        option => option.id !== partnerCharacterId
                      )}
                      locations={locations}
                      storyState
                    />
                  </div>
                </ToolSection>
              </div>
              <div
                className="min-w-0 space-y-4 xl:sticky xl:top-20 xl:max-h-[calc(100vh-6rem)] xl:overflow-y-auto"
                data-testid="scene-results"
              >
                <ToolSection
                  data-testid="scene-takes"
                  title="Takes"
                  description="Render it as many times as you like; keep the best (★). Cut uses the kept take."
                >
                  <DayStatusStrip
                    className="mb-2"
                    statusLine={`${active.name} · ${takeCount} take${takeCount === 1 ? '' : 's'}${kept ? ' · one kept' : ''}`}
                    queueBlockReason={character && hasPlate ? queueBlockReason : null}
                    poseGuideLine={vm.poseGuideLine}
                    dressPlateStatus={vm.dressPlateStatus}
                    dressPlatePreviewUrl={vm.dressPlatePreviewUrl}
                    onRedoDressPlate={vm.redoDressPlate}
                    keeperStandIn={vm.keeperStandIn}
                    onMakeStandingPicture={vm.makeStandingPicture}
                    onOpenDressPlate={url =>
                      views.setLightbox({ images: [url], index: 0, title: 'Dressed plate' })
                    }
                    poseGuidePreviews={vm.poseGuidePreviews}
                  />
                  <ShotNeighboursStrip neighbours={neighbours} onOpen={openScene} />
                  {renderOffline ? (
                    <p className="type-caption mb-2 text-[var(--tint-warning-text,var(--accent-text))]">
                      ComfyUI is offline — Queue waits until it’s back.
                    </p>
                  ) : null}
                  {/* The take on the card: live render preview, checks and the ⋯ tools (Day's board). */}
                  <SceneTakeCard
                    vm={vm}
                    page={page}
                    views={views}
                    onEditShot={() =>
                      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                    }
                  />
                  <SceneTakeList page={page} />
                </ToolSection>

                <ToolSection
                  data-testid="scene-move"
                  title="Make it move"
                  description="From the kept take: animate it, copy moves from a video, or direct the moves on the 3D body."
                >
                  {kept ? (
                    <div className="mb-3">
                      <SceneKeptPreview
                        take={kept}
                        views={views}
                        scene={page.active}
                        scenes={page.castScenes}
                      />
                    </div>
                  ) : (
                    <p
                      className="type-caption mb-2 text-[var(--text-muted)]"
                      data-testid="scene-move-needs-keep"
                    >
                      Keep a take (★ under Takes) — Make it move starts from it.
                    </p>
                  )}
                  {/* Animate is in the action bar below (one Animate on the page). */}
                  <ToolActionRow>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!kept || renderOffline || mediaBusy}
                      data-testid="scene-copy-moves"
                      title="Film yourself (or pick a video): the kept take's person does the same moves."
                      onClick={() => {
                        views.openMove('moves');
                      }}
                    >
                      Copy moves…
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!kept || renderOffline || mediaBusy}
                      data-testid="scene-director"
                      title="Pose a few beats on the 3D body (or pick ready-made moves): the kept take's person acts them out."
                      onClick={() => {
                        views.openMove('director');
                      }}
                    >
                      Direct a move…
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!kept?.clipUrl || rendering || page.continuing}
                      loading={page.continuing}
                      loadingLabel="Reading its last frame"
                      data-testid="scene-continue"
                      title={
                        kept?.clipUrl
                          ? "A new shot that starts where this clip ends: its last frame becomes the new shot's kept take, with the same people, outfit and place — write what happens next and Animate it."
                          : 'Animate the kept take first — the new shot starts where its clip ends.'
                      }
                      onClick={() => {
                        void page
                          .continueScene()
                          .then(error => {
                            if (error) page.setNote(error);
                          })
                          .catch(error =>
                            page.setNote(
                              error instanceof Error
                                ? error.message
                                : 'Could not continue the shot.'
                            )
                          );
                      }}
                    >
                      Continue shot
                    </Button>
                    <ButtonLink
                      href="/cut?from=scenes"
                      size="sm"
                      variant="ghost"
                      data-testid="scene-open-cut"
                    >
                      Cut →
                    </ButtonLink>
                  </ToolActionRow>
                  {chainBefore ? (
                    <div className="mt-2 space-y-1" data-testid="scene-continuous-take">
                      <label className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          className="mt-0.5 accent-[var(--accent)]"
                          checked={active.continuousTake === true}
                          disabled={rendering}
                          data-testid="scene-continuous-take-toggle"
                          onChange={event =>
                            page.setContinuousTake(active.id, event.target.checked)
                          }
                        />
                        <span>
                          Continuous take from {chainBefore.name.split(' ')[0]}
                          <span className="type-caption block text-[var(--text-muted)]">
                            Its clip starts on the last frame of {chainBefore.name}’s clip and ends
                            on this still — one unbroken moment across the cut. Off: it starts from
                            its own still.
                          </span>
                        </span>
                      </label>
                      {chainStale ? (
                        <p
                          className="type-caption text-[var(--tint-warning-text)]"
                          data-testid="scene-continuous-take-stale"
                        >
                          {chainBefore.name.split(' ')[0]}’s clip has changed since this one was
                          animated — Animate it again so it starts where that clip ends.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {views.moveNote ? (
                    <p
                      className="type-caption mt-2 text-[var(--text-muted)]"
                      data-testid="scene-move-note"
                    >
                      {views.moveNote}
                    </p>
                  ) : null}
                </ToolSection>
              </div>
            </div>
            {/*
              One place for the next step (it was four: Another take over the takes, Redo · same
              seed under the form, Animate further down, Send to Day under the takes), kept in view.
            */}
            <div
              className="ui-sticky-surface sticky bottom-[calc(var(--bottom-dock-height,0px)+0.5rem)] z-20 mt-4 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] px-3 py-2 shadow-lg"
              data-sticky-bottom
              data-testid="scene-action-bar"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p
                  className="type-caption min-w-0 text-[var(--text-secondary)]"
                  data-testid="scene-action-status"
                >
                  {active.name} · {takeCount} take{takeCount === 1 ? '' : 's'}
                  {kept ? ' · one kept' : takeCount ? ' · none kept yet (K)' : ''}
                </p>
                <ToolActionRow className="w-full min-w-0 sm:w-auto">
                  <Button
                    size="sm"
                    variant={solid('take')}
                    disabled={busy || queueBlocked || inFlight}
                    data-testid="scene-queue-take"
                    title="Render this shot (the Short's still engine, its checks and finishes)"
                    onClick={() => void queueSlot(slot, { byPlayer: true })}
                  >
                    {rendering
                      ? 'Rendering…'
                      : inFlight
                        ? 'Checking…'
                        : takeCount > 0
                          ? 'Another take'
                          : 'Queue a take'}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || queueBlocked || inFlight || takeCount === 0}
                    data-testid="scene-bar-redo"
                    title="The same seed again — after changing the beat or the outfit, only your change moves"
                    onClick={() => void vm.redoSlotSameSeed(slot.id)}
                  >
                    Redo · same seed
                  </Button>
                  <Button
                    size="sm"
                    variant={solid('animate')}
                    disabled={!kept || busy || renderOffline || mediaBusy}
                    // The page's one Animate (the section's copy is gone): the id the phone's
                    // Animate and the specs use.
                    data-testid="scene-animate"
                    title={kept ? 'Animate the kept take' : 'Keep a take first (K)'}
                    onClick={() => views.openMove('animate')}
                  >
                    Animate
                  </Button>
                  {nextShot ? (
                    <Button
                      size="sm"
                      variant={solid('next-shot')}
                      disabled={rendering}
                      data-testid="scene-next-shot"
                      title={`Open the next shot: ${nextShot.name} (])`}
                      onClick={() => openScene(nextShot.id)}
                    >
                      Next shot
                    </Button>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2" data-testid="scene-send-day">
                    <SelectInput
                      value={sendSlotId}
                      aria-label="Short moment"
                      className="!w-auto"
                      data-testid="scene-send-day-slot"
                      onFocus={refreshDaySlots}
                      onPointerDown={refreshDaySlots}
                      onChange={event => setSendSlotId(event.target.value as DaySlotId)}
                    >
                      <option value="">Send to a Short moment…</option>
                      {daySlots.map(entry => (
                        <option key={entry.id} value={entry.id}>
                          {entry.label}
                          {entry.sceneHints?.trim()
                            ? ` — ${entry.sceneHints.trim().slice(0, 40)}`
                            : ''}
                        </option>
                      ))}
                    </SelectInput>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!sendSlotId}
                      data-testid="scene-send-day-go"
                      title="The shot goes on that Short moment; its kept take becomes the moment's still (the old one stays as the previous take)"
                      onClick={() => {
                        if (sendSlotId) sendToDay(sendSlotId);
                      }}
                    >
                      Send
                    </Button>
                  </div>
                  <ButtonLink
                    href="/cut?from=scenes"
                    size="sm"
                    variant={mainAction === 'cut' ? 'primary' : 'ghost'}
                    data-testid="scene-bar-cut"
                  >
                    Cut →
                  </ButtonLink>
                </ToolActionRow>
              </div>
            </div>
          </>
        ) : null}
        {/* The run lives on Script (Script brief item 6): here, the open shot's place in it. */}
        {checksLink.waitingNotReady ? (
          <p
            className="type-caption text-[var(--text-secondary)]"
            role="status"
            data-testid="scene-checks-link-waiting"
          >
            Open a shot first: {bestEngineSwitchPath()} opens on it.
          </p>
        ) : null}
        <ShotRunPart vm={vm} page={page} runner={runner} />
        <ToolSection data-testid="scene-script-link" className="!py-3 sm:!py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="type-caption text-[var(--text-muted)]">
              {page.scenes.some(entry => entry.fromScript)
                ? 'Scripts, their shots and the places are on Script.'
                : 'Write or import a script, plan its shots and render them all as a run.'}
            </p>
            <ButtonLink
              // Back to the script this Scene came from, open.
              href={`/script?${new URLSearchParams({
                ...(character ? { character: character.id } : {}),
                ...(active?.fromScript ? { script: active.fromScript.scriptId } : {}),
              }).toString()}`}
              size="sm"
              variant="secondary"
              data-testid="scene-open-script"
            >
              Script →
            </ButtonLink>
          </div>
        </ToolSection>
        {note ? (
          <p
            className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
            data-testid="scene-note"
            role="status"
          >
            {note}
          </p>
        ) : null}
        {error ? <FieldError>{error}</FieldError> : null}
      </ToolLayout>
      {views.sheets}
    </>
  );
}
