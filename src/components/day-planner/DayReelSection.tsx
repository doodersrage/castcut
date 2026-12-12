'use client';

import { continueDayAsStoryHref } from '@/lib/day/story-seed';
import ActionMenu, { ACTION_MENU_ITEM_CLASS } from '@/components/ui/ActionMenu';
import { Button, ButtonLink } from '@/components/ui/Button';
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
              <ButtonLink
                href={cutHref}
                size="sm"
                variant={mainAction === 'open-cut' ? 'primary' : 'secondary'}
                data-testid="day-reel-cut"
              >
                Open Cut →
              </ButtonLink>
            ) : null}
            {character && completedShotCount > 0 ? (
              <ButtonLink
                href={continueDayAsStoryHref(character.id)}
                size="sm"
                variant="secondary"
                data-testid="day-continue-story"
              >
                Continue as a story
              </ButtonLink>
            ) : null}
            {showSampleEscape ? (
              <Button
                size="sm"
                variant="ghost"
                data-testid="day-watch-sample-cut"
                onClick={() => setSampleWatch(prev => !prev)}
              >
                {sampleWatch ? 'Show my reel' : 'Watch sample cut'}
              </Button>
            ) : null}
          </ToolActionRow>
        ) : null}
        {filmStatus && !firstCutCelebrate ? (
          <div className="flex flex-wrap gap-2" data-testid="day-after-cut">
            {filmNeedsCast ? (
              <Button
                size="sm"
                variant="secondary"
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
            {character && !assemblingFilm ? (
              <ButtonLink
                href={`/characters/${encodeURIComponent(character.id)}?media=films`}
                size="sm"
                variant="secondary"
                data-testid="day-open-cast-film"
              >
                Watch on Cast
              </ButtonLink>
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
                  <ButtonLink
                    href={galleryFilmHref}
                    size="sm"
                    variant="ghost"
                    className="w-full !justify-start text-left"
                    data-testid="day-open-gallery"
                  >
                    Open in Gallery
                  </ButtonLink>
                ) : null}
                <ButtonLink
                  href={`/play?character=${encodeURIComponent(character.id)}`}
                  size="sm"
                  variant="ghost"
                  className="w-full !justify-start text-left"
                  data-testid="day-campaign-complete"
                >
                  Back to Play
                </ButtonLink>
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
