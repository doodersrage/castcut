'use client';

import { PLAY_CAMPAIGN_STEPS } from '@/lib/play/campaign';
import {
  canEnterPlayStep,
  derivePlayJourney,
  filmStepHref,
  type PlayCampaignStepId,
  type PlayJourney,
  type PlayJourneyStepId,
} from '@/lib/play/step-machine';
import { FILM_STEP_ICON, filmStepMade, type FilmStepMade } from '@/lib/play/film-step-cards';
import { Button } from '@/components/ui/Button';
import UiIcon from '@/components/ui/UiIcon';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isMobileStudioPath, toMobileStudioHref } from '@/lib/app/mobile-studio';
import { useSyncExternalStore, type ReactNode } from 'react';
import type { usePlayCampaignWizardOrchestration } from '@/hooks/usePlayCampaignWizardOrchestration';
import { activeLook, getCharacter } from '@/lib/character/os';
import { castLookOutfitLabel } from '@/lib/character/plate-thumb';
import { resolveFittingPlateFromCharacter } from '@/lib/character/plate';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  filterComfyGalleryEntries,
  getGalleryCache,
} from '@/lib/gallery/comfyui-gallery';

type PlayCampaignStepsSectionProps = Pick<
  ReturnType<typeof usePlayCampaignWizardOrchestration>,
  'activeStep' | 'characterId' | 'activeLookPack' | 'setStepOverride' | 'goToStep' | 'pushPlay'
> & {
  /** Story is open: a film was cut or a whole Day has rendered (isPlayStoryLocked). */
  storyOpen?: boolean;
  /** The film's steps (derivePlayJourney) — the same count and next step as the header. */
  journey?: PlayJourney | null;
  /** A picture per step (the plate, the kept outfit, the Day's stills, the film). */
  thumbs?: Partial<Record<string, ReactNode>>;
  /** The current step's Continue is the page's one solid button (film-main-action.ts). */
  solidStep?: boolean;
};

const CUT_DESCRIPTION = 'Cut the Short’s stills and clips into one film — once its stills are in.';

/** What the script's own steps are for (their name's tooltip; the Short's come from the graph). */
const SCRIPT_ROW_DESCRIPTION: Partial<Record<PlayJourneyStepId, string>> = {
  character: 'Who’s who: each speaking part and the Cast member who plays it.',
  fitting: 'Optional — keep an outfit for each person in the film.',
  script: 'The script: its scenes written and its shots planned.',
  run: 'The run that renders the planned shots, and the takes it flags for you to check.',
  cut: 'Cut the script’s kept shots into the film.',
};

function subscribeGallery(onChange: () => void): () => void {
  window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
  return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
}

/** When the Cast's latest film was cut (0: none yet), from the Gallery the Film page loads. */
function latestFilmAt(characterId: string): number {
  if (!characterId) return 0;
  let latest = 0;
  for (const entry of filterComfyGalleryEntries(getGalleryCache(), { characterId })) {
    if (entry.derivedKind !== 'film' || entry.status !== 'completed') continue;
    latest = Math.max(latest, entry.completedAt ?? entry.queuedAt ?? 0);
  }
  return latest;
}

/** Up to three faces of the people in Who's who (their plates, as the Cast card's picture). */
function whosWhoFaceUrls(ids: readonly string[]): string[] {
  return ids
    .map(id => resolveFittingPlateFromCharacter(getCharacter(id))?.imageUrl?.trim() || null)
    .filter((url): url is string => Boolean(url))
    .slice(0, 3);
}

function WhosWhoFaces({ faces }: { faces: readonly string[] }) {
  return (
    <div className="flex h-full gap-px">
      {faces.map(url => (
        // eslint-disable-next-line @next/next/no-img-element -- a step's picture
        <img
          key={url}
          src={url}
          alt=""
          className="h-full min-w-0 flex-1 object-cover object-top"
          loading="lazy"
        />
      ))}
    </div>
  );
}

/**
 * A step's picture, or (#295) its page's icon when it has none — never an empty grey box. The
 * box around it keeps its size, so the cards and rows stay lined up.
 */
function FilmStepPicture({
  stepId,
  thumb,
  iconSize,
  testId,
}: {
  stepId: PlayJourneyStepId;
  thumb: ReactNode;
  iconSize: number;
  testId: string;
}) {
  if (thumb) return <>{thumb}</>;
  return (
    <span
      className="flex h-full w-full items-center justify-center text-[var(--text-muted)]"
      data-testid={testId}
    >
      <UiIcon name={FILM_STEP_ICON[stepId]} size={iconSize} />
    </span>
  );
}

/** A card's "made" line, and the run's bar under it. */
export function FilmStepMadeLine({ made, testId }: { made: FilmStepMade; testId: string }) {
  if (!made.text) return null;
  const percent = made.progress !== undefined ? Math.round(made.progress * 100) : null;
  return (
    <>
      <p
        className={`type-caption truncate ${
          made.warn ? 'text-[var(--tint-warning-text)]' : 'text-[var(--text-secondary)]'
        }`}
        title={made.text}
        data-testid={testId}
        data-warn={made.warn ? 'true' : undefined}
      >
        {made.text}
      </p>
      {percent !== null ? (
        <div
          className="mt-1 h-1 overflow-hidden rounded-full bg-[var(--bg-muted)]"
          role="progressbar"
          aria-label="Run progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="h-full bg-[var(--accent)]" style={{ width: `${percent}%` }} />
        </div>
      ) : null}
    </>
  );
}

/**
 * The film's steps and what each made (Film item 3): every reader of the row shares this, the
 * desk's cards and (PR 3) the phone's list.
 */
export function useFilmStepsRow({
  characterId,
  activeLookPack,
  setStepOverride,
  goToStep,
  pushPlay,
  storyOpen,
  journey,
}: Pick<
  PlayCampaignStepsSectionProps,
  | 'characterId'
  | 'activeLookPack'
  | 'setStepOverride'
  | 'goToStep'
  | 'pushPlay'
  | 'storyOpen'
  | 'journey'
>) {
  const loading = !journey;
  const shown = journey ?? derivePlayJourney({});
  const film = shown.film;
  const filmAt = useSyncExternalStore(
    subscribeGallery,
    () => latestFilmAt(characterId),
    () => 0
  );
  const character = characterId ? getCharacter(characterId) : undefined;
  const look = character ? activeLook(character) : undefined;
  const short = {
    castName: character?.name ?? null,
    outfit: look ? castLookOutfitLabel(look.lockedWardrobeId, look.keptOutfit) : null,
    completedStills: shown.short.completedStills,
    completedClips: shown.short.completedClips,
    slotCount: shown.short.slotCount,
    latestFilmAt: filmAt || null,
    storyLocked: !storyOpen,
  };
  const madeOf = (id: PlayJourneyStepId) =>
    loading ? null : filmStepMade({ id }, { film, short });
  /** Story's gate on the Short's row; every other step is open once there is a Cast. */
  const gateOf = (id: PlayJourneyStepId) =>
    film || id === 'cut' || id === 'script' || id === 'run'
      ? { ok: true as const, reason: undefined }
      : canEnterPlayStep(id, {
          metrics: storyOpen ? { version: 1, firstFullDayAt: 1 } : { version: 1 },
          campaign: characterId ? { characterId, stepIndex: 0 } : null,
          lookPack: activeLookPack,
        });
  const descriptionOf = (id: PlayJourneyStepId) =>
    (film
      ? SCRIPT_ROW_DESCRIPTION[id]
      : id === 'cut'
        ? undefined
        : PLAY_CAMPAIGN_STEPS.find(step => step.id === id)?.description) ?? CUT_DESCRIPTION;
  const hrefOf = (id: PlayJourneyStepId) =>
    filmStepHref(id, { characterId, pack: activeLookPack, film });
  const open = (id: PlayJourneyStepId) => {
    // The script's steps, and Cut, open their own page for this film (filmStepHref).
    if (film || id === 'cut' || id === 'script' || id === 'run') {
      pushPlay(hrefOf(id));
      return;
    }
    const campaignId = id as PlayCampaignStepId;
    setStepOverride(campaignId);
    if (campaignId === 'character' && characterId) {
      pushPlay(`/characters/${encodeURIComponent(characterId)}`);
      return;
    }
    goToStep(campaignId, activeLookPack);
  };
  return { loading, shown, film, madeOf, gateOf, descriptionOf, hrefOf, open };
}

/** "Steps · Rainy Tuesday", and a note when the scripts could not be read. */
export function FilmStepsHeading({ shown }: { shown: PlayJourney }) {
  return (
    <>
      <h2 className="type-overline text-[var(--text-muted)]">
        Steps
        {shown.film ? (
          <span className="ml-1 normal-case" data-testid="play-campaign-steps-script">
            · {shown.film.name}
          </span>
        ) : null}
      </h2>
      {shown.filmUnread ? (
        <p
          className="type-caption text-[var(--tint-warning-text)]"
          role="status"
          data-testid="play-campaign-steps-unread"
        >
          Your scripts couldn’t be read here, so these are the Short’s steps. Open Script to check
          them.
        </p>
      ) : null}
    </>
  );
}

/**
 * The steps on a phone (Film item 3, owner's answer 1: a list): one 56 px row per step — its
 * picture, name and what it made — the whole row the link, no button in it. The one Continue is
 * above (the film's resume card). The cards stay from `sm` up.
 */
function FilmStepsList({
  row,
  characterId,
  journey,
  thumbs,
}: {
  row: ReturnType<typeof useFilmStepsRow>;
  characterId: string;
  journey?: PlayJourney | null;
  thumbs: Partial<Record<string, ReactNode>>;
}) {
  const pathname = usePathname();
  const mapHref = (href: string) =>
    isMobileStudioPath(pathname) ? toMobileStudioHref(href) : href;
  return (
    <ol
      className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] sm:hidden"
      data-testid="play-steps-list"
    >
      {row.shown.steps.map(step => {
        const current = Boolean(journey) && step.state === 'current';
        const gate = row.gateOf(step.id);
        const locked = !gate.ok;
        const noCast = !characterId && step.id !== 'character';
        const made = row.madeOf(step.id);
        const inner = (
          <>
            <span
              className="flex h-12 w-12 shrink-0 overflow-hidden rounded-[var(--radius-sm)] bg-[var(--bg-muted)]"
              aria-hidden
            >
              <FilmStepPicture
                stepId={step.id}
                thumb={thumbs[step.id]}
                iconSize={20}
                testId={`play-steps-row-${step.id}-icon`}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-1.5">
                <span
                  className={`type-body truncate ${current ? 'font-semibold text-[var(--accent-text)]' : 'font-medium'}`}
                >
                  {step.label}
                </span>
                {step.optional ? (
                  <span className="type-caption text-[var(--text-muted)]">optional</span>
                ) : null}
                {step.state === 'done' ? (
                  <span className="type-caption text-[var(--tint-success-text)]">
                    <span aria-hidden>✓</span>
                    <span className="sr-only">done</span>
                  </span>
                ) : null}
              </span>
              {locked ? (
                <span className="type-caption block truncate text-[var(--text-muted)]">
                  {gate.reason ?? 'After a full short'}
                </span>
              ) : made ? (
                <span className="block">
                  <FilmStepMadeLine made={made} testId={`play-steps-row-${step.id}-made`} />
                </span>
              ) : null}
            </span>
            {locked || noCast ? null : (
              <span className="shrink-0 text-lg text-[var(--text-muted)]" aria-hidden>
                ›
              </span>
            )}
          </>
        );
        const rowClass = `flex min-h-14 items-center gap-3 px-3 py-1 ${
          current
            ? 'border-l-4 border-l-[var(--accent)] bg-[var(--accent-muted)]'
            : 'border-l-4 border-l-transparent'
        }`;
        return (
          <li key={step.id} data-testid={`play-steps-row-${step.id}`} data-state={step.state}>
            {locked || noCast ? (
              <div className={`${rowClass} opacity-60`} aria-disabled="true">
                {inner}
              </div>
            ) : (
              <Link
                href={mapHref(row.hrefOf(step.id))}
                className={`${rowClass} no-underline hover:bg-[var(--bg-muted)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]`}
                aria-current={current ? 'step' : undefined}
                data-testid={`play-steps-row-${step.id}-link`}
                onClick={event => {
                  // The Short's own steps save where the film is (goToStep), as the cards do.
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                    return;
                  event.preventDefault();
                  row.open(step.id);
                }}
              >
                {inner}
              </Link>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default function PlayCampaignStepsSection(props: PlayCampaignStepsSectionProps) {
  const { activeStep, characterId, storyOpen = false, journey, thumbs = {} } = props;
  const row = useFilmStepsRow({ ...props, storyOpen });
  const { loading, shown, film } = row;
  // The script's row: the Cast card shows the faces in Who's who; the Short's stills and the
  // latest film are not this script's, so they are not its pictures.
  const faces = film ? whosWhoFaceUrls(film.people.ids) : [];
  const stepThumbs: Partial<Record<string, ReactNode>> = film
    ? { character: faces.length ? <WhosWhoFaces faces={faces} /> : null, fitting: thumbs.fitting }
    : thumbs;
  // The cards get a picture area when one of them has a picture; the others show their icon.
  const anyThumb = Object.values(stepThumbs).some(Boolean);

  return (
    // One row of small cards, each with what it made (2026-11-05) — five tall rows repeated the
    // tabs and filled the page.
    <section
      className="space-y-2"
      data-testid="play-campaign-steps"
      data-row={shown.row}
      aria-busy={loading ? 'true' : undefined}
    >
      <FilmStepsHeading shown={shown} />
      <FilmStepsList row={row} characterId={characterId} journey={journey} thumbs={stepThumbs} />
      {/* From `sm` up the steps are cards; on a phone, the list above. */}
      <ol className="hidden gap-2 sm:grid sm:grid-cols-3 lg:grid-cols-5">
        {shown.steps.map(step => {
          // The film's next step (the header's Continue points at it too); not the page's own
          // default — that highlighted the optional Look under "Continue to Short".
          const isActive = journey ? step.state === 'current' : step.id === activeStep;
          const gate = row.gateOf(step.id);
          // Story is the step that unlocks after the first film; Outfit is optional but open.
          const storyLocked = step.id === 'roleplay' && !gate.ok;
          const openDisabled = (!characterId && step.id !== 'character') || !gate.ok;
          const made = row.madeOf(step.id);
          return (
            <li
              key={step.id}
              data-testid={`play-campaign-step-${step.id}`}
              data-state={step.state}
              className={`flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-md)] border ${
                isActive
                  ? 'border-[var(--accent-border)] bg-[var(--accent-muted)] shadow-[inset_0_3px_0_0_var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
              }`}
            >
              {anyThumb ? (
                <div className="h-20 overflow-hidden bg-[var(--bg-muted)]" aria-hidden>
                  <FilmStepPicture
                    stepId={step.id}
                    thumb={stepThumbs[step.id]}
                    iconSize={28}
                    testId={`play-campaign-step-${step.id}-icon`}
                  />
                </div>
              ) : null}
              <div className="flex flex-1 flex-col gap-2 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="type-overline mb-1 text-[var(--text-muted)]">
                    {step.optional ? 'Optional' : `Step ${step.number}`}
                    {step.state === 'done' ? ' · done' : ''}
                  </p>
                  <p className="type-heading" title={row.descriptionOf(step.id)}>
                    {step.label}
                  </p>
                  {storyLocked ? (
                    <p className="type-caption line-clamp-2 text-[var(--text-muted)]">
                      {gate.reason ??
                        'Finish a short first (every still rendered) — Story stays optional after that.'}
                    </p>
                  ) : made ? (
                    <FilmStepMadeLine made={made} testId={`play-campaign-step-${step.id}-made`} />
                  ) : null}
                </div>
                <Button
                  size="sm"
                  className="w-full"
                  variant={isActive && props.solidStep ? 'primary' : 'secondary'}
                  disabled={openDisabled}
                  data-testid={storyLocked ? 'play-campaign-step-roleplay-locked' : undefined}
                  aria-label={
                    storyLocked ? undefined : `${isActive ? 'Continue' : 'Open'}: ${step.label}`
                  }
                  onClick={() => {
                    if (openDisabled) {
                      return;
                    }
                    row.open(step.id);
                  }}
                >
                  {storyLocked ? 'Locked' : isActive ? 'Continue' : 'Open'}
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
