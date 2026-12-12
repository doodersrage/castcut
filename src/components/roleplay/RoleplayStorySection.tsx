'use client';

import { applyCutShotEdits } from '@/lib/film/cut-plan';
import { storyCutCoverageLine } from '@/lib/film/delivery-check';
import { storyShotIdentity } from '@/lib/character/identity-mark';
import { roleplayWatchPlaylist } from '@/lib/film/character-film';
import type { KeyedShot } from '@/lib/film/cut-plan';
import type { ReactNode } from 'react';
import RoleplayFilmCutActions from '@/components/RoleplayFilmCutActions';
import RoleplayStoryReel from '@/components/RoleplayStoryReel';
import type { StoryMainAction } from '@/lib/play/story-main-action';
import { StoryBeatEditProvider } from '@/components/roleplay/StoryBeatEditContext';
import type { StoryBeatEditActions } from '@/hooks/roleplay/useStoryBeatEdit';
import { ToolSection } from '@/components/ui/ToolPageShell';
import type { RoleplayBeatOutput } from '@/lib/story/roleplay-film';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';

export type RoleplayStorySectionProps = {
  beatOutput: RoleplayBeatOutput;
  autoQueue: boolean;
  assemblingFilm: boolean;
  busy: boolean;
  story: RoleplayStoryBeat[];
  bioPresent?: boolean;
  scenesLoading?: boolean;
  filmNeedsCast: boolean;
  filmCharacterId: string | null | undefined;
  filmStatus: string | null | undefined;
  filmError?: string | null;
  filmGuideHref?: string | null;
  downloadAction: ReactNode;
  onSaveToCast: () => void;
  onShareCut?: () => void;
  onSavePoster?: () => void;
  posterBusy?: boolean;
  canShareCut?: boolean;
  onQueue: (beat: RoleplayStoryBeat) => void;
  onRetry: (beat: RoleplayStoryBeat) => void;
  onRetryClip: (beat: RoleplayStoryBeat) => void;
  onAnimate: (beat: RoleplayStoryBeat) => void;
  onCloseUps?: (beat: RoleplayStoryBeat) => void;
  closeUpsBeatId?: string | null;
  onExtend: (beat: RoleplayStoryBeat) => void;
  onSelectTake: (beat: RoleplayStoryBeat, index: number) => void;
  onPoseChange?: (
    beat: RoleplayStoryBeat,
    patch: Pick<
      RoleplayStoryBeat,
      'poseLayout' | 'poseVariant' | 'posePhoto' | 'poseCamera' | 'poseLead' | 'poseLook'
    >
  ) => void;
  onSelectClipTake: (beat: RoleplayStoryBeat, index: number) => void;
  onCopy: (beat: RoleplayStoryBeat) => void;
  /** Fix an area (fix-area.ts) on a beat's shown still. */
  fixAreaFor?: (
    beat: RoleplayStoryBeat
  ) => import('@/lib/edit/fix-area-client').FixAreaTarget | null;
  /** Edit a scene's text on its card, then write and queue its still again. */
  beatEdit?: StoryBeatEditActions;
  onRollScenes?: () => void;
  dayOpening?: { count: number; use: () => void } | null;
  /** Story's one solid button (story-main-action.ts). */
  mainAction?: StoryMainAction | null;
  /** Stage: under the picture once the ending is picked (StoryEndLine). */
  endLine?: ReactNode;
  /** Cast home where bible rewrite/edit/clear live. */
  castBibleHref?: string;
  filmCutOptions?: import('@/components/FilmCutOptionsControls').FilmCutOptionsValue;
  /** Desk Story: the newest scene large on a stage, earlier ones as a strip (RoleplayStoryReel). */
  stage?: boolean;
  /** The cut row sits in the beat composer instead (StoryCutActions there). */
  cutInComposer?: boolean;
  onFilmCutOptionsChange?: (
    next: import('@/components/FilmCutOptionsControls').FilmCutOptionsValue
  ) => void;
};

export default function RoleplayStorySection({
  beatOutput,
  autoQueue,
  assemblingFilm,
  busy,
  story,
  bioPresent = false,
  scenesLoading = false,
  filmNeedsCast,
  filmCharacterId,
  filmStatus,
  filmError,
  filmGuideHref,
  downloadAction,
  onSaveToCast,
  onShareCut,
  onSavePoster,
  posterBusy = false,
  canShareCut = false,
  onQueue,
  onRetry,
  onRetryClip,
  onAnimate,
  onCloseUps,
  closeUpsBeatId,
  onExtend,
  onSelectTake,
  onPoseChange,
  onSelectClipTake,
  onCopy,
  fixAreaFor,
  beatEdit,
  onRollScenes,
  dayOpening,
  castBibleHref,
  filmCutOptions,
  onFilmCutOptionsChange,
  stage = false,
  cutInComposer = false,
  mainAction = null,
  endLine = null,
}: RoleplayStorySectionProps) {
  // Desk stage: Cut film under the story, not above its pictures — or in the composer.
  const cutActions = cutInComposer ? null : (
    <StoryCutActions
      story={story}
      filmCutOptions={filmCutOptions}
      onFilmCutOptionsChange={onFilmCutOptionsChange}
      assemblingFilm={assemblingFilm}
      busy={busy}
      filmNeedsCast={filmNeedsCast}
      filmCharacterId={filmCharacterId}
      filmStatus={filmStatus}
      filmError={filmError}
      filmGuideHref={filmGuideHref}
      onSaveToCast={onSaveToCast}
      onShareCut={onShareCut}
      onSavePoster={onSavePoster}
      posterBusy={posterBusy}
      canShareCut={canShareCut}
      downloadAction={downloadAction}
      mainAction={mainAction}
    />
  );
  return (
    <ToolSection
      title={
        stage
          ? `Story so far · ${story.length} scene${story.length === 1 ? '' : 's'}`
          : 'Story reel'
      }
    >
      <p className={stage ? 'sr-only' : 'text-sm text-[var(--text-muted)]'}>
        {beatOutput === 'clip'
          ? 'Clips land here as they render'
          : 'Stills land here as they render'}
        {autoQueue
          ? beatOutput === 'clip'
            ? ' — each scene’s still first, then its clip from that still'
            : ' — queued automatically from the bio and each pick'
          : ''}
        .
      </p>

      {stage ? null : cutActions}
      <StoryBeatEditProvider value={beatEdit ?? null}>
        <RoleplayStoryReel
          story={story}
          busy={busy}
          bioPresent={bioPresent}
          castBibleHref={castBibleHref}
          scenesLoading={scenesLoading}
          onQueue={onQueue}
          onRetry={onRetry}
          onRetryClip={onRetryClip}
          onAnimate={onAnimate}
          onCloseUps={onCloseUps}
          closeUpsBeatId={closeUpsBeatId}
          onExtend={onExtend}
          onSelectTake={onSelectTake}
          onPoseChange={onPoseChange}
          onSelectClipTake={onSelectClipTake}
          onCopy={onCopy}
          onRollScenes={onRollScenes}
          dayOpening={dayOpening}
          mainAction={mainAction}
          fixAreaFor={fixAreaFor}
          layout={stage ? 'stage' : 'grid'}
          endLine={stage ? endLine : null}
        />
      </StoryBeatEditProvider>
      {stage ? cutActions : null}
    </ToolSection>
  );
}

type StoryCutActionsProps = Pick<
  RoleplayStorySectionProps,
  | 'story'
  | 'filmCutOptions'
  | 'onFilmCutOptionsChange'
  | 'assemblingFilm'
  | 'busy'
  | 'filmNeedsCast'
  | 'filmCharacterId'
  | 'filmStatus'
  | 'filmError'
  | 'filmGuideHref'
  | 'onSaveToCast'
  | 'onShareCut'
  | 'onSavePoster'
  | 'posterBusy'
  | 'canShareCut'
  | 'downloadAction'
  | 'mainAction'
> & { hideOpenCut?: boolean };

/**
 * Open Cut, Download, Share and Save poster for this Story, and the cut's readiness and links
 * (under the reel). Desk Story draws Open Cut by its title and Download / Save poster in Story
 * options, and keeps the rest here.
 */
export function StoryCutActions({
  story,
  filmCutOptions,
  onFilmCutOptionsChange,
  assemblingFilm,
  busy,
  filmNeedsCast,
  filmCharacterId,
  filmStatus,
  filmError,
  filmGuideHref,
  onSaveToCast,
  onShareCut,
  onSavePoster,
  posterBusy = false,
  canShareCut = false,
  downloadAction,
  mainAction = null,
  hideOpenCut = false,
}: StoryCutActionsProps) {
  return (
    <RoleplayFilmCutActions
      cutShots={roleplayWatchPlaylist(story) as KeyedShot[]}
      shotIdentity={storyShotIdentity(story)}
      checksCoverage={storyCutCoverageLine(
        story,
        applyCutShotEdits(
          roleplayWatchPlaylist(story) as KeyedShot[],
          filmCutOptions?.shotEdits
        ).map(shot => shot.key)
      )}
      assemblingFilm={assemblingFilm}
      busy={busy}
      storyEmpty={story.length === 0}
      filmNeedsCast={filmNeedsCast}
      filmCharacterId={filmCharacterId}
      filmStatus={filmStatus}
      filmError={filmError}
      filmGuideHref={filmGuideHref}
      filmCutOptions={filmCutOptions}
      onFilmCutOptionsChange={onFilmCutOptionsChange}
      onSaveToCast={onSaveToCast}
      onShareCut={onShareCut}
      onSavePoster={onSavePoster}
      posterBusy={posterBusy}
      canShareCut={canShareCut}
      mainAction={mainAction}
      hideOpenCut={hideOpenCut}
    >
      {downloadAction}
    </RoleplayFilmCutActions>
  );
}
