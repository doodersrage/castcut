'use client';

import CutReadinessNotes from '@/components/CutReadinessNotes';
import type { IdentityMark } from '@/lib/character/identity-mark';
import type { KeyedShot } from '@/lib/film/cut-plan';
import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { isMobileStudioPath, toMobileStudioHref } from '@/lib/app/mobile-studio';
import type { FilmCutOptionsValue } from '@/components/FilmCutOptionsControls';
import { Button, ButtonLink } from '@/components/ui/Button';
import { FieldError } from '@/components/ui/Field';
import { resolveQueueFailureGuideLabel } from '@/lib/queue/failure-playbook';
import { remixDayFilmHref } from '@/lib/play/starter';
import type { StoryMainAction } from '@/lib/play/story-main-action';

export type RoleplayFilmCutActionsProps = {
  assemblingFilm: boolean;
  /** The delivery check is probing the shots before the cut. */
  cutChecking?: boolean;
  busy: boolean;
  storyEmpty: boolean;
  filmNeedsCast: boolean;
  filmCharacterId: string | null | undefined;
  filmStatus: string | null | undefined;
  filmError?: string | null;
  filmGuideHref?: string | null;
  canShareCut?: boolean;
  /** While first-cut celebrate owns Watch/Share/Remix, hide duplicate Cast links. */
  hidePostCutLinks?: boolean;
  filmCutOptions?: FilmCutOptionsValue;
  /** This Cast has an earlier Story to open with ("Previously on"). */
  previouslyAvailable?: boolean;
  onFilmCutOptionsChange?: (next: FilmCutOptionsValue) => void;
  onCutFilm: () => void;
  onSaveToCast: () => void;
  onShareCut?: () => void;
  onSavePoster?: () => void;
  posterBusy?: boolean;
  /** Shots the cut would use — shows the shot list under Cut options. */
  cutShots?: KeyedShot[];
  /** Which checks have run on the shots going in (film-delivery-check.ts). */
  checksCoverage?: string;
  /** The Story's name for the preview's title card. */
  previewTitle?: string;
  /** Face match mark per shot in the Cut shot list. */
  shotIdentity?: (shot: KeyedShot) => IdentityMark | null;
  /** Optional leading controls (e.g. Download story) kept in the same flex row. */
  children?: ReactNode;
  /** Story's one solid button (story-main-action.ts): Open Cut is solid only when it is picked. */
  mainAction?: StoryMainAction | null;
  /** Open Cut is drawn elsewhere on the page (desk Story: in the row under the title). */
  hideOpenCut?: boolean;
};

export default function RoleplayFilmCutActions({
  assemblingFilm,
  busy,
  storyEmpty,
  filmNeedsCast,
  filmCharacterId,
  filmStatus,
  filmError,
  filmGuideHref,
  canShareCut = false,
  hidePostCutLinks = false,
  onSaveToCast,
  onShareCut,
  onSavePoster,
  posterBusy = false,
  checksCoverage,
  children,
  mainAction = null,
  hideOpenCut = false,
}: RoleplayFilmCutActionsProps) {
  const openCutVariant = mainAction === 'open-cut' ? 'primary' : 'secondary';
  const pathname = usePathname();
  const cutHref = isMobileStudioPath(pathname)
    ? toMobileStudioHref('/cut?from=story')
    : '/cut?from=story';
  const showPostCut = Boolean(
    filmCharacterId && filmStatus && !assemblingFilm && !hidePostCutLinks
  );

  return (
    <>
      {checksCoverage && !storyEmpty ? (
        <CutReadinessNotes coverage={checksCoverage} testId="story-cut-readiness" />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {/* Cut is the film's own step: options, preview, shot list and the cut live there. */}
        {hideOpenCut ? null : storyEmpty ? (
          <>
            <Button
              variant={openCutVariant}
              disabled
              title="Cut needs a scene with a finished still"
              aria-describedby="story-open-cut-why"
              data-testid="story-open-cut"
            >
              Open Cut →
            </Button>
            <span
              id="story-open-cut-why"
              className="type-caption self-center text-[var(--text-muted)]"
              data-testid="story-open-cut-why"
            >
              Needs a scene first
            </span>
          </>
        ) : (
          <ButtonLink href={cutHref} variant={openCutVariant} data-testid="story-open-cut">
            Open Cut →
          </ButtonLink>
        )}
        {/* Download is the export path; Cut is the main one. */}
        {children}
        {canShareCut && onShareCut && filmStatus && !assemblingFilm ? (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={onShareCut}
            data-testid="roleplay-share-cut"
          >
            Share cut
          </Button>
        ) : null}
        {onSavePoster && !assemblingFilm ? (
          <Button
            variant="ghost"
            disabled={busy || storyEmpty}
            loading={posterBusy}
            loadingLabel="Saving"
            onClick={onSavePoster}
            data-testid="roleplay-save-poster"
            title="Save a poster frame from a finished still"
          >
            Save poster
          </Button>
        ) : null}
        {filmNeedsCast && !hidePostCutLinks ? (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={onSaveToCast}
            data-testid="roleplay-save-film-cast"
          >
            Save to Cast
          </Button>
        ) : null}
        {showPostCut ? (
          <ButtonLink
            href={`/characters/${encodeURIComponent(filmCharacterId!)}?media=films`}
            size="sm"
            variant="ghost"
            data-testid="roleplay-open-cast-film"
          >
            Open on Cast
          </ButtonLink>
        ) : null}
        {showPostCut ? (
          <ButtonLink
            href={`/gallery?character=${encodeURIComponent(filmCharacterId!)}&derivedKind=film`}
            size="sm"
            variant="ghost"
            data-testid="roleplay-open-gallery"
          >
            Open in Gallery
          </ButtonLink>
        ) : null}
        {showPostCut ? (
          <ButtonLink
            href={remixDayFilmHref(filmCharacterId!)}
            size="sm"
            variant="secondary"
            data-testid="roleplay-remix-day"
          >
            Same look, new short
          </ButtonLink>
        ) : null}
      </div>
      {filmStatus ? <p className="type-caption text-[var(--text-muted)]">{filmStatus}</p> : null}
      {filmError ? (
        <div className="mt-2 space-y-2">
          <FieldError>{filmError}</FieldError>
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
        </div>
      ) : null}
    </>
  );
}
