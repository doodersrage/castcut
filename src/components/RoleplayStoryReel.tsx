'use client';

import dynamic from 'next/dynamic';
import type { StoryMainAction } from '@/lib/play/story-main-action';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useStoryStageTop } from '@/hooks/roleplay/useStoryStageTop';
import { storyStripThumb } from '@/lib/play/story-strip-thumb';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import type { ImageLightboxSlideChrome } from '@/components/ui/image-lightbox/types';
import FilmWatchPlayer from '@/components/FilmWatchPlayer';
import { roleplayWatchPlaylist } from '@/lib/film/character-film';
import { looksLikeMotionUrl } from '@/lib/story/roleplay-film';
import { downloadRoleplayUrl } from '@/lib/story/roleplay-export';
import {
  COMFY_LIVE_PREVIEW_UPDATED_EVENT,
  getComfyLivePreviewUrl,
} from '@/lib/comfyui/live-preview-store';
import {
  buildStoryProgressLightboxState,
  roleplayStillBasename,
  roleplayStoryPromptIds,
  type RoleplayStoryBeat,
  lastCompletedRoleplayStillUrl,
} from '@/lib/story/roleplay';
import { useTakeHolds } from '@/hooks/roleplay/useTakeHolds';
import { shownBeat } from '@/lib/story/shown-takes';
import { RoleplayStoryBeatCard } from '@/components/roleplay/sections/RoleplayStoryBeatCard';
import { beatMotionUrl, beatPreviewUrl } from '@/components/roleplay/roleplay-story-helpers';
import StillImage from '@/components/ui/StillImage';
import { EmptyState } from '@/components/ui/ViewState';
import { Button, ButtonLink } from '@/components/ui/Button';
import { ToolActionRow } from '@/components/ui/ToolPageShell';
import type { FixAreaTarget } from '@/lib/edit/fix-area-client';

const FixAreaDialog = dynamic(() => import('@/components/fix-area/FixAreaDialog'), {
  ssr: false,
  loading: () => null,
});

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), {
  ssr: false,
  loading: () => null,
});

export default function RoleplayStoryReel({
  story,
  dayOpening = null,
  busy = false,
  bioPresent = false,
  scenesLoading = false,
  onQueue,
  onCopy,
  onRetry,
  onRetryClip,
  onAnimate,
  onCloseUps,
  closeUpsBeatId,
  onExtend,
  onSelectTake,
  onSelectClipTake,
  onPoseChange,
  onRollScenes,
  castBibleHref,
  fixAreaFor,
  layout = 'grid',
  mainAction = null,
  endLine = null,
}: {
  story: RoleplayStoryBeat[];
  /**
   * `stage`: the picked scene (the newest by default) as one large card with all its actions,
   * the scenes so far as a numbered strip that picks which is on stage.
   */
  layout?: 'grid' | 'stage';
  /** Day → Story: open the empty reel with the Cast's Day stills (useDayStoryOpening). */
  dayOpening?: { count: number; use: () => void } | null;
  busy?: boolean;
  bioPresent?: boolean;
  scenesLoading?: boolean;
  onQueue?: (beat: RoleplayStoryBeat) => void;
  onCopy?: (beat: RoleplayStoryBeat) => void;
  onRetry?: (beat: RoleplayStoryBeat) => void;
  onRetryClip?: (beat: RoleplayStoryBeat) => void;
  onAnimate?: (beat: RoleplayStoryBeat) => void;
  onCloseUps?: (beat: RoleplayStoryBeat) => void;
  closeUpsBeatId?: string | null;
  onExtend?: (beat: RoleplayStoryBeat) => void;
  onSelectTake?: (beat: RoleplayStoryBeat, index: number) => void;
  onSelectClipTake?: (beat: RoleplayStoryBeat, index: number) => void;
  onPoseChange?: (
    beat: RoleplayStoryBeat,
    patch: Pick<
      RoleplayStoryBeat,
      'poseLayout' | 'poseVariant' | 'posePhoto' | 'poseCamera' | 'poseLead' | 'poseLook'
    >
  ) => void;
  onRollScenes?: () => void;
  /** Cast home — bible rewrite/edit/clear live there. */
  castBibleHref?: string;
  /** Fix an area (fix-area.ts): the dialog target for a beat's shown still, null when none. */
  fixAreaFor?: (beat: RoleplayStoryBeat) => FixAreaTarget | null;
  /** Story's one solid button (story-main-action.ts): the Day offer is solid when it is picked. */
  mainAction?: StoryMainAction | null;
  /** Stage: under the picture once the ending is picked ("Story finished · Download · Start over"). */
  endLine?: ReactNode;
}) {
  const promptIds = useMemo(() => roleplayStoryPromptIds(story), [story]);
  const promptKey = promptIds.join('|');
  const [liveUrls, setLiveUrls] = useState<Record<string, string | null>>({});
  const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
  const [lightboxBeatIds, setLightboxBeatIds] = useState<string[]>([]);
  const [fixTarget, setFixTarget] = useState<FixAreaTarget | null>(null);
  // Stage: the scene shown large. A pick holds until a new scene is added, which takes the stage.
  const newestBeatId = story[story.length - 1]?.id ?? null;
  const [stagePick, setStagePick] = useState<{ id: string; newest: string | null } | null>(null);
  const stageBeatId = stagePick && stagePick.newest === newestBeatId ? stagePick.id : null;
  const stageCardRef = useRef<HTMLOListElement>(null);
  useStoryStageTop(stageCardRef, layout === 'stage' && story.length > 0);

  useEffect(() => {
    const refresh = () => {
      const next: Record<string, string | null> = {};
      for (const id of promptKey.split('|').filter(Boolean)) {
        next[id] = getComfyLivePreviewUrl(id);
      }
      setLiveUrls(next);
    };
    refresh();
    window.addEventListener(COMFY_LIVE_PREVIEW_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(COMFY_LIVE_PREVIEW_UPDATED_EVENT, refresh);
  }, [promptKey]);

  // Everything drawn here leaves out what the adult check holds; actions get the saved scene.
  const holds = useTakeHolds();
  const seen = useMemo(() => story.map(beat => shownBeat(beat, holds)), [holds, story]);
  const watchPlaylist = useMemo(() => roleplayWatchPlaylist(seen.map(item => item.beat)), [seen]);
  const previewUrls = useMemo(
    () =>
      new Map(
        seen.map(({ beat, still }) => [
          `${beat.id}-${beat.at}`,
          beatPreviewUrl(beat, still || !beat.promptId ? null : (liveUrls[beat.promptId] ?? null)),
        ])
      ),
    [liveUrls, seen]
  );

  const playlist = useMemo(() => {
    return story.flatMap(beat => {
      const url = previewUrls.get(`${beat.id}-${beat.at}`);
      if (!url) {
        return [];
      }
      return [
        {
          beatId: beat.id,
          url,
          title: beat.title,
          prompt: beat.prompt,
          kind: looksLikeMotionUrl(url) ? ('video' as const) : ('image' as const),
        },
      ];
    });
  }, [previewUrls, story]);

  const openStill = useCallback(
    (beat: RoleplayStoryBeat) => {
      const state = buildStoryProgressLightboxState(story, beat.id, entry =>
        previewUrls.get(`${entry.id}-${entry.at}`)
      );
      if (!state) {
        return;
      }
      setLightboxBeatIds(state.beatIds);
      setLightbox({
        images: state.images,
        titles: state.titles,
        originalImages: state.images,
        mediaKinds: state.images.map((url, index) => {
          const slide = playlist.find(
            entry => entry.url === url && entry.title === state.titles[index]
          );
          return slide?.kind ?? (looksLikeMotionUrl(url) ? 'video' : 'image');
        }),
        index: state.index,
        title: state.title,
      });
    },
    [playlist, previewUrls, story]
  );

  const activeBeatId =
    lightbox && lightboxBeatIds.length > 0 ? lightboxBeatIds[lightbox.index] : undefined;
  const activeBeat = activeBeatId ? story.find(entry => entry.id === activeBeatId) : undefined;
  const activeSlide = lightbox ? playlist[lightbox.index] : undefined;

  const slideChrome = useMemo((): ImageLightboxSlideChrome | null => {
    if (!activeBeat && !activeSlide?.prompt) {
      return null;
    }
    const fix = activeBeat && fixAreaFor ? fixAreaFor(activeBeat) : null;
    return {
      fixArea: fix
        ? {
            ...fix,
            // The slides were built from the old picture: close the lightbox once swapped.
            onUse: async result => {
              await fix.onUse(result);
              setLightbox(null);
              setLightboxBeatIds([]);
            },
          }
        : null,
      meta: activeSlide?.prompt
        ? { tool: 'roleplay', prompt: activeSlide.prompt }
        : activeBeat?.prompt
          ? { tool: 'roleplay', prompt: activeBeat.prompt }
          : undefined,
      showRequeue: Boolean(onRetry && activeBeat),
      showSeedVariation: false,
      showImprove: false,
      showCompose: false,
      showInpaint: false,
      showUseStack: false,
      showUsePromptStack: false,
      showUseFace: false,
      onRequeue:
        onRetry && activeBeat
          ? () => {
              onRetry(activeBeat);
            }
          : undefined,
      onCopyPrompt:
        onCopy && activeBeat
          ? () => {
              onCopy(activeBeat);
            }
          : undefined,
    };
  }, [activeBeat, activeSlide, fixAreaFor, onCopy, onRetry]);

  if (story.length === 0) {
    // One way in (2026-11-05): with today's Day ready, the two openings side by side — Roll sat
    // here, again under "What happens next?", and the Day offer in a box of its own.
    if (dayOpening) {
      return (
        <div
          className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 p-4"
          data-testid="roleplay-story-empty"
        >
          <p className="type-heading">How does it start?</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="roleplay-day-opening">
            <div className="space-y-2">
              <Button
                variant={mainAction === 'start-from-short' ? 'primary' : 'secondary'}
                className="w-full"
                disabled={busy}
                data-testid="roleplay-day-opening-use"
                onClick={dayOpening.use}
              >
                Start from today’s short ({dayOpening.count}{' '}
                {dayOpening.count === 1 ? 'still' : 'stills'})
              </Button>
              <p className="type-caption text-[var(--text-muted)]">
                {dayOpening.count === 1
                  ? 'Its still becomes the first scene'
                  : 'Its stills become the first scenes'}
                ; the story picks up from there.
              </p>
            </div>
            {onRollScenes ? (
              <div className="space-y-2">
                <Button
                  variant="secondary"
                  className="w-full"
                  loading={scenesLoading}
                  loadingLabel="Rolling scenes"
                  disabled={busy || !bioPresent}
                  title={bioPresent ? undefined : 'Set the character bible on Cast first'}
                  data-testid="story-start-roll"
                  onClick={onRollScenes}
                >
                  Roll four scenes
                </Button>
                <p className="type-caption text-[var(--text-muted)]">
                  Four ideas for a fresh first scene — or write your own below.
                </p>
              </div>
            ) : null}
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-3" data-testid="roleplay-story-empty">
        <EmptyState
          compact
          branded
          title="The story starts here"
          description={
            bioPresent
              ? 'Pick a scene below — stills and clips land here as they render.'
              : 'Set the character bible on Cast, then roll four scenes.'
          }
        />
        {!bioPresent && castBibleHref ? (
          <ToolActionRow>
            <ButtonLink
              href={castBibleHref}
              size="sm"
              variant="secondary"
              data-testid="roleplay-story-write-bio"
            >
              Set bible on Cast
            </ButtonLink>
          </ToolActionRow>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <ImageLightbox
        state={lightbox}
        onClose={() => {
          setLightbox(null);
          setLightboxBeatIds([]);
        }}
        onIndexChange={index =>
          setLightbox(previous =>
            previous
              ? {
                  ...previous,
                  index,
                  title: playlist[index]?.title ?? previous.title,
                }
              : previous
          )
        }
        onDownloadImage={async index => {
          const slide = playlist[index];
          if (!slide?.url) {
            return;
          }
          const storyIndex = story.findIndex(
            entry => entry.title === slide.title && entry.prompt === slide.prompt
          );
          // A refusal (the picture check holds it, or no answer) throws: the lightbox says why.
          await downloadRoleplayUrl(
            slide.url,
            `${roleplayStillBasename(slide.title, storyIndex >= 0 ? storyIndex : index)}.png`
          );
        }}
        slideChrome={slideChrome}
      />
      {fixTarget ? <FixAreaDialog target={fixTarget} onClose={() => setFixTarget(null)} /> : null}
      {layout === 'stage' ? null : watchPlaylist.length > 0 ? (
        <div className="space-y-2">
          <p className="type-caption text-[var(--text-muted)]">
            Watch plays completed clips in scene order. Stills hold when a clip is not ready.
          </p>
          <FilmWatchPlayer compact shots={watchPlaylist} />
        </div>
      ) : null}
      {layout === 'stage' && story.length > 0 ? (
        (() => {
          const stageIndex = Math.max(
            0,
            stageBeatId ? story.findIndex(beat => beat.id === stageBeatId) : story.length - 1
          );
          const beat = story[stageIndex] ?? story[story.length - 1]!;
          const clipLive =
            beat.clipPromptId && (beat.clipStatus === 'queued' || beat.clipStatus === 'running')
              ? (liveUrls[beat.clipPromptId] ?? null)
              : null;
          const liveUrl = clipLive ?? (beat.promptId ? (liveUrls[beat.promptId] ?? null) : null);
          return (
            <div
              className="space-y-3 lg:flex lg:flex-row-reverse lg:items-start lg:justify-center lg:gap-6 lg:space-y-0"
              data-testid="story-stage"
            >
              {/* Earlier scenes as a small strip (above the picture on a phone, beside it on a
                  desk), and Watch: reachable without scrolling past the stage, and the picture
                  starts high enough to show whole above the pinned panel (owner's UI brief,
                  2026-12-11). */}
              <div className="min-w-0 space-y-3 lg:max-w-[28rem] lg:flex-1">
                {story.length > 1 ? (
                  <ol
                    className="mx-auto flex w-fit max-w-full gap-2 overflow-x-auto pb-1 lg:mx-0"
                    aria-label="Scenes so far"
                    data-testid="story-reel"
                  >
                    {story.map((entry, index) => {
                      // The scene's still (a clip's preview url read as motion, so a scene with a
                      // clip showed "…" — 2026-11-05); a clip with no still shows its first frame.
                      const { beat: drawn, still: stillHeld } = seen[index]!;
                      const stillThumb =
                        lastCompletedRoleplayStillUrl(drawn) ||
                        (drawn.stillStatus === 'completed' ? drawn.imageUrl?.trim() : '') ||
                        (entry.promptId && !stillHeld ? (liveUrls[entry.promptId] ?? null) : null);
                      // A .webp still is a picture, not motion (story-strip-thumb.ts).
                      const thumb = storyStripThumb(stillThumb, beatMotionUrl(drawn));
                      const on = index === stageIndex;
                      // Off-stage scenes that need a look: a failed still or clip, or a prompt
                      // check that could not fix everything.
                      const rendering =
                        entry.stillStatus === 'queued' ||
                        entry.stillStatus === 'running' ||
                        entry.clipStatus === 'queued' ||
                        entry.clipStatus === 'running';
                      const canRedo =
                        !rendering &&
                        (entry.stillStatus === 'completed' || entry.stillStatus === 'error');
                      const canClip =
                        !rendering &&
                        drawn.stillStatus === 'completed' &&
                        Boolean(drawn.imageUrl?.trim()) &&
                        entry.clipStatus !== 'completed';
                      const attention =
                        drawn.stillStatus === 'error' ||
                        entry.clipStatus === 'error' ||
                        (entry.promptCheck?.remaining?.length ?? 0) > 0;
                      return (
                        <li
                          key={`${entry.id}-${entry.at}`}
                          className="group relative w-16 shrink-0"
                        >
                          <Button
                            variant="plain"
                            type="button"
                            aria-pressed={on}
                            aria-label={`Show scene ${index + 1}: ${entry.title}`}
                            data-testid="story-stage-thumb"
                            data-attention={attention ? 'true' : undefined}
                            className={`relative block w-full rounded-[var(--radius-md)] border-2 p-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${
                              on
                                ? 'border-[var(--accent)]'
                                : attention
                                  ? 'border-[var(--tint-warning-border)]'
                                  : 'border-transparent'
                            }`}
                            onClick={() => setStagePick({ id: entry.id, newest: newestBeatId })}
                          >
                            {thumb?.kind === 'image' ? (
                              <StillImage
                                src={thumb.url}
                                compact
                                className="h-12 w-full rounded object-cover"
                              />
                            ) : thumb?.kind === 'video' ? (
                              <video
                                src={`${thumb.url}#t=0.1`}
                                preload="metadata"
                                muted
                                playsInline
                                className="h-12 w-full rounded bg-black object-cover"
                              />
                            ) : (
                              <span className="flex h-12 w-full items-center justify-center rounded bg-[var(--bg-muted)] text-xs text-[var(--text-muted)]">
                                {entry.stillStatus === 'error' ? 'Failed' : '…'}
                              </span>
                            )}
                            <span className="type-caption mt-1 block truncate">
                              {index + 1}. {entry.title}
                            </span>
                            <span className="sr-only">{entry.blurb}</span>
                            {attention ? (
                              <span
                                className="absolute right-1 top-1 rounded-full bg-[var(--tint-warning-bg)] px-1.5 text-xs font-semibold text-[var(--tint-warning-text)]"
                                title="Needs a look"
                              >
                                !<span className="sr-only"> needs a look</span>
                              </span>
                            ) : rendering ? (
                              <span
                                className="absolute right-1 top-1 h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--accent)]"
                                title="Rendering"
                                data-testid="story-stage-thumb-rendering"
                              >
                                <span className="sr-only">rendering</span>
                              </span>
                            ) : drawn.clipStatus === 'completed' ? (
                              <span
                                className="absolute right-1 top-1 rounded bg-black/60 px-1 text-[10px] text-white"
                                title="Has a clip"
                                data-testid="story-stage-thumb-clip"
                              >
                                ▶<span className="sr-only"> has a clip</span>
                              </span>
                            ) : null}
                          </Button>
                          {/* On hover or focus: the quick fixes, without opening the scene. Under
                              the thumb, not over it: on the small thumb they took the click meant
                              for the scene. */}
                          {(canRedo && onRetry) || (canClip && onAnimate) ? (
                            <span className="pointer-events-none mt-0.5 flex justify-center gap-0.5 opacity-0 transition group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                              {canRedo && onRetry ? (
                                <Button
                                  size="sm"
                                  variant="overlay"
                                  className="px-1.5 py-0.5 text-[10px]"
                                  disabled={busy}
                                  aria-label={`Redo scene ${index + 1}'s still`}
                                  data-testid="story-stage-thumb-redo"
                                  onClick={() => onRetry(entry)}
                                >
                                  Redo
                                </Button>
                              ) : null}
                              {canClip && onAnimate ? (
                                <Button
                                  size="sm"
                                  variant="overlay"
                                  className="px-1.5 py-0.5 text-[10px]"
                                  disabled={busy}
                                  aria-label={`Make a clip of scene ${index + 1}`}
                                  data-testid="story-stage-thumb-clip-make"
                                  onClick={() => onAnimate(entry)}
                                >
                                  Clip
                                </Button>
                              ) : null}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <div className="sr-only" data-testid="story-reel">
                    {beat.title} {beat.blurb}
                  </div>
                )}
                {watchPlaylist.length > 0 ? (
                  // On the stage the scene is already large: watching is one tap away, not a
                  // second big picture.
                  <details
                    className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2"
                    data-testid="story-watch"
                  >
                    <summary className="type-caption cursor-pointer text-[var(--text-secondary)]">
                      Watch the story so far
                    </summary>
                    <div className="mt-2">
                      <FilmWatchPlayer compact shots={watchPlaylist} />
                    </div>
                  </details>
                ) : null}
              </div>
              {/* The end line sits under the picture; the picture leaves room for it
                  (--story-end-line), so both show above the pinned panel. */}
              <div
                className="min-w-0 space-y-2 lg:shrink-0"
                style={endLine ? ({ '--story-end-line': '2.75rem' } as CSSProperties) : undefined}
              >
                <ol
                  ref={stageCardRef}
                  className="mx-auto max-w-[30rem] lg:mx-0 lg:w-[min(30rem,max(6rem,calc((100dvh-var(--story-stage-top,calc(var(--header-offset,4.35rem)+1.5rem))-var(--story-panel-rest,var(--sticky-bottom-height,0px))-var(--story-end-line,0px)-1rem)*0.8)))] lg:max-w-none lg:shrink-0"
                >
                  <RoleplayStoryBeatCard
                    key={`${beat.id}-${beat.at}`}
                    beat={beat}
                    index={stageIndex}
                    liveUrl={liveUrl}
                    busy={busy}
                    onOpen={() => openStill(beat)}
                    onQueue={onQueue}
                    onCopy={onCopy}
                    onRetry={onRetry}
                    onRetryClip={onRetryClip}
                    onAnimate={onAnimate}
                    onCloseUps={onCloseUps}
                    closeUpsBusy={closeUpsBeatId === beat.id}
                    onExtend={onExtend}
                    onSelectTake={onSelectTake}
                    onSelectClipTake={onSelectClipTake}
                    onPoseChange={onPoseChange}
                    onFixArea={fixAreaFor ? entry => setFixTarget(fixAreaFor(entry)) : undefined}
                    afterFrame={endLine}
                  />
                </ol>
              </div>
            </div>
          );
        })()
      ) : (
        <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="story-reel">
          {story.map((beat, index) => {
            const clipLive =
              beat.clipPromptId && (beat.clipStatus === 'queued' || beat.clipStatus === 'running')
                ? (liveUrls[beat.clipPromptId] ?? null)
                : null;
            const liveUrl = clipLive ?? (beat.promptId ? (liveUrls[beat.promptId] ?? null) : null);
            return (
              <RoleplayStoryBeatCard
                key={`${beat.id}-${beat.at}`}
                beat={beat}
                index={index}
                liveUrl={liveUrl}
                busy={busy}
                onOpen={() => openStill(beat)}
                onQueue={onQueue}
                onCopy={onCopy}
                onRetry={onRetry}
                onRetryClip={onRetryClip}
                onAnimate={onAnimate}
                onCloseUps={onCloseUps}
                closeUpsBusy={closeUpsBeatId === beat.id}
                onExtend={onExtend}
                onSelectTake={onSelectTake}
                onSelectClipTake={onSelectClipTake}
                onPoseChange={onPoseChange}
                onFixArea={fixAreaFor ? entry => setFixTarget(fixAreaFor(entry)) : undefined}
              />
            );
          })}
        </ol>
      )}
    </>
  );
}
