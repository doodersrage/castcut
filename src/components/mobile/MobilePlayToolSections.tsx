'use client';

import { useRenderBackend } from '@/lib/engine/render-backend-status';
import StoryOwnScene from '@/components/roleplay/StoryOwnScene';
import { storyMainAction, storyRenderBusy } from '@/lib/play/story-main-action';
import { StoryBeatEditProvider } from '@/components/roleplay/StoryBeatEditContext';
import StoryScenePoseFigure from '@/components/roleplay/StoryScenePoseFigure';
import StoryStartOverDialog from '@/components/roleplay/StoryStartOverDialog';
import { storyBeatAwaitsRewrite } from '@/hooks/roleplay/story-beat-edit';
import { useStoryScenePoses } from '@/hooks/roleplay/useStoryScenePoses';
import { useStoryStartOver } from '@/hooks/roleplay/useStoryStartOver';
import { RoleplayCastToneSettingSection } from '@/components/roleplay/sections/RoleplayCastToneSettingSection';
import { useNsfwGeneratorStatus } from '@/hooks/useNsfwGeneratorEnabled';
import { roleplayMoodSummary } from '@/lib/story/roleplay';
import TaskRequirementsCard from '@/components/TaskRequirementsCardLazy';
import CutProblemsDialog from '@/components/CutProblemsDialog';
import Link from 'next/link';
import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  StoryOptionsPanel,
  StoryOptionsToggle,
  useStoryOptionsId,
} from '@/components/roleplay/StoryOptions';
import { storyPanelItems } from '@/lib/play/story-panel';
import RoleplayStoryReel from '@/components/RoleplayStoryReel';
import RoleplayWardrobeSection from '@/components/roleplay/RoleplayWardrobeSection';
import StoryPlayPhaseStrip from '@/components/roleplay/StoryPlayPhaseStrip';
import StoryStatusStrip from '@/components/roleplay/StoryStatusStrip';
import PlaySoftAdvanceBanner from '@/components/PlaySoftAdvanceBanner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { ChipButton, FieldError, TextInput } from '@/components/ui/Field';
import { usePlaySoftAdvance } from '@/hooks/usePlaySoftAdvance';
import type { useMobilePlayToolOrchestration } from '@/hooks/useMobilePlayToolOrchestration';
import { useDayStoryOpening } from '@/hooks/useDayStoryOpening';
import { DAY_INTIMATE_MIX_OPTIONS, normalizeDayIntimateMix } from '@/lib/day/planner';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';
import { deriveStoryPhase } from '@/lib/play/step-machine';
import {
  applyRoleplayCharacterName,
  countRoleplayCompletedClips,
  countRoleplayCompletedStills,
  isRoleplayAdultContent,
  MAX_ROLEPLAY_CHARACTER_NAME,
  roleplayQueueBlockReason,
  storySessionStatusLine,
} from '@/lib/story/roleplay';
import { roleplayPatchFromPlate, toMobileStudioHref } from '@/lib/app/mobile-studio';
import StoryRetryFlagged from '@/components/roleplay/StoryRetryFlagged';
import {
  getCharacter,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
} from '@/lib/character/os';
import { roleplayUndoSceneQuestion, type RoleplayStoryBeat } from '@/lib/story/roleplay';
import { remixDayFilmHref } from '@/lib/play/starter';
import { resolveQueueFailureGuideLabel } from '@/lib/queue/failure-playbook';
import {
  DEFAULT_MOBILE_STUDIO_TOOL_CACHE,
  loadToolSettings,
  saveToolSettings,
} from '@/lib/settings/cache';
import { confirmAction } from '@/components/ui/ConfirmDialog';

type ViewModel = ReturnType<typeof useMobilePlayToolOrchestration>;
type Props = ViewModel & { description: string };

export default function MobilePlayToolSections({ description: _description, ...vm }: Props) {
  const {
    shared,
    toolSettings,
    updateToolSettings,
    plates,
    activePlate,
    scenes,
    setScenes,
    error,
    bioLoading,
    playingId,
    isolating,
    playAs,
    isolateSubject,
    bio,
    story,
    storyRef,
    storyProgress,
    beatOutput,
    autoQueue,
    content,
    tone,
    assemblingFilm,
    filmStatus,
    filmNeedsCast,
    filmCharacterId,
    firstCutCelebrate,
    clearFirstCutCelebrate,
    cutProblems,
    resolveCutProblems,
    saveFilmToCast,
    shareLastCut,
    filmError,
    filmGuideHref,
    hasReferenceImage,
    playScene,
    rollScenes,
    scenesLoading,
    scenesNote,
    animateAllReady,
    queueBeat,
    beatEdit,
    writeBio,
    selectStillTake,
    fixAreaTargetForBeat,
    setBeatPose,
    selectClipTake,
    animateBeat,
    addStoryCloseUps,
    closeUpsBeatId,
    retryClip,
    extendBeat,
    plateUrl,
    autoIsolateAttemptedRef,
    setActivePlate,
    wardrobe,
    setError,
  } = vm;

  const { softAdvance, cancelSoftAdvance } = usePlaySoftAdvance({ mobile: true });
  // As desk Story: the reel as it is now (a still that just finished is not put back).
  const undoLastScene = async () => {
    const last = storyRef.current[storyRef.current.length - 1];
    if (!last || !(await confirmAction(roleplayUndoSceneQuestion(last.title)))) {
      return;
    }
    const current = storyRef.current;
    if (current.length === 0) return;
    updateToolSettings({ story: current.slice(0, -1) });
    setScenes([]);
  };
  const { ready: adultGateReady } = useNsfwGeneratorStatus();
  // The active Cast lead (as desktop Story does). filmCharacterId is only set once a film is
  // cut, so gating on it alone told every phone player "Story needs a Cast lead" until then.
  const activeCastId = shared.activeCharacterId?.trim() || '';
  const dayOpening = useDayStoryOpening({ story, castId: activeCastId, updateToolSettings });
  // Follow the Cast list: it can load a moment after this page, and read once the page stayed
  // on "No Cast lead" with Roll disabled until something else re-rendered it.
  const castRoster = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const castId =
    filmCharacterId?.trim() ||
    (activeCastId && castRoster.length > 0 ? getCharacter(activeCastId)?.id || '' : '');
  // Asked in the page, as on desk: keep the bible, or have a new one written for this lead.
  const startOver = useStoryStartOver({
    clearStory: () => {
      updateToolSettings({ story: [], rejectedScenes: [] });
      setScenes([]);
    },
    clearScenes: () => setScenes([]),
    writeBio,
    leadName:
      toolSettings.characterName?.trim() || (castId ? getCharacter(castId)?.name?.trim() : ''),
  });
  const startStoryOver = startOver.ask;
  // "Retry flagged" / "Retry them first": a scene whose text was edited has no still prompt to
  // retry with — its fresh take is the scene written again (as desk Story).
  const retryStill = (beat: RoleplayStoryBeat) =>
    storyBeatAwaitsRewrite(beat) ? beatEdit.rewriteBeat(beat) : queueBeat(beat, { retry: true });
  // The figure on each scene card: the pose its still would be drawn in (as desk Story).
  const scenePoses = useStoryScenePoses({
    scenes,
    story,
    model: shared.model,
    poseGuideStyle: shared.poseGuideStyle,
    adult: isRoleplayAdultContent(content),
    solo: toolSettings.intimateMix === 'solo',
    enabled: playAs === 'photo',
  });
  const castBibleHref = castId ? `/characters/${encodeURIComponent(castId)}` : '/characters';
  const busy =
    bioLoading ||
    Boolean(playingId) ||
    isolating ||
    assemblingFilm ||
    wardrobe.garmentUploading ||
    scenesLoading ||
    // One scene is written at a time: picking a card mid-rewrite would save over its result.
    Boolean(beatEdit.rewritingKey);
  const adultEnabled = useNsfwGeneratorEnabled();
  const renderOffline = useRenderBackend().state === 'offline';
  const completedShotCount = useMemo(() => countRoleplayCompletedStills(story), [story]);
  const completedClipCount = useMemo(() => countRoleplayCompletedClips(story), [story]);
  const storyPhase = useMemo(
    () =>
      deriveStoryPhase({
        completedStills: completedShotCount,
        completedClips: completedClipCount,
        beatCount: story.length,
      }),
    [completedClipCount, completedShotCount, story.length]
  );
  // The one solid button (owner's item 4), picked as on the desk (story-main-action.ts).
  const mainAction = storyMainAction({
    hasCast: Boolean(castId),
    phase: storyProgress.phase,
    busy: busy || storyRenderBusy(story),
    dayOpening: story.length === 0 && Boolean(dayOpening),
    firstCut: Boolean(firstCutCelebrate),
  });
  const showAnimateCoach =
    completedShotCount > 0 &&
    completedClipCount < completedShotCount &&
    !firstCutCelebrate &&
    !assemblingFilm;
  const queueBlockReason = useMemo(
    () =>
      roleplayQueueBlockReason({
        hasCharacter: Boolean(castId),
        hasBio: Boolean(bio),
        playAsPhoto: playAs === 'photo',
        hasPlate: hasReferenceImage,
        isolateSubject,
        isolatePending:
          isolateSubject && hasReferenceImage && toolSettings.referenceIsolated !== true,
      }),
    [bio, castId, hasReferenceImage, isolateSubject, playAs, toolSettings.referenceIsolated]
  );
  const storyStatusLine = storySessionStatusLine({
    hasCharacter: Boolean(castId),
    characterName: bio?.name,
    hasPlate: hasReferenceImage,
    hasWardrobe: Boolean(
      toolSettings.wardrobeId?.trim() || toolSettings.customGarmentImageUrl?.trim()
    ),
    completedStills: completedShotCount,
    completedClips: completedClipCount,
    beatTotal: story.length,
  });
  const intimateMix = normalizeDayIntimateMix(toolSettings.intimateMix);
  const showIntimateMix = adultEnabled && isRoleplayAdultContent(content);
  // The slim panel, as on desk (owner's UI brief, 2026-12-11): lib/play/story-panel.ts.
  const panel = storyPanelItems({
    surface: 'phone',
    phase: storyProgress.phase,
    sceneCount: story.length,
    canWriteIn: Boolean(bio) && !queueBlockReason,
  });
  const pinned = new Set(panel.pinned);
  const optionItems = new Set(panel.options);
  const [optionsOpen, setOptionsOpen] = useState(false);
  // Once the ending is picked, the options open by themselves: what is left to do is there
  // (Download, Save poster, Start the story over). Set when the story reaches its end, so a
  // close after that holds.
  const storyEnded = storyProgress.phase === 'complete';
  const [endSeen, setEndSeen] = useState(false);
  if (endSeen !== storyEnded) {
    setEndSeen(storyEnded);
    if (storyEnded) setOptionsOpen(true);
  }
  const optionsId = useStoryOptionsId();

  // The story so far (newest scene large) — near the top once there is one.
  const storyStage = (
    <>
      <StoryRetryFlagged story={story} busy={busy} fullWidth onRetry={retryStill} />

      <StoryBeatEditProvider value={beatEdit}>
        <RoleplayStoryReel
          story={story}
          busy={busy}
          bioPresent={Boolean(bio)}
          scenesLoading={scenesLoading}
          castBibleHref={castBibleHref}
          onQueue={beat => void queueBeat(beat)}
          onRetry={beat => void queueBeat(beat, { retry: true })}
          onRetryClip={retryClip}
          onAnimate={animateBeat}
          onCloseUps={addStoryCloseUps}
          closeUpsBeatId={closeUpsBeatId}
          onExtend={extendBeat}
          onSelectTake={selectStillTake}
          onPoseChange={setBeatPose}
          onSelectClipTake={selectClipTake}
          onRollScenes={() => void rollScenes()}
          dayOpening={dayOpening}
          fixAreaFor={fixAreaTargetForBeat}
          layout="stage"
          mainAction={mainAction}
        />
      </StoryBeatEditProvider>
    </>
  );

  return (
    <div className="space-y-4" data-testid="mobile-play">
      <CutProblemsDialog
        problems={cutProblems}
        onResolve={action => void resolveCutProblems(action, retryStill)}
      />
      <StoryStartOverDialog
        open={startOver.open}
        sceneCount={story.length}
        leadName={bio?.name}
        onResolve={startOver.resolve}
      />
      <div className="space-y-1">
        <h1 className="type-display text-2xl tracking-tight">Story</h1>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          What happens next to your Cast, scene by scene.
        </p>
      </div>

      <PlaySoftAdvanceBanner
        key={softAdvance?.nonce ?? 'idle'}
        target={softAdvance}
        onCancel={cancelSoftAdvance}
      />

      {!firstCutCelebrate ? (
        <div className="space-y-2">
          <StoryPlayPhaseStrip
            activePhase={storyPhase}
            completedStills={completedShotCount}
            completedClips={completedClipCount}
            beatTotal={story.length}
          />
          <StoryStatusStrip statusLine={storyStatusLine} queueBlockReason={queueBlockReason} />
        </div>
      ) : null}

      {!castId ? (
        <div
          className="rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center"
          data-testid="story-needs-cast"
        >
          <p className="text-sm text-[var(--text-muted)]">
            Story needs a Cast lead — create one on Film first.
          </p>
          <Link href="/m/film" className="ui-btn-primary mt-3 inline-flex justify-center">
            Open Film
          </Link>
        </div>
      ) : null}

      {castId && plateUrl ? (
        <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 p-2">
          <div className="h-16 w-16 overflow-hidden rounded-xl bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={plateUrl} alt="" className="h-full w-full object-contain" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {bio?.name || activePlate?.name || 'Plate'}
            </p>
            <p className="type-caption text-[var(--text-muted)]">
              {playAs === 'photo' ? 'From photo' : 'From bio'}
              {toolSettings.referenceIsolated === true
                ? ' · isolated'
                : isolating
                  ? ' · isolating…'
                  : isolateSubject
                    ? ' · isolate on'
                    : ''}
            </p>
          </div>
        </div>
      ) : castId ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center">
          <p className="text-sm text-[var(--text-muted)]">No look plate yet — set one on Cast.</p>
          <Link
            href={`/characters/${encodeURIComponent(castId)}`}
            className="ui-btn-secondary mt-3 inline-flex justify-center"
          >
            Open Cast
          </Link>
        </div>
      ) : null}

      {castId ? (
        <>
          <TaskRequirementsCard
            task="This Story"
            testId="story-task-requirements"
            input={{ model: shared.model, adult: content === 'explicit' }}
          />
          <RoleplayWardrobeSection
            busy={busy}
            toolSettings={toolSettings}
            onUpdateToolSettings={updateToolSettings}
            onError={message => setError(message)}
            wardrobe={wardrobe}
          />
          {story.length > 0 ? storyStage : null}
        </>
      ) : null}

      {plates.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {plates.map(plate => (
            <button
              key={plate.id}
              type="button"
              onClick={() => {
                autoIsolateAttemptedRef.current = false;
                updateToolSettings(roleplayPatchFromPlate(plate));
                setActivePlate(plate);
                const mobile = loadToolSettings('mobileStudio', DEFAULT_MOBILE_STUDIO_TOOL_CACHE);
                saveToolSettings('mobileStudio', {
                  ...mobile,
                  activePlateId: plate.id,
                });
              }}
              className={[
                'h-12 w-12 shrink-0 overflow-hidden rounded-lg border bg-white',
                plate.id === activePlate?.id
                  ? 'border-[var(--accent-border)] ring-2 ring-[var(--accent-ring)]'
                  : 'border-[var(--border-subtle)]',
              ].join(' ')}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={plate.isolated ? plate.isolatedUrl : plate.originalUrl}
                alt={plate.name}
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      ) : null}

      {/* A Cast lead names the story; the field is for a story without one. */}
      {!castId ? (
        <label className="block space-y-1.5 text-sm">
          <span className="type-caption text-[var(--text-muted)]">Character name</span>
          <TextInput
            name="roleplay-character-lock"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={toolSettings.characterName ?? ''}
            disabled={bioLoading}
            maxLength={MAX_ROLEPLAY_CHARACTER_NAME}
            placeholder="Optional — leave blank to invent one"
            onChange={event => {
              const characterName = event.target.value;
              updateToolSettings({
                characterName,
                bio: bio ? applyRoleplayCharacterName(bio, characterName) : bio,
              });
            }}
          />
        </label>
      ) : null}

      <ButtonLink
        href={castBibleHref}
        variant="secondary"
        className="w-full justify-center"
        data-testid="mobile-story-edit-cast-bible"
      >
        {bio ? 'Edit bible on Cast' : 'Set bible on Cast'}
      </ButtonLink>

      {bio ? (
        <p className="text-xs text-[var(--text-muted)]">
          Continuing as {bio.name} — rewrite or clear the bible on Cast.
        </p>
      ) : null}

      {/* The slim panel, as on desk (lib/play/story-panel.ts): progress, the roll, the write-in
          box and Undo; the rest behind Story options. */}
      <div className="space-y-2" data-testid="story-beat-picker">
        <p className="type-caption text-[var(--text-muted)]">{storyProgress.heading}</p>
        <p className="text-xs text-[var(--text-muted)]">{storyProgress.hint}</p>
        {pinned.has('roll') ? (
          <Button
            variant={mainAction === 'roll-scenes' ? 'primary' : 'secondary'}
            loading={scenesLoading}
            loadingLabel="Rolling scenes"
            disabled={Boolean(queueBlockReason) || busy}
            data-testid="story-roll-scenes"
            onClick={() => void rollScenes()}
            className="w-full justify-center"
          >
            {scenes.length > 0 ? storyProgress.rerollLabel : storyProgress.rollLabel}
          </Button>
        ) : null}
        {queueBlockReason ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            data-testid="story-queue-block-reason"
          >
            {queueBlockReason}
          </p>
        ) : null}
        {scenes.length > 0 && scenesNote && storyProgress.phase !== 'complete' ? (
          <p className="type-caption ui-status-warning" data-testid="story-roll-fallback">
            {scenesNote}
          </p>
        ) : null}
        {scenes.length > 0 && storyProgress.phase !== 'complete' ? (
          <div className="grid gap-2">
            {scenes.map(scene => (
              <Button
                variant="outline"
                key={scene.id}
                type="button"
                disabled={playingId !== null || busy}
                onClick={() => void playScene(scene)}
                data-testid="story-scene-card"
                className="flex items-start gap-3 rounded-2xl border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 px-3 py-3 text-left text-inherit transition hover:border-[var(--accent-border)] disabled:opacity-50"
              >
                <span className="block min-w-0 flex-1">
                  <span className="block text-sm font-medium">{scene.title}</span>
                  <span className="mt-1 block text-xs text-[var(--text-muted)]">{scene.blurb}</span>
                  {playingId === scene.id ? (
                    <span className="mt-1 block type-caption text-[var(--accent-text)]">
                      {beatOutput === 'clip' && autoQueue ? 'Writing clip…' : 'Writing still…'}
                    </span>
                  ) : null}
                </span>
                {/* At the side, in a fixed box: the text keeps its width and the card its
                    height whether or not it has a figure. */}
                <StoryScenePoseFigure pose={scenePoses.get(scene.id)} />
              </Button>
            ))}
          </div>
        ) : null}
        {pinned.has('write-in') ? (
          <StoryOwnScene
            disabled={playingId !== null || busy}
            ending={storyProgress.phase === 'finale'}
            onPlay={scene => void playScene(scene)}
          />
        ) : null}
        <div className={pinned.has('undo') ? 'grid grid-cols-2 gap-2' : 'grid gap-2'}>
          {pinned.has('undo') ? (
            <Button
              variant="ghost"
              disabled={busy}
              data-testid="story-undo-scene"
              onClick={undoLastScene}
              className="justify-center"
            >
              Undo last scene
            </Button>
          ) : null}
          {panel.options.length > 0 ? (
            <StoryOptionsToggle
              open={optionsOpen}
              onOpenChange={setOptionsOpen}
              controlsId={optionsId}
              fullWidth
            />
          ) : null}
        </div>
        <StoryOptionsPanel id={optionsId} open={optionsOpen} onOpenChange={setOptionsOpen}>
          {optionItems.has('scene-output') ? (
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="Each new scene makes"
              data-testid="story-scene-output"
            >
              <span className="type-caption text-[var(--text-muted)]">Each scene makes</span>
              <ChipButton
                active={beatOutput === 'still'}
                disabled={bioLoading}
                onClick={() => updateToolSettings({ beatOutput: 'still' })}
              >
                Stills
              </ChipButton>
              <ChipButton
                active={beatOutput === 'clip'}
                disabled={bioLoading}
                onClick={() => updateToolSettings({ beatOutput: 'clip' })}
                data-testid="mobile-play-beat-clip"
              >
                Clips (auto)
              </ChipButton>
            </div>
          ) : null}
          {optionItems.has('settings') && castId ? (
            <details
              className="rounded-2xl border border-[var(--border-subtle)] px-4 py-3"
              data-testid="mobile-story-settings"
            >
              <summary className="flex min-h-8 cursor-pointer items-center text-sm text-[var(--text-secondary)]">
                Story settings ·{' '}
                {roleplayMoodSummary(tone, content, toolSettings.setting, toolSettings.allowGore)}
              </summary>
              <div className="mt-3 space-y-3">
                <RoleplayCastToneSettingSection
                  busy={busy}
                  playAs={playAs}
                  tone={tone}
                  content={content}
                  adultEnabled={adultEnabled}
                  adultGateReady={adultGateReady}
                  toolSettings={toolSettings}
                  onUpdateToolSettings={updateToolSettings}
                />
                {story.length > 0 ? (
                  <p
                    className="type-caption text-[var(--text-muted)]"
                    data-testid="mobile-story-settings-midway"
                  >
                    Changes apply from the next scene — the {story.length} scene
                    {story.length === 1 ? '' : 's'} so far stay as they are. To use them from the
                    first scene, start the story over (below).
                  </p>
                ) : null}
              </div>
            </details>
          ) : null}
          {optionItems.has('settings') && showIntimateMix ? (
            <div className="space-y-2" data-testid="story-intimate-mix">
              <p className="type-caption text-[var(--text-muted)]">Intimate mix</p>
              <div className="flex flex-wrap gap-2">
                {DAY_INTIMATE_MIX_OPTIONS.map(option => (
                  <ChipButton
                    key={option.id}
                    active={intimateMix === option.id}
                    disabled={busy}
                    data-testid={`story-intimate-mix-${option.id}`}
                    title={option.hint}
                    onClick={() =>
                      updateToolSettings({ intimateMix: normalizeDayIntimateMix(option.id) })
                    }
                  >
                    {option.label}
                  </ChipButton>
                ))}
              </div>
            </div>
          ) : null}
          {optionItems.has('start-over') ? (
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-3">
              <Button
                variant="danger-text"
                disabled={busy}
                data-testid="story-start-over"
                onClick={startStoryOver}
              >
                Start the story over…
              </Button>
              <p className="type-caption text-[var(--text-muted)]">
                Asks first. Clears the {story.length} scene{story.length === 1 ? '' : 's'} from the
                reel.
              </p>
            </div>
          ) : null}
        </StoryOptionsPanel>
      </div>

      {story.length === 0 ? storyStage : null}

      <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/30 p-3">
        <p className="type-caption text-[var(--text-muted)]">Film</p>
        {/* Animate sits in the film card: a separate "Next · Animate → Cut" card above made two
            stops for one finish (UI review 2026-10-15). */}
        {showAnimateCoach ? (
          <div className="space-y-2" data-testid="story-animate">
            <p className="text-xs text-[var(--text-muted)]">
              Stills are ready — animate them, then cut.
            </p>
            <Button
              variant="secondary"
              disabled={busy || renderOffline}
              data-testid="story-animate-all"
              onClick={() => void animateAllReady()}
              className="w-full justify-center"
            >
              Animate all ready stills
            </Button>
          </div>
        ) : null}
        {firstCutCelebrate ? (
          <div
            className="rounded-2xl border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-3 py-3"
            data-testid="story-first-cut-celebrate"
          >
            <p className="type-overline text-[var(--tint-success-text)]">First film</p>
            <p className="type-heading mt-1 text-[var(--text-primary)]">You cut your first reel</p>
            <p className="type-caption mt-1 text-[var(--text-muted)]">
              {filmNeedsCast
                ? 'Save the cut to Cast first — then tap Watch on Cast.'
                : 'Tap Watch on Cast when you are ready — or share / cut another Story reel.'}
            </p>
            <div className="mt-3 grid gap-2">
              {filmNeedsCast ? (
                <Button
                  variant={mainAction === 'first-cut' ? 'primary' : 'secondary'}
                  className="w-full justify-center"
                  disabled={bioLoading || assemblingFilm}
                  onClick={saveFilmToCast}
                  data-testid="story-save-film-cast"
                >
                  Save film to Cast
                </Button>
              ) : null}
              {filmCharacterId && !filmNeedsCast ? (
                <Link
                  href={toMobileStudioHref(
                    `/characters/${encodeURIComponent(filmCharacterId)}?media=films`
                  )}
                  className={`${mainAction === 'first-cut' ? 'ui-btn-primary' : 'ui-btn-secondary'} w-full justify-center text-center text-sm`}
                  data-testid="story-first-cut-watch"
                  onClick={() => {
                    clearFirstCutCelebrate();
                  }}
                >
                  Watch on Cast
                </Link>
              ) : null}
              <Button
                variant="secondary"
                className="w-full justify-center"
                data-testid="story-first-cut-share"
                onClick={() => void shareLastCut()}
              >
                Share cut
              </Button>
              {filmCharacterId ? (
                <Link
                  href={toMobileStudioHref(remixDayFilmHref(filmCharacterId))}
                  className="ui-btn-secondary w-full justify-center text-center text-sm"
                  data-testid="story-first-cut-remix"
                  onClick={() => {
                    clearFirstCutCelebrate();
                  }}
                >
                  Same look, new short
                </Link>
              ) : null}
            </div>
          </div>
        ) : null}
        {/* Cut is the film's own step: options, preview, shot list and the cut live there. */}
        {!firstCutCelebrate ? (
          <ButtonLink
            href="/m/cut?from=story"
            variant={mainAction === 'open-cut' ? 'primary' : 'secondary'}
            className="w-full justify-center"
            data-testid="mobile-play-cut"
          >
            Open Cut →
          </ButtonLink>
        ) : null}
        {filmStatus && !assemblingFilm && !firstCutCelebrate ? (
          <Button
            variant="secondary"
            disabled={bioLoading}
            onClick={() => void shareLastCut()}
            className="w-full justify-center"
            data-testid="roleplay-share-cut"
          >
            Share cut
          </Button>
        ) : null}
        {/* Only once there is a cut to save — a greyed button sat under every empty Story. */}
        {!firstCutCelebrate && (filmNeedsCast || filmStatus) ? (
          <Button
            variant="secondary"
            disabled={bioLoading || assemblingFilm}
            onClick={saveFilmToCast}
            className="w-full justify-center"
            data-testid="roleplay-save-film-cast"
          >
            Save to Cast
          </Button>
        ) : null}
        {filmCharacterId && filmStatus && !assemblingFilm && !firstCutCelebrate ? (
          <Link
            href={toMobileStudioHref(
              `/characters/${encodeURIComponent(filmCharacterId)}?media=films`
            )}
            className="ui-btn-ghost w-full justify-center text-center text-sm"
            data-testid="roleplay-open-cast-film"
          >
            Open on Cast
          </Link>
        ) : null}
        {filmCharacterId && filmStatus && !assemblingFilm && !firstCutCelebrate ? (
          <Link
            href={toMobileStudioHref(
              `/gallery?character=${encodeURIComponent(filmCharacterId)}&derivedKind=film`
            )}
            className="ui-btn-ghost w-full justify-center text-center text-sm"
            data-testid="roleplay-open-gallery"
          >
            Open in Gallery
          </Link>
        ) : null}
        {filmCharacterId && filmStatus && !assemblingFilm && !firstCutCelebrate ? (
          <Link
            href={toMobileStudioHref(remixDayFilmHref(filmCharacterId))}
            className="ui-btn-secondary w-full justify-center text-center text-sm"
            data-testid="roleplay-remix-day"
          >
            Same look, new short
          </Link>
        ) : null}
        {filmStatus ? <p className="type-caption text-[var(--text-muted)]">{filmStatus}</p> : null}
      </div>

      {/* Day, Outfit and the desk view are in the dock and header — no second set of links here. */}

      {error || filmError ? (
        <div className="space-y-2">
          <FieldError>{error || filmError}</FieldError>
          {filmError && filmGuideHref ? (
            <ButtonLink
              href={filmGuideHref}
              size="sm"
              variant="ghost"
              data-testid="film-failure-playbook-link"
            >
              {resolveQueueFailureGuideLabel(filmGuideHref)}
            </ButtonLink>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
