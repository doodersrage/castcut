'use client';

import { continueDayAsStoryHref } from '@/lib/day/story-seed';
import ActionMenu, { ACTION_MENU_ITEM_CLASS } from '@/components/ui/ActionMenu';
import Link from 'next/link';
import { MainButton, NavLink, StepButton } from '@/components/ui/clickables';
import { ToolActionRow, ToolSection } from '@/components/ui/ToolPageShell';
import { isDayAdultMood } from '@/lib/day/planner';
import FilmWatchPlayer from '@/components/FilmWatchPlayer';
import TaskRequirementsCard from '@/components/TaskRequirementsCardLazy';
import DayRemixMenu from '@/components/day-planner/DayRemixMenu';
import DaySeriesPanel from '@/components/day-planner/DaySeriesPanel';

import type { DayPlannerSectionsState } from '@/components/day-planner/useDayPlannerSectionsState';
/**
 * Short's reel: the stills and clips in order, the film's actions and the season (split out of
 * DayPlannerToolSections.tsx; no behaviour change).
 */
export function DayReelSection({ s }: { s: DayPlannerSectionsState }) {
  const {
    assemblingFilm,
    busy,
    character,
    completedShotCount,
    cutHref,
    dayMood,
    filmNeedsCast,
    filmStatus,
    firstCutCelebrate,
    galleryFilmHref,
    intimateEnabled,
    mainAction,
    openProgressLightbox,
    posterBusy,
    remixNewOutfitDay,
    remixSameLookDay,
    remixThemeDay,
    sampleShots,
    sampleWatch,
    saveFilmPoster,
    saveFilmToCast,
    season,
    seasonStatus,
    seasonStitching,
    setAnimateFilesMissing,
    setSampleWatch,
    shareLastCut,
    showReelCut,
    showSampleEscape,
    startNewSeason,
    startTomorrow,
    stitchSeason,
    watchPlaylist,
    writingTomorrow,
  } = s;
  return (
    <>
      <ToolSection
        title="Reel"
        description="Stills and clips land here as you Queue — watch them in order."
        data-testid="day-reel"
      >
        <TaskRequirementsCard
          task="Animate"
          testId="day-animate-requirements"
          onMissingChange={setAnimateFilesMissing}
          input={{ animate: true, adult: isDayAdultMood(dayMood) && intimateEnabled }}
        />
        <FilmWatchPlayer
          compact
          watchVariant="secondary"
          shots={sampleWatch ? sampleShots : watchPlaylist}
          onOpenShot={sampleWatch ? undefined : shot => shot.key && openProgressLightbox(shot.key)}
          emptyLabel="Render the short — its shots fill in here, in order."
        />
        {sampleWatch ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="day-sample-cut-hint">
            Sample reel — queue your own short when Comfy is ready.
          </p>
        ) : null}
        {firstCutCelebrate ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            data-testid="day-reel-celebrate-hint"
          >
            Use Save / Watch above when you are ready — the reel stays here to replay.
          </p>
        ) : null}
        {!firstCutCelebrate ? (
          <ToolActionRow>
            {/* The sticky banner owns Cut while it shows; this is the way to it otherwise. */}
            {showReelCut ? (
              mainAction === 'open-cut' ? (
                <MainButton href={cutHref} size="sm" testId="day-reel-cut">
                  Open Cut →
                </MainButton>
              ) : (
                <NavLink href={cutHref} className="self-center" testId="day-reel-cut">
                  Open Cut
                </NavLink>
              )
            ) : null}
            {character && completedShotCount > 0 ? (
              <NavLink href={continueDayAsStoryHref(character.id)} testId="day-continue-story">
                Continue as a story
              </NavLink>
            ) : null}
            {showSampleEscape ? (
              <StepButton
                size="sm"
                testId="day-watch-sample-cut"
                onClick={() => setSampleWatch(prev => !prev)}
              >
                {sampleWatch ? 'Show my reel' : 'Watch sample cut'}
              </StepButton>
            ) : null}
          </ToolActionRow>
        ) : null}
        {filmStatus && !firstCutCelebrate ? (
          <div className="flex flex-wrap gap-2" data-testid="day-after-cut">
            {filmNeedsCast ? (
              <StepButton
                size="sm"
                busy={busy || assemblingFilm}
                onClick={saveFilmToCast}
                testId="day-save-film-cast"
              >
                Save film to Cast
              </StepButton>
            ) : null}
            {filmNeedsCast && !character ? (
              <NavLink href="/characters" testId="day-pick-cast">
                Pick Cast character
              </NavLink>
            ) : null}
            {character && !assemblingFilm ? (
              <NavLink
                href={`/characters/${encodeURIComponent(character.id)}?media=films`}
                testId="day-open-cast-film"
              >
                Watch on Cast
              </NavLink>
            ) : null}
            {character && !assemblingFilm ? (
              <DayRemixMenu
                testIdPrefix="day-remix"
                onTomorrow={() => void startTomorrow()}
                tomorrowBusy={writingTomorrow}
                onNewOutfit={remixNewOutfitDay}
                onTheme={remixThemeDay}
              />
            ) : null}
            {character && !assemblingFilm ? (
              <ActionMenu label="After cut" testId="day-after-cut-menu">
                <button
                  type="button"
                  className={ACTION_MENU_ITEM_CLASS}
                  data-testid="day-share-cut"
                  onClick={() => void shareLastCut()}
                >
                  Share cut
                </button>
                <button
                  type="button"
                  className={ACTION_MENU_ITEM_CLASS}
                  disabled={posterBusy}
                  data-testid="day-poster"
                  title="Save a poster frame from a finished still"
                  onClick={() => void saveFilmPoster()}
                >
                  {posterBusy ? 'Saving poster…' : 'Save poster'}
                </button>
                <button
                  type="button"
                  className={ACTION_MENU_ITEM_CLASS}
                  data-testid="day-remix-day"
                  onClick={remixSameLookDay}
                >
                  Same look, new short
                </button>
                {completedShotCount > 0 ? (
                  <Link
                    href={galleryFilmHref}
                    className={ACTION_MENU_ITEM_CLASS}
                    data-testid="day-open-gallery"
                  >
                    Open in Gallery
                  </Link>
                ) : null}
                <Link
                  href={`/play?character=${encodeURIComponent(character.id)}`}
                  className={ACTION_MENU_ITEM_CLASS}
                  data-testid="day-campaign-complete"
                >
                  Back to Play
                </Link>
              </ActionMenu>
            ) : null}
          </div>
        ) : null}
        {filmStatus ? <p className="type-caption text-[var(--text-muted)]">{filmStatus}</p> : null}
        <DaySeriesPanel
          season={season}
          stitching={seasonStitching}
          status={seasonStatus}
          onStitch={() => void stitchSeason()}
          onNewSeason={startNewSeason}
        />
      </ToolSection>
    </>
  );
}
