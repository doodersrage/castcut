'use client';

import { getCharacter } from '@/lib/character/os';
import { PLAY_CAMPAIGN_STEPS, playCampaignHref } from '@/lib/play/campaign';
import { remixDayFilmHref } from '@/lib/play/starter';
import { Button, ButtonLink } from '@/components/ui/Button';
import type { usePlayCampaignWizardOrchestration } from '@/hooks/usePlayCampaignWizardOrchestration';
import type { FilmMainAction } from '@/lib/play/film-main-action';

type PlayCampaignActionsSectionProps = Pick<
  ReturnType<typeof usePlayCampaignWizardOrchestration>,
  | 'status'
  | 'durableCampaign'
  | 'campaignCharacterMismatch'
  | 'savedCampaign'
  | 'campaignComplete'
  | 'characterId'
  | 'resumeStep'
  | 'nextAction'
  | 'journey'
  | 'activeLookPack'
  | 'goToStep'
  | 'startNewCampaign'
  | 'mapHref'
> & {
  /** When true, hide the primary Continue (shown in the resume card above). */
  compact?: boolean;
  /** Post-cut habit home: Watch / remix / Story primary. */
  firstFilmDone?: boolean;
  onOpenStory?: () => void;
  /** The page's one solid button (film-main-action.ts); every other button here is outlined. */
  solid?: FilmMainAction | null;
};

export default function PlayCampaignActionsSection({
  status,
  durableCampaign,
  campaignCharacterMismatch,
  savedCampaign,
  campaignComplete,
  characterId,
  resumeStep,
  nextAction,
  journey,
  activeLookPack,
  goToStep,
  startNewCampaign,
  mapHref,
  compact = false,
  firstFilmDone = false,
  onOpenStory,
  solid = null,
}: PlayCampaignActionsSectionProps) {
  const variant = (pick: FilmMainAction) => (solid === pick ? 'primary' : 'secondary');
  // One block: as a fragment each line took a full section gap on Film (UI review 2026-10-15).
  return (
    <div className="space-y-3">
      {status ? <p className="type-caption text-[var(--text-muted)]">{status}</p> : null}

      {durableCampaign && campaignCharacterMismatch
        ? (() => {
            const other =
              getCharacter(durableCampaign.characterId)?.name?.trim() || 'another Cast member';
            const step = PLAY_CAMPAIGN_STEPS[durableCampaign.stepIndex]?.label;
            // A small notice with its own button — "Switch back" sat mid-sentence before.
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
                data-testid="play-campaign-resume-mismatch"
              >
                <p className="type-caption text-[var(--text-secondary)]">
                  Your saved film is {other}’s{step ? `, at ${step}` : ''}.
                </p>
                <ButtonLink
                  href={mapHref(
                    playCampaignHref(durableCampaign.characterId, durableCampaign.lookPackId)
                  )}
                  size="sm"
                  variant="secondary"
                >
                  Back to {other}
                </ButtonLink>
              </div>
            );
          })()
        : null}

      <div className="flex flex-wrap gap-2" data-testid="play-campaign-actions">
        {campaignComplete ? (
          <>
            <div
              className="w-full rounded-[var(--radius-md)] border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-3 py-2.5"
              data-testid="play-campaign-complete"
            >
              <p className="type-caption text-[var(--tint-success-text)]">
                Film complete
                {savedCampaign?.completedAt
                  ? ` · ${new Date(savedCampaign.completedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
                  : ''}{' '}
                — watch it, cut another short, or unlock Story.
              </p>
            </div>
            {characterId ? (
              <ButtonLink
                href={mapHref(`/characters/${encodeURIComponent(characterId)}?media=films`)}
                size="sm"
                variant={variant('watch-on-cast')}
                data-testid="play-campaign-open-cast-film"
              >
                Watch film on Cast
              </ButtonLink>
            ) : null}
            {characterId ? (
              <ButtonLink
                href={mapHref(remixDayFilmHref(characterId))}
                size="sm"
                variant={variant('cut-another')}
                data-testid="play-campaign-cut-another"
              >
                Same look, new short
              </ButtonLink>
            ) : null}
            {firstFilmDone && characterId && onOpenStory ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="play-campaign-open-story"
                onClick={onOpenStory}
              >
                Continue in Story
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={!characterId}
              data-testid="play-campaign-start-new"
              onClick={startNewCampaign}
            >
              Start new film
            </Button>
          </>
        ) : (
          <>
            {/* One next step, the same one the header names (resolveNextPlayAction): this
                page offered "Start at Short" under a header "Continue to Short" while the Steps list
                highlighted the optional Look (UI audit 2026-10-11). With no film yet it is Day. */}
            {characterId &&
            savedCampaign &&
            !campaignCharacterMismatch &&
            nextAction &&
            (!compact || !resumeStep) ? (
              <ButtonLink
                href={mapHref(nextAction.href)}
                size="sm"
                variant={variant('continue')}
                data-testid="play-campaign-continue"
              >
                {nextAction.label}
              </ButtonLink>
            ) : characterId && !savedCampaign && journey?.current === 'cut' ? (
              // Their Day already has its stills: the next step is the cut.
              <ButtonLink
                href={mapHref(`/cut?from=day`)}
                size="sm"
                variant={variant('start-day')}
                data-testid="play-campaign-start-day"
              >
                Open Cut
              </ButtonLink>
            ) : characterId && !savedCampaign ? (
              <Button
                size="sm"
                variant={variant('start-day')}
                data-testid="play-campaign-start-day"
                onClick={() => goToStep('day', activeLookPack)}
              >
                Start at Short
              </Button>
            ) : null}
          </>
        )}
        {/* No "Cast roster": the header's Cast tab is the roster (2026-11-04). */}
        {/* Optional, outside the steps: one shot exactly as wanted (day/scenes.ts). */}
        {characterId ? (
          <ButtonLink
            href={mapHref(`/scene?character=${encodeURIComponent(characterId)}`)}
            size="sm"
            variant="ghost"
            data-testid="play-campaign-open-scene"
          >
            One shot
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );
}
